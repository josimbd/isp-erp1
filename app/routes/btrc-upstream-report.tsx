import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { Form, useActionData, useLoaderData, useNavigation } from "react-router";
import {useState} from "react";
import {useUiLanguage} from "../lib/use-ui-language";
import { getAdminSession, getStaffSession, hasPermission, isSameOrigin, type AuthEnv } from "../lib/auth.server";

import {csvReport,brandedPdfReport,requireTenantReportAccess,readUpstreamDefaults,reportHeaders} from "../lib/btrc-reporting.server";
import {upstreamAutoPrice,upstreamVatSnapshot,readUpstreamVat,upstreamVatReady,upstreamVatView,upstreamVatManage,type VatBasis,type UpstreamVat} from "../lib/btrc-upstream-vat";
import {currentMonth,periodQuery,readReportPeriod,reportName,strictDate,strictMonth,type Period} from "../lib/btrc-report-period";
export const HEADERS = ["operator_type","operator_name","bandwidth_allocation","unit_price","bw_distribution_point","activation_date","from_date","to_date","buying_price"] as const;
type UpstreamRow = {id:number;operator_type:string;operator_name:string;bandwidth_allocation:number;unit_price:number;bw_distribution_point:string;activation_date:string;from_date:string;to_date:string;buying_price:number;report_month:string;created_at:string;updated_at:string;source_file:string|null;created_by:number|null;vat_snapshot_json?:string|null};
const recordFields="id,"+HEADERS.join(",")+",report_month,created_at,updated_at,source_file,created_by";
const vatHeaders=(basis:VatBasis)=>HEADERS.map(h=>basis!=="recorded"&&(h==="unit_price"||h==="buying_price")?h+"_"+basis+"_vat":h);
const vatCells=(snapshot:UpstreamVat,basis:VatBasis)=>basis==="excluding"?[snapshot.unitBaseMinor,snapshot.baseMinor]:[snapshot.unitTotalMinor,snapshot.totalMinor];
const validMonth=strictMonth;
const validDate=strictDate;
function parseCsv(text:string){
 const rows:string[][]=[];let row:string[]=[],cell="",quoted=false;
 for(let i=0;i<text.length;i++){const c=text[i];if(quoted){if(c==='"'&&text[i+1]==='"'){cell+='"';i++;}else if(c==='"')quoted=false;else cell+=c;}else if(c==='"')quoted=true;else if(c===","){row.push(cell.trim());cell="";}else if(c==="\n"||c==="\r"){if(c==="\r"&&text[i+1]==="\n")i++;row.push(cell.trim());if(row.some(x=>x!==""))rows.push(row);row=[];cell="";}else cell+=c;}
 if(quoted)throw new Error("Unclosed CSV field");
 row.push(cell.trim());if(row.some(x=>x!==""))rows.push(row);return rows;
}
function normalizeDate(v:string){const s=v.trim();if(validDate(s))return s;const m=/^(\d{1,2})[\/-](\d{1,2})[\/-](\d{4})$/.exec(s);if(m)return m[3]+"-"+m[1].padStart(2,"0")+"-"+m[2].padStart(2,"0");return s;}
function validate(r:Record<string,string>){const month=r.report_month;const nums=["bandwidth_allocation","unit_price","buying_price"].map(k=>r[k]?.trim()?Number(r[k]):NaN);if(!r.operator_type||!r.operator_name||!r.bw_distribution_point||!validMonth(month)||!validDate(r.activation_date)||r.activation_date>new Date(Date.now()+21600000).toISOString().slice(0,10)||!validDate(r.from_date)||!validDate(r.to_date)||Date.parse(r.to_date)<Date.parse(r.from_date)||nums.some(n=>!Number.isFinite(n)||n<0))return false;return true;}
async function auth(request:Request,context:any,permission:string,strictRead=false){const env=context.cloudflare.env as AuthEnv;const session=strictRead ? await getStaffSession(env,request,false,{throwOnError:true})
    .catch(() => { throw new Response("Session verification temporarily unavailable", {status:503,headers:{"Cache-Control":"no-store"}}); }) : await getAdminSession(env,request);if(!session)throw new Response("Unauthorized",{status:401});if(!hasPermission(session,permission))throw new Response("Forbidden",{status:403});return {env,session};}
