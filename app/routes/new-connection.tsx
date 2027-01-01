import {useState} from "react";
import {Form,useActionData,useLoaderData,useNavigation} from "react-router";
import type {ActionFunctionArgs,LoaderFunctionArgs} from "react-router";
import {PublicAuthFrame} from "../components/PublicAuthFrame";
import {digestHex,isSameOrigin,type AuthEnv} from "../lib/auth.server";
import {installationTenant} from "../lib/installation-identity.server";
import {findCoverage,readLocation,type Coverage} from "../lib/service-coverage.server";
import {useUiLanguage} from "../lib/use-ui-language";

const TYPES=["new_connection","relocation","change_package","other"];
const mobile=(v:string)=>/^(?:00)?(?:\+?88)?(01[3-9]\d{8})$/.exec(v.replace(/[\s()-]/g,""))?.[1]??null;
export async function loader({context}:LoaderFunctionArgs){
 const {results}=await (context.cloudflare.env as AuthEnv).DB.prepare("SELECT id,name FROM config_options WHERE category='zone' AND status='active' ORDER BY name LIMIT 300").all<{id:number;name:string}>();
 return {zones:results};
}
type Result={ok:true;number:string;coverage:Coverage}|{ok:false;error:"invalid"|"limited"};
export async function action({request,context}:ActionFunctionArgs):Promise<Result>{
 if(request.method!=="POST"||!isSameOrigin(request))throw new Response(null,{status:403});
 if(!request.headers.get("Content-Type")?.startsWith("application/x-www-form-urlencoded"))return {ok:false,error:"invalid"};
 const raw=await request.text();if(raw.length>12000)return {ok:false,error:"invalid"};
 const f=new URLSearchParams(raw),v=(k:string,max:number)=>(f.get(k)||"").replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g,"").trim().slice(0,max);
 // People never see this field; automatic form fillers do.
 if(v("website",100))return {ok:true,number:"",coverage:"unknown"};
 const env=context.cloudflare.env as AuthEnv,db=env.DB,tenant=await installationTenant(env);
 const name=v("name",150),phone=mobile(v("phone",30)),address=v("address",500),email=v("email",150),code=v("client_code",60),type=v("request_type",30)||"new_connection";
 if(name.length<2||!phone||address.length<5||!TYPES.includes(type)||type!=="new_connection"&&!code||email&&!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))return {ok:false,error:"invalid"};
 const at=readLocation({latitude:f.get("latitude"),longitude:f.get("longitude"),accuracy:f.get("accuracy")}),c=await findCoverage(db,at.latitude,at.longitude,at.accuracy);
 const chosen=/^\d+$/.test(v("zone_id",12))?await db.prepare("SELECT id FROM config_options WHERE id=? AND category='zone' AND status='active'").bind(Number(v("zone_id",12))).first<{id:number}>():null;
 const zone=chosen?.id??c.zoneId,sub=zone===c.zoneId?c.subzoneId:null;
 const match=code?await db.prepare("SELECT 1 FROM customers WHERE lower(trim(client_code))=lower(?1) AND archived_at IS NULL AND (phone IN (?2,'88'||?2,'+88'||?2) OR mobile_number IN (?2,'88'||?2,'+88'||?2))").bind(code,phone).first():null;
 const wanted=v("package",120),notes=["Website request",code&&`Existing client code: ${code} (${match?"mobile matches":"mobile does NOT match - verify"})`,wanted&&"Wanted package: "+wanted,v("notes",1000)].filter(Boolean).join("\n");
 const number="WEB-"+crypto.randomUUID().slice(0,13).toUpperCase(),ip=await digestHex("request-ip|"+(request.headers.get("CF-Connecting-IP")||"local"));
 const saved=await db.batch([
  // The limits are part of the insert, so parallel posts cannot pass them.
  db.prepare(`INSERT INTO customer_requests(request_number,applicant_name,phone,email,address,request_type,notes,zone_id,subzone_id)
   SELECT ?1,?2,?3,?4,?5,?6,?7,?8,?9 WHERE (SELECT count(*) FROM customer_request_coverage WHERE ip_hash=?10 AND created_at>datetime('now','-1 hour'))<5
   AND (SELECT count(*) FROM customer_requests WHERE phone=?3 AND request_number GLOB 'WEB-*' AND created_at>datetime('now','-1 day'))<3`)
   .bind(number,name,phone,email||null,address,type,notes,zone,sub,ip),
  db.prepare("INSERT INTO customer_request_workflow(request_id,tenant_id,branch_id,pop_id,district,upazila,last_operation) SELECT id,?,?,?,?,?,? FROM customer_requests WHERE request_number=?")
   .bind(tenant,c.branchId,c.popId,v("district",100)||c.district,v("upazila",100)||c.upazila,crypto.randomUUID(),number),
  db.prepare("INSERT INTO customer_request_coverage(request_id,coverage,area_name,distance_m,latitude,longitude,accuracy_m,ip_hash) SELECT id,?,?,?,?,?,?,? FROM customer_requests WHERE request_number=?")
   .bind(c.coverage,c.area,c.distance,at.latitude,at.longitude,at.accuracy,ip,number)
 ]);
 return saved[0].meta.changes===1?{ok:true,number,coverage:c.coverage}:{ok:false,error:"limited"};
}

const WORDS:Record<Coverage,[string,string]>={
 covered:["Good news: we have service in this area.","সুখবর: এই এলাকায় আমাদের সার্ভিস আছে।"],
 nearby:["Our network is close by. Our team will check whether it can reach you.","আমাদের নেটওয়ার্ক কাছেই আছে। আপনার ঠিকানায় দেওয়া যাবে কিনা টিম দেখে জানাবে।"],
 outside:["We do not have service here yet. You can still apply; we will call when we reach your area.","এখানে এখনো আমাদের সার্ভিস নেই। তবুও আবেদন করতে পারেন, এলাকায় এলে জানাবো।"],
 unknown:["Our team will check coverage at your address and call you.","আপনার ঠিকানায় সার্ভিস আছে কিনা টিম দেখে ফোনে জানাবে।"]
};
export default function NewConnection(){
 const {zones}=useLoaderData<typeof loader>(),result=useActionData<typeof action>(),busy=useNavigation().state!=="idle";
 const {language}=useUiLanguage(),bn=language==="bn",l=(en:string,b:string)=>bn?b:en;
 const [type,setType]=useState("new_connection"),[zone,setZone]=useState(""),[district,setDistrict]=useState(""),[upazila,setUpazila]=useState("");
 const [spot,setSpot]=useState<{latitude:number;longitude:number;accuracy:number}|null>(null),[coverage,setCoverage]=useState<Coverage|null>(null),[area,setArea]=useState(""),[message,setMessage]=useState(""),[finding,setFinding]=useState(false);
 function locate(){
  if(!navigator.geolocation){setMessage(l("This browser cannot share its location. Please write your address.","এই ব্রাউজার লোকেশন দিতে পারে না। ঠিকানা লিখে দিন।"));return;}
  setFinding(true);setMessage("");
  navigator.geolocation.getCurrentPosition(async p=>{
   const at={latitude:p.coords.latitude,longitude:p.coords.longitude,accuracy:p.coords.accuracy};setSpot(at);
   try{
    const r=await fetch("/api/coverage-check",{method:"POST",credentials:"same-origin",headers:{"Content-Type":"application/json"},body:JSON.stringify(at)});
    const d=await r.json() as {coverage?:Coverage;area?:string|null;zone_id?:number|null;district?:string|null;upazila?:string|null};
    setCoverage(r.ok&&d.coverage?d.coverage:"unknown");setArea(d.area||"");
    if(d.zone_id)setZone(String(d.zone_id));if(d.district)setDistrict(d.district);if(d.upazila)setUpazila(d.upazila);
   }catch{setCoverage("unknown");}finally{setFinding(false);}
  },()=>{setFinding(false);setMessage(l("Location was not shared. Please write your address.","লোকেশন পাওয়া যায়নি। ঠিকানা লিখে দিন।"));},{enableHighAccuracy:true,timeout:20000,maximumAge:0});
 }
 if(result?.ok)return <PublicAuthFrame styleKey="new-connection" title={l("Request received","আবেদন পেয়েছি")}>
  <p className="entry-message" role="status">{l("Our team will call you soon.","আমাদের টিম শিগগিরই আপনাকে ফোন করবে।")}{result.number&&<> {l("Request number","আবেদন নম্বর")}: <strong>{result.number}</strong></>}</p>
  <p className="entry-message">{l(...WORDS[result.coverage])}</p><a className="entry-return" href="/login">{l("← Back to sign in","← লগইনে ফিরুন")}</a>
 </PublicAuthFrame>;
 const existing=type!=="new_connection";
 return <PublicAuthFrame styleKey="new-connection" title={l("Internet connection request","ইন্টারনেট সংযোগের আবেদন")}>
  <Form method="post">
   <label htmlFor="nc-type">{l("What do you need?","কী দরকার?")}</label>
   <select id="nc-type" name="request_type" value={type} onChange={e=>setType(e.target.value)}><option value="new_connection">{l("New connection","নতুন সংযোগ")}</option><option value="relocation">{l("Move my connection (existing client)","সংযোগ অন্য ঠিকানায় নেওয়া (পুরনো গ্রাহক)")}</option>
    <option value="change_package">{l("Change package (existing client)","প্যাকেজ বদল (পুরনো গ্রাহক)")}</option><option value="other">{l("Other (existing client)","অন্যান্য (পুরনো গ্রাহক)")}</option></select>
   {existing&&<><label htmlFor="nc-code">{l("Client code","গ্রাহক কোড")}</label><input id="nc-code" name="client_code" required maxLength={60}/></>}
   <button type="button" className="entry-submit" style={{marginBottom:15}} onClick={locate} disabled={finding}>{finding?l("Checking…","দেখা হচ্ছে…"):l("Use my location and check coverage","আমার লোকেশন দিয়ে সার্ভিস আছে কিনা দেখুন")}</button>
   {spot&&<><input type="hidden" name="latitude" value={spot.latitude}/><input type="hidden" name="longitude" value={spot.longitude}/><input type="hidden" name="accuracy" value={spot.accuracy}/></>}
   {(coverage||message)&&<p className="entry-message" role="status">{message||l(...WORDS[coverage!])}{area&&!message&&<strong> {area}</strong>}</p>}
   <label htmlFor="nc-name">{l("Your name","আপনার নাম")}</label><input id="nc-name" name="name" required minLength={2} maxLength={150} autoComplete="name"/>
   <label htmlFor="nc-phone">{l("Mobile number","মোবাইল নম্বর")}</label><input id="nc-phone" name="phone" type="tel" required maxLength={20} autoComplete="tel"/>
   <label htmlFor="nc-email">{l("Email (optional)","ইমেইল (না দিলেও চলবে)")}</label><input id="nc-email" name="email" type="email" maxLength={150} autoComplete="email"/>
   {zones.length>0&&<><label htmlFor="nc-zone">{l("Area","এলাকা")}</label><select id="nc-zone" name="zone_id" value={zone} onChange={e=>setZone(e.target.value)}><option value="">{l("Not listed / not sure","তালিকায় নেই / জানি না")}</option>{zones.map(z=><option key={z.id} value={z.id}>{z.name}</option>)}</select></>}
   <label htmlFor="nc-district">{l("District","জেলা")}</label><input id="nc-district" name="district" maxLength={100} value={district} onChange={e=>setDistrict(e.target.value)}/>
   <label htmlFor="nc-upazila">{l("Upazila / Thana","উপজেলা / থানা")}</label><input id="nc-upazila" name="upazila" maxLength={100} value={upazila} onChange={e=>setUpazila(e.target.value)}/>
   <label htmlFor="nc-address">{l("Full address (house, road, landmark)","পুরো ঠিকানা (বাড়ি, রোড, পরিচিত জায়গা)")}</label><textarea id="nc-address" name="address" required minLength={5} maxLength={500} rows={3}/>
   <label htmlFor="nc-package">{l("Speed or package you want (optional)","কত স্পিড বা কোন প্যাকেজ চান (না দিলেও চলবে)")}</label><input id="nc-package" name="package" maxLength={120}/>
   <div aria-hidden="true" style={{position:"absolute",insetInlineStart:"-9999px"}}><input name="website" tabIndex={-1} autoComplete="off"/></div>
   {result&&!result.ok&&<p className="entry-message error" role="alert">{result.error==="limited"?l("Too many requests. Please try again later or call the office.","অনেকবার আবেদন হয়েছে। পরে আবার চেষ্টা করুন বা অফিসে ফোন করুন।"):l("Please check your name, mobile number and address.","নাম, মোবাইল নম্বর ও ঠিকানা ঠিক আছে কিনা দেখুন।")}</p>}
   <button type="submit" className="entry-submit" disabled={busy||finding}>{busy?l("Sending…","পাঠানো হচ্ছে…"):l("Send request","আবেদন পাঠান")}</button>
  </Form>
  <a className="entry-return" href="/login">{l("← Back to sign in","← লগইনে ফিরুন")}</a>
 </PublicAuthFrame>;
}