const INACTIVE_PREFIX="erp:btrc:inactive:v1:";
const active="substr(COALESCE(source_file,''),1,?)<>?";
const activeArgs=[INACTIVE_PREFIX.length,INACTIVE_PREFIX];
const scope="EXISTS(SELECT 1 FROM reseller_wallet_installation WHERE singleton=1 AND tenant_id=?)";
function inactiveSource(row:UpstreamRow,actor:number,reason:"edit"|"delete"){
 return INACTIVE_PREFIX+JSON.stringify({source_file:row.source_file,actor,reason,at:new Date().toISOString(),nonce:crypto.randomUUID()});
}
const valuesFor=(r:Record<string,string>)=>[r.operator_type,r.operator_name,Number(r.bandwidth_allocation),Number(r.unit_price),r.bw_distribution_point,r.activation_date,r.from_date,r.to_date,Number(r.buying_price),r.report_month];
function fromForm(form:FormData){
 const r=Object.fromEntries(HEADERS.map(k=>[k,String(form.get(k)||"").trim()])) as Record<string,string>;
 r.report_month=String(form.get("report_month")||"").trim();
 for(const key of ["activation_date","from_date","to_date"])r[key]=normalizeDate(r[key]);
 if(!r.from_date&&validMonth(r.report_month))r.from_date=r.report_month+"-01";
 if(!r.to_date&&validMonth(r.report_month)){const [year,month]=r.report_month.split("-").map(Number);r.to_date=new Date(Date.UTC(year,month,0)).toISOString().slice(0,10);}
 if(form.get("price_mode")!=="manual"&&!form.has("manual_override")){
  const bw=r.bandwidth_allocation?Number(r.bandwidth_allocation):NaN,unit=r.unit_price?Number(r.unit_price):NaN;
  r.buying_price=String(Math.round(bw*unit*100)/100);
 }
 return r;
}
function periodWhere(p:Period){
 if(p.period==="monthly")return {sql:"report_month=?",args:[p.month]};
 if(p.period==="yearly")return {sql:"substr(report_month,1,4)=?",args:[p.year]};
 if(p.period==="custom")return {sql:"from_date<=? AND to_date>=?",args:[p.to,p.from]};
 return {sql:"1=1",args:[] as string[]};
}
export async function action({request,context}:ActionFunctionArgs){
 const {env,session}=await auth(request,context,"btrc.upstream.manage");
 if(request.method!=="POST"||!isSameOrigin(request))throw new Response("Invalid request origin",{status:403,headers:reportHeaders});
 const tenant=await requireTenantReportAccess(env,session);
 const db=env.DB,form=await request.formData(),intent=String(form.get("intent")||"");
 const writeScope=scope+" AND EXISTS(SELECT 1 FROM staff actor WHERE actor.id=? AND actor.role=? AND actor.is_active=1 AND NOT EXISTS(SELECT 1 FROM enterprise_staff_scopes sc WHERE sc.staff_id=actor.id))";
 const writeArgs=[tenant,session.staffId,session.role];
 const fiscal=["add","edit","delete"].includes(intent)?await upstreamVatReady(db):{column:false,ready:false};
 const canVatManage=hasPermission(session,upstreamVatManage)&&hasPermission(session,upstreamVatView);
 const requestedVat=String(form.get("vat_mode")??"");
 const hasVatForm=form.has("vat_mode")||form.has("vat_rate")||form.has("vat_confirmed");
 if(hasVatForm&&(!["unknown","disabled","included","excluded"].includes(requestedVat)||intent!=="add"&&intent!=="edit"))throw new Response("Invalid VAT request",{status:400,headers:reportHeaders});
 if(hasVatForm&&!canVatManage)throw new Response("VAT permission required",{status:403,headers:reportHeaders});
 if(hasVatForm&&!fiscal.ready)throw new Response("VAT evidence is unavailable",{status:503,headers:reportHeaders});
 const fiscalData=(r:Record<string,string>)=>{
  if(!requestedVat||requestedVat==="unknown")return null;
  if(form.get("vat_confirmed")!=="1")throw Error("Review purchase evidence first");
  const selection=String(form.get("price_mode")||(form.has("manual_override")?"manual":"auto"));
  if(form.has("manual_override")&&selection!=="manual")throw Error("Conflicting price mode");
  const snapshot=upstreamVatSnapshot({bandwidth:r.bandwidth_allocation,unit:r.unit_price,price:r.buying_price,selection,mode:requestedVat,rate:String(form.get("vat_rate")??""),actor:session.staffId,at:new Date().toISOString()});
  r.buying_price=String(snapshot.rawPriceMinor/100);
  return JSON.stringify(snapshot);
 };
 const insert=(r:Record<string,string>,snapshot:string|null=null)=>snapshot!==null
  ?db.prepare("INSERT INTO btrc_upstream_records ("+HEADERS.join(",")+",report_month,created_by,vat_snapshot_json) SELECT ?,?,?,?,?,?,?,?,?,?,?,? WHERE "+writeScope).bind(...valuesFor(r),session.staffId,snapshot,...writeArgs)
  :db.prepare("INSERT INTO btrc_upstream_records (operator_type,operator_name,bandwidth_allocation,unit_price,bw_distribution_point,activation_date,from_date,to_date,buying_price,report_month,created_by) SELECT ?,?,?,?,?,?,?,?,?,?,? WHERE "+writeScope).bind(...valuesFor(r),session.staffId,...writeArgs);
 if(intent==="edit"||intent==="delete"){
  if(!hasPermission(session,"btrc.upstream.view"))throw new Response("Forbidden",{status:403,headers:reportHeaders});
  const id=Number(form.get("id")),revision=String(form.get("revision")??form.get("updated_at")??"");
  if(!Number.isSafeInteger(id)||id<=0||!revision||(form.get("confirmed")!=="yes"&&form.get("confirm")!=="1"))return {ok:false,message:"Confirm the selected record."};
  const old=await db.prepare("SELECT "+recordFields+(fiscal.column?",vat_snapshot_json":"")+" FROM btrc_upstream_records WHERE id=? AND "+scope+" AND "+active).bind(id,tenant,...activeArgs).first<UpstreamRow>();
  if(!old||revision!==old.updated_at)return {ok:false,message:"Record changed or is inactive. Reload and try again."};
  const replacement=intent==="edit"?fromForm(form):null;
  if(replacement&&(!validate(replacement)||[replacement.operator_type,replacement.operator_name,replacement.bw_distribution_point].some(v=>v.length>200)))return {ok:false,message:"Invalid upstream fields or dates."};
  if(replacement&&old.vat_snapshot_json&&(!hasVatForm||!canVatManage||!fiscal.ready))throw new Response("Re-certify or explicitly leave the replacement VAT unknown",{status:403,headers:reportHeaders});
  let snapshot:string|null=null;
  try{if(replacement)snapshot=fiscalData(replacement);}catch{return {ok:false,message:"Invalid VAT evidence. Check the rate and purchase prices."};}
  const marker=inactiveSource(old,session.staffId,intent);
  const deactivate=db.prepare("UPDATE btrc_upstream_records SET source_file=?,updated_at=? WHERE id=? AND updated_at=? AND "+writeScope+" AND "+active).bind(marker,new Date().toISOString(),id,revision,...writeArgs,...activeArgs);
  const fence="EXISTS(SELECT 1 FROM btrc_upstream_records WHERE id=? AND source_file=?) AND "+writeScope;
  const statements=[deactivate];
  if(replacement)statements.push(snapshot!==null
   ?db.prepare("INSERT INTO btrc_upstream_records ("+HEADERS.join(",")+",report_month,created_by,source_file,vat_snapshot_json) SELECT ?,?,?,?,?,?,?,?,?,?,?,?,? WHERE "+fence).bind(...valuesFor(replacement),session.staffId,old.source_file,snapshot,id,marker,...writeArgs)
   :db.prepare("INSERT INTO btrc_upstream_records ("+HEADERS.join(",")+",report_month,created_by,source_file) SELECT ?,?,?,?,?,?,?,?,?,?,?,? WHERE "+fence).bind(...valuesFor(replacement),session.staffId,old.source_file,id,marker,...writeArgs));
  if(replacement)statements.push(db.prepare("SELECT CASE WHEN EXISTS(SELECT 1 FROM btrc_upstream_records WHERE id=? AND source_file=?) AND changes()<>1 THEN json_extract('replacement-denied','$') ELSE 1 END AS guard").bind(id,marker));
  const {vat_snapshot_json:oldVat,...auditOld}=old;
  statements.push(db.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,before_json,after_json) SELECT ?,?,?,?,?,?,? WHERE "+fence)
   .bind(session.staffId,"btrc.upstream."+intent,"btrc","upstream_record",String(id),JSON.stringify({...auditOld,vat_evidence_certified:!!oldVat}),JSON.stringify({tenant_id:tenant,status:"inactive",replacement,vat_evidence_certified:!!snapshot}),id,marker,...writeArgs));
  const results=await db.batch(statements);
  if(!results[0]?.meta.changes)return {ok:false,message:"Record changed or is inactive. Reload and try again."};
  return {ok:true,message:intent==="edit"?"Record updated; original retained in history.":"Record marked inactive; original retained in history."};
 }
 if(intent==="add"){
  const r=fromForm(form);
  if(!validate(r)||[r.operator_type,r.operator_name,r.bw_distribution_point].some(v=>v.length>200))return {ok:false,message:"Invalid upstream fields or dates."};
  let snapshot:string|null=null;
  try{snapshot=fiscalData(r);}catch{return {ok:false,message:"Invalid VAT evidence. Check the rate and purchase prices."};}
  const saved=await insert(r,snapshot).run();return saved.meta.changes?{ok:true,message:"Upstream record সংরক্ষণ হয়েছে।"}:{ok:false,message:"Access or installation identity changed. Reload and try again."};
 }
 if(intent==="import"){
  const reportMonth=String(form.get("report_month")||"").trim(),raw=String(form.get("csv")||"").replace(/^\uFEFF/,"");
  if(!validMonth(reportMonth))return {ok:false,message:"সঠিক Report Month নির্বাচন করুন।"};
  if(raw.length>1000000)return {ok:false,message:"CSV exceeds import limit."};
  let rows:string[][];try{rows=parseCsv(raw);}catch{return {ok:false,message:"Invalid CSV quotation."};}if(rows.length<2)return {ok:false,message:"Header সহ অন্তত একটি CSV data row দিন।"};
  const header=rows[0].map(x=>x.toLowerCase());const idx=HEADERS.map(h=>header.indexOf(h));if(header.length!==HEADERS.length||idx.some(i=>i<0)||new Set(idx).size!==idx.length)return {ok:false,message:"CSV header নমুনা ফাইলের ৯টি field name-এর সঙ্গে মিলছে না।"};
  if(rows.length>2001)return {ok:false,message:"একবারে সর্বোচ্চ ২,০০০টি row import করা যাবে।"};
  const stmts:D1PreparedStatement[]=[];let bad=0;
  for(const row of rows.slice(1)){
   const r:Record<string,string>={};HEADERS.forEach((h,i)=>r[h]=row[idx[i]]||"");
   for(const k of ["activation_date","from_date","to_date"])r[k]=normalizeDate(r[k]);
   r.report_month=reportMonth;if(!r.buying_price&&r.bandwidth_allocation&&r.unit_price)r.buying_price=String(Math.round(Number(r.bandwidth_allocation)*Number(r.unit_price)*100)/100);
   if(row.length!==HEADERS.length||!validate(r)||[r.operator_type,r.operator_name,r.bw_distribution_point].some(v=>v.length>200)){bad++;continue;}stmts.push(insert(r));
  }
  // Bounded groups below D1 practical statement limits; report committed rows.
  let imported=0;
  for(let i=0;i<stmts.length;i+=50){const results=await db.batch(stmts.slice(i,i+50));imported+=results.reduce((n,r)=>n+Number(r.meta.changes||0),0);}
  return {ok:bad===0&&imported===stmts.length,message:imported+"টি row import হয়েছে; "+bad+"টি invalid row বাদ গেছে।"};
 }
 return {ok:false,message:"Unknown action."};
}
export async function loader({request,context}:LoaderFunctionArgs){
 const {env,session}=await auth(request,context,"btrc.upstream.view",true);const url=new URL(request.url);
 const format=url.searchParams.get("format");
 if((format==="csv"||format==="pdf")&&!hasPermission(session,"btrc.upstream.export"))throw new Response("Forbidden",{status:403});
 const tenant=await requireTenantReportAccess(env,session),history=url.searchParams.get("history")==="inactive",period=readReportPeriod(url.searchParams,currentMonth()),month=period.month;
 const where=periodWhere(period),statusFilter=history?"NOT ("+active+")":active,filter=" WHERE "+scope+" AND "+where.sql+" AND "+statusFilter,params=[tenant,...where.args,...activeArgs];
 const requestedBasis=url.searchParams.get("vat_basis")||"recorded";
 if(!["recorded","excluding","including"].includes(requestedBasis))throw new Response("Invalid VAT price basis",{status:400,headers:reportHeaders});
 const vatBasis=requestedBasis as VatBasis;
 const allowedVat=hasPermission(session,upstreamVatView),allowedVatManage=allowedVat&&hasPermission(session,upstreamVatManage)&&hasPermission(session,"btrc.upstream.manage");
 if(vatBasis!=="recorded"&&!allowedVat)throw new Response("VAT permission required",{status:403,headers:reportHeaders});
 const fiscal=allowedVat||hasPermission(session,"btrc.upstream.manage")?await upstreamVatReady(env.DB):{column:false,ready:false};
 if(vatBasis!=="recorded"&&!fiscal.ready)throw new Response("VAT evidence is unavailable",{status:503,headers:reportHeaders});
 const columns=recordFields+(fiscal.column?",vat_snapshot_json":"");
 const wantsExport=format==="csv"||format==="pdf";
 // The alternate-basis preview and total use the same bounded read, never a partial sum.
 const full=vatBasis!=="recorded"||wantsExport;
 const [list,months,summary,defaults]=await Promise.all([
  env.DB.prepare("SELECT "+columns+" FROM btrc_upstream_records"+filter+" ORDER BY report_month,operator_name,id LIMIT "+(full?10001:2000)).bind(...params).all<UpstreamRow>(),
  wantsExport?Promise.resolve({results:[]}):env.DB.prepare("SELECT report_month,COUNT(*) AS total FROM btrc_upstream_records WHERE "+scope+" AND "+statusFilter+" GROUP BY report_month ORDER BY report_month DESC LIMIT 60").bind(tenant,...activeArgs).all<{report_month:string;total:number}>(),
  full?Promise.resolve(null):env.DB.prepare("SELECT COUNT(*) AS total,COALESCE(SUM(bandwidth_allocation),0) AS bandwidth,COALESCE(SUM(buying_price),0) AS buying FROM btrc_upstream_records"+filter).bind(...params).first<{total:number;bandwidth:number;buying:number}>(),
  wantsExport?Promise.resolve({operator_type:"",operator_name:"",bw_distribution_point:""}):readUpstreamDefaults(env,tenant)
 ]);
 if(full&&list.results.length>10000)throw new Response("Narrow the report period; no partial report generated",{status:422,headers:reportHeaders});
 const verified=list.results.map(row=>readUpstreamVat(row));
 const vatMissing=vatBasis==="recorded"?0:verified.filter(v=>!v).length;
 const price=(i:number)=>verified[i]&&vatBasis!=="recorded"?vatCells(verified[i]!,vatBasis):null;
 if(wantsExport){
  if(vatMissing)throw new Response("Some purchases have no verified VAT evidence. No partial export generated.",{status:409,headers:reportHeaders});
  const rows=list.results.map((r,i)=>HEADERS.map(h=>vatBasis==="recorded"?r[h]:h==="unit_price"?price(i)![0]/100:h==="buying_price"?price(i)![1]/100:r[h]));
  const name="BTRC-Upstream-"+reportName(period)+(vatBasis==="recorded"?"":"-Internal-"+vatBasis+"-VAT"),headers=vatHeaders(vatBasis);
  return format==="csv"?csvReport(headers,rows,name):await brandedPdfReport(env,headers,rows,name,"BTRC Upstream "+reportName(period)+(vatBasis==="recorded"?"":" · Internal "+vatBasis+" VAT"));
 }
 const rows=list.results.slice(0,2000).map((r,i)=>{
  const {vat_snapshot_json,created_by,source_file,...publicRow}=r,v=verified[i],prices=price(i);
  return {...publicRow,editLocked:!!vat_snapshot_json&&!(allowedVatManage&&fiscal.ready),
   vatConfig:allowedVat&&fiscal.ready&&v?{mode:v.mode,rateBps:v.rateBps,selection:v.selection}:null,
   displayUnit:vatBasis==="recorded"?r.unit_price:prices?prices[0]/100:null,
   displayBuying:vatBasis==="recorded"?r.buying_price:prices?prices[1]/100:null};
 });
 const totalMinor=vatBasis==="recorded"?0:verified.reduce((sum,v)=>sum+BigInt(v?vatCells(v,vatBasis)[1]:0),0n);
 const projected=full?{total:list.results.length,bandwidth:list.results.reduce((sum,r)=>sum+r.bandwidth_allocation,0),
  buying:vatMissing||totalMinor>BigInt(Number.MAX_SAFE_INTEGER)?null:Number(totalMinor)/100}:summary||{total:0,bandwidth:0,buying:0};
 return {month,period,history,rows,months:months.results||[],summary:projected,defaults,vatBasis,vatMissing,canVatView:allowedVat&&fiscal.ready,canVatManage:allowedVatManage&&fiscal.ready,canManage:hasPermission(session,"btrc.upstream.manage"),canExport:hasPermission(session,"btrc.upstream.export")};
}
const panel:React.CSSProperties={minWidth:0,background:"var(--bg-surface)",border:"1px solid var(--surface-border)",borderRadius:"var(--radius-card,12px)",padding:14};
const input:React.CSSProperties={width:"100%",minWidth:0,boxSizing:"border-box",height:38,padding:"0 9px",border:"1px solid var(--surface-border)",borderRadius:7,background:"var(--bg-surface)",color:"var(--color-text-main)"};
const label:React.CSSProperties={minWidth:0,display:"grid",gap:5,fontSize:12,fontWeight:700,color:"inherit"};
const button:React.CSSProperties={minHeight:38,padding:"8px 14px",border:0,borderRadius:7,background:"var(--color-primary)",color:"var(--color-on-primary,white)",fontWeight:700,cursor:"pointer"};
const grid:React.CSSProperties={display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(min(100%,170px),1fr))",gap:10};
const labels:Record<typeof HEADERS[number],string>={operator_type:"Operator Type",operator_name:"Operator Name",bandwidth_allocation:"Bandwidth Allocation (Mbps)",unit_price:"Unit Price",bw_distribution_point:"Bandwidth Distribution Point",activation_date:"Activation Date",from_date:"From Date",to_date:"To Date",buying_price:"Buying Price (BDT)"};
type EditableUpstream=Omit<UpstreamRow,"created_by"|"vat_snapshot_json"|"source_file">&{vatConfig:{mode:string;rateBps:number;selection:string}|null};
function UpstreamEditor({row,month,defaults,busy,onCancel,canVatManage}:{row?:EditableUpstream;month:string;defaults:{operator_type:string;operator_name:string;bw_distribution_point:string};busy:boolean;onCancel?:()=>void;canVatManage:boolean}){
 const {t}=useUiLanguage(),[bandwidth,setBandwidth]=useState(row?String(row.bandwidth_allocation):""),[unit,setUnit]=useState(row?String(row.unit_price):""),[manual,setManual]=useState(row?row.vatConfig?row.vatConfig.selection==="manual":Math.round(row.bandwidth_allocation*row.unit_price*100)/100!==row.buying_price:false),[price,setPrice]=useState(row?String(row.buying_price):""),[vatMode,setVatMode]=useState(row?.vatConfig?.mode||"unknown"),[rate,setRate]=useState(row?.vatConfig?String(row.vatConfig.rateBps/100):"");
 let autoPrice="";
 if(bandwidth&&unit){
  try{autoPrice=String(vatMode==="unknown"?Math.round(Number(bandwidth)*Number(unit)*100)/100:upstreamAutoPrice(bandwidth,unit));}
  catch{}
 }
 return <Form method="post" style={grid}>
  <input type="hidden" name="intent" value={row?"edit":"add"}/>{row&&<><input type="hidden" name="id" value={row.id}/><input type="hidden" name="revision" value={row.updated_at}/><input type="hidden" name="confirmed" value="yes"/></>}
  <label style={label}>{t("Report Month")}<input type="month" name="report_month" defaultValue={row?.report_month||month} required style={input}/></label>
  {(["operator_type","operator_name","bw_distribution_point"] as const).map(k=><label key={k} style={label}>{t(labels[k])}<input name={k} defaultValue={row?.[k]??defaults[k]} maxLength={200} required style={input}/></label>)}
  <label style={label}>{t(labels.bandwidth_allocation)}<input type="number" min="0" step="0.01" name="bandwidth_allocation" value={bandwidth} onChange={e=>setBandwidth(e.target.value)} required style={input}/></label>
  <label style={label}>{t(labels.unit_price)}<input type="number" min="0" step="0.01" name="unit_price" value={unit} onChange={e=>setUnit(e.target.value)} required style={input}/></label>
  {(["activation_date","from_date","to_date"] as const).map(k=><label key={k} style={label}>{t(labels[k])}<input type="date" name={k} defaultValue={row?.[k]} required={k==="activation_date"} style={input}/></label>)}
  <label style={label}>{t(labels.buying_price)}<input type="number" min="0" step="0.01" name="buying_price" value={manual?price:autoPrice} onChange={e=>setPrice(e.target.value)} readOnly={!manual} required style={input}/></label>
  <label style={label}><span><input type="checkbox" checked={manual} onChange={e=>{if(e.target.checked)setPrice(autoPrice);setManual(e.target.checked)}}/> {t("Manual price override")}</span><input type="hidden" name="price_mode" value={manual?"manual":"auto"}/></label>
  {canVatManage?<><label style={label}>{t("Purchase VAT basis")}<select name="vat_mode" value={vatMode} onChange={e=>{setVatMode(e.target.value);if(e.target.value==="disabled")setRate("0");}} style={input}><option value="unknown">{t("Unknown / as recorded")}</option><option value="disabled">{t("Confirmed no VAT")}</option><option value="included">{t("VAT included in entered prices")}</option><option value="excluded">{t("VAT excluded from entered prices")}</option></select></label>
   {vatMode!=="unknown"&&<><label style={label}>{t("Verified VAT rate (%)")}<input name="vat_rate" type="number" min="0" max="100" step="0.01" value={rate} onChange={e=>setRate(e.target.value)} readOnly={vatMode==="disabled"} required style={input}/></label><label style={label}><span><input key={vatMode+rate+bandwidth+unit+price+manual} type="checkbox" name="vat_confirmed" value="1" required/> {t("I checked the purchase evidence and price basis.")}</span></label></>}</>:null}
  <div style={{display:"flex",gap:8,alignItems:"end"}}><button style={button} disabled={busy}>{t(row?"Save changes":"Save Record")}</button>{onCancel&&<button type="button" onClick={onCancel}>{t("Cancel")}</button>}</div>
 </Form>;
}
export default function BtrcUpstreamReport(){
 const {t}=useUiLanguage(),d=useLoaderData<typeof loader>(),result=useActionData<typeof action>(),busy=useNavigation().state!=="idle";
 const [editing,setEditing]=useState<number|null>(null);const row=d.history?undefined:d.rows.find(r=>r.id===editing&&!r.editLocked);
 const exportUrl=(format:string)=>{const p=periodQuery(d.period);p.set("format",format);p.set("history",d.history?"inactive":"active");p.set("report","upstream");if(d.vatBasis!=="recorded")p.set("vat_basis",d.vatBasis);return "/reports/btrc-export?"+p;};
 return <main style={{display:"grid",gridTemplateColumns:"minmax(0,1fr)",gap:14,minWidth:0,color:"var(--color-text-main)"}}>
  <header style={{display:"flex",justifyContent:"space-between",gap:10,flexWrap:"wrap"}}><div><h1>{t("BTRC Monthly DIS – Upstream Report")}</h1><small>{t("Upstream bandwidth purchase records")}</small></div>{d.canExport&&!d.vatMissing&&<div style={{display:"flex",gap:12,flexWrap:"wrap"}}><a href={exportUrl("csv")}>{t("Download CSV")}</a><a href={exportUrl("pdf")}>{t("Download PDF")}</a></div>}</header>
  {result?.message&&<div role="status" style={panel}>{t(result.message)}</div>}
  <section style={panel}><Form method="get" style={grid}><label style={label}>{t("Period")}<select name="period" defaultValue={d.period.period} style={input}>{["monthly","yearly","custom","lifetime"].map(p=><option key={p} value={p}>{t(p)}</option>)}</select></label><label style={label}>{t("Report Month")}<input name="month" type="month" defaultValue={d.month} style={input}/></label><label style={label}>{t("Year")}<input name="year" type="number" min="1" max="9999" defaultValue={d.period.year} style={input}/></label><label style={label}>{t("From Date")}<input type="date" name="from" defaultValue={d.period.from} style={input}/></label><label style={label}>{t("To Date")}<input type="date" name="to" defaultValue={d.period.to} style={input}/></label><label style={label}>{t("Record Status")}<select name="history" defaultValue={d.history?"inactive":"active"} style={input}><option value="active">{t("Active")}</option><option value="inactive">{t("Inactive History")}</option></select></label>{d.canVatView&&<label style={label}>{t("Report price basis")}<select name="vat_basis" defaultValue={d.vatBasis} style={input}><option value="recorded">{t("As recorded (official format)")}</option><option value="excluding">{t("Excluding VAT (internal)")}</option><option value="including">{t("Including VAT (internal)")}</option></select></label>}<button style={button}>{t("View Report")}</button></Form></section>
  <section style={grid}>{[[t("Records"),d.summary.total],[t("Total Bandwidth (Mbps)"),d.summary.bandwidth],[t("Total Buying Price (BDT)"),d.summary.buying]].map(([title,value])=><div key={title} style={panel}><small>{title}</small><h2>{value===null?"—":Number(value).toLocaleString()}</h2></div>)}</section>
  {d.vatMissing>0&&<div role="status" style={panel}>{d.vatMissing} {t("purchases lack verified VAT evidence; no partial export or total.")}</div>}
  {d.canManage&&!d.history&&<section style={panel}><h2>{t(row?"Edit Upstream Record":"Add Upstream Record")}</h2><UpstreamEditor key={row?.id??"new"} row={row} month={d.month} defaults={d.defaults} busy={busy} canVatManage={d.canVatManage} onCancel={row?()=>setEditing(null):undefined}/></section>}
  {d.canManage&&!d.history&&<section style={panel}><h2>{t("Bulk Import (Excel-compatible CSV)")}</h2><Form method="post" style={{display:"grid",gap:9}}><input type="hidden" name="intent" value="import"/><label style={label}>{t("Report Month")}<input type="month" name="report_month" required defaultValue={d.month} style={input}/></label><textarea style={{...input,height:"auto"}} name="csv" required rows={5} placeholder={HEADERS.join(",")}/><button style={button} disabled={busy}>{t("Import CSV Rows")}</button></Form></section>}
  <section style={panel}><b>{reportName(d.period)} · {t("Upstream Records")}</b><p>{d.rows.length} / {d.summary.total} {t("records")}</p><div style={{overflow:"auto",maxWidth:"100%",maxHeight:620}}><table style={{borderCollapse:"collapse",width:"100%",minWidth:1100,fontSize:12}}><thead><tr>{HEADERS.map(h=><th key={h} style={{padding:8,textAlign:"left"}}>{t(labels[h])}{d.vatBasis!=="recorded"&&(h==="unit_price"||h==="buying_price")?" · "+t(d.vatBasis==="excluding"?"Excluding VAT":"Including VAT"):""}</th>)}{d.canManage&&!d.history&&<th>{t("Actions")}</th>}</tr></thead><tbody>{d.rows.map(r=><tr key={r.id}>{HEADERS.map(h=><td key={h} style={{padding:8,borderBottom:"1px solid var(--surface-border)"}}>{String((h==="unit_price"?r.displayUnit:h==="buying_price"?r.displayBuying:r[h])??"—")}</td>)}{d.canManage&&!d.history&&<td>{!r.editLocked&&<button type="button" onClick={()=>setEditing(r.id)}>{t("Edit")}</button>}<Form method="post" onSubmit={e=>{if(!window.confirm(t("Remove from active reports? Original record will be retained.")))e.preventDefault();}}><input type="hidden" name="intent" value="delete"/><input type="hidden" name="id" value={r.id}/><input type="hidden" name="revision" value={r.updated_at}/><input type="hidden" name="confirmed" value="yes"/><button disabled={busy}>{t("Delete")}</button></Form></td>}</tr>)}</tbody></table></div></section>
  <small>{t("Removed records are retained for audit. Period totals sum the stored purchase records, not interpolated daily usage.")} {t("The provided sample workbook is a format example; its example rows are not automatically treated as verified live purchases.")}</small>
 </main>;
}
