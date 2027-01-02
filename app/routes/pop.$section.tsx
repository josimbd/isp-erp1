import {useLocalSettingsControls} from "../components/StudioWorkspace";
import { StudioTable } from "../components/StudioTable";
import {PackageAdministration} from "../components/PackageAdministration";
import {PopNamedTariffs} from "../components/PopNamedTariffs";
import {namedTariffWorkspace,namedTariffAction} from "../lib/pop-named-tariff.server";
import {customerPackages} from "../lib/customer-onboarding-options.server";
import {packageAdministration,savePackageAdministration} from "../lib/package-tariff.server";
import {useState} from "react";
import {popModes,readPopMode,type PopMode} from "../lib/pop-mode";
import {PublishedFields} from "../components/PublishedFields";
import {captureFields,fieldInput,fieldWrites,formSections} from "../lib/ui-fields.server";
import { useUiLanguage } from "../lib/use-ui-language";
import { getStaffSession, isSameOrigin, type AuthEnv } from "../lib/auth.server";
import { canAccessPopSection } from "../lib/pop-authorization.server.mjs";

const FINANCIAL_SECTIONS=new Set(["funding","payments","settlement"]);
async function requirePopFinance(env:AuthEnv,request:Request,section:string){
 const actor=await requirePopManager(env,request);
 if(!canAccessPopSection(actor,section)) throw new Response("POP financial permission required",{status:403});
 return actor;
}
async function requirePopManager(env:AuthEnv,request:Request){
 const session=await getStaffSession(env,request);
 if(!canAccessPopSection(session,"list")) throw new Response("Branch management permission required",{status:403});
 // The shared policy denies null sessions; narrow explicitly for strict TypeScript.
 if(!session) throw new Response("Branch management permission required",{status:403});
 return session;
}
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { Form, Link, useActionData, useLoaderData } from "react-router";

const sections:Record<string,{title:string;description:string}> = {
 package:{title:"Branch Package",description:"View the ISP service packages available for POP operations."},
 "tariff-config":{title:"Commission & Tariff Plans",description:"Configure POP-specific recurring charges and effective dates."},
 add:{title:"Add Branch",description:"Register a Point of Presence and its location hierarchy."},
 list:{title:"Branch List",description:"Manage POP locations and operational status."},
 funding:{title:"Branch Funding",description:"Record POP funding and expenses. Entries are an operational register, not bank transactions."},
 payments:{title:"Client PGW Payments",description:"Record and verify gateway payment references; this does not initiate or confirm a gateway charge."},
 settlement:{title:"PGW Transaction Settlement",description:"Record gateway settlement statements and reconciliation status."},
 notice:{title:"Branch Notice",description:"Prepare and publish notices for a selected POP."},
};
const input:React.CSSProperties={padding:10,border:"1px solid #cbd5e1",borderRadius:8,minWidth:0,width:"100%"};
const btn:React.CSSProperties={padding:"10px 15px",border:0,borderRadius:8,background:"#941b81",color:"#fff",fontWeight:700,cursor:"pointer"};
const td:React.CSSProperties={padding:11,borderBottom:"1px solid #e8edf5",textAlign:"left",fontSize:13};
const th:React.CSSProperties={...td,background:"#f8fafc",fontWeight:700,color:"#475569"};

export async function loader({context,params,request}:LoaderFunctionArgs){
 const section=String(params.section||"list");
 if(!sections[section]) throw new Response("Not found",{status:404});
 const actor=await requirePopFinance(context.cloudflare.env as AuthEnv,request,section);
 const db=(context.cloudflare.env as Env).DB;
 // Branch Package is its own read-only catalog, not the Client Package Manager.
 // For a scoped operator reuse the canonical customer-package availability
 // rather than revealing the whole installation's catalog or guessing a POP.
 if(section==="package"){
   const scope=await db.prepare(`SELECT
     EXISTS(SELECT 1 FROM enterprise_staff_scopes WHERE staff_id=?) AS assigned,
     EXISTS(SELECT 1 FROM staff_branch_scopes WHERE staff_id=?) AS legacy,
     EXISTS(SELECT 1 FROM staff_direct_pop_scopes WHERE staff_id=?) AS direct`).bind(actor.staffId,actor.staffId,actor.staffId).first<{assigned:number;legacy:number;direct:number}>();
   if(!scope)throw new Response("Branch package scope unavailable",{status:503});
   const headOffice=["admin","super_admin"].includes(actor.role)&&!scope.assigned&&!scope.legacy&&!scope.direct;
   const fields="id,name,speed_mbps,price,duration_days,is_active";
   let packages:any[]=[];
   if(headOffice){
     packages=(await db.prepare(`SELECT ${fields} FROM packages
       WHERE NOT EXISTS(SELECT 1 FROM enterprise_staff_scopes WHERE staff_id=?)
         AND NOT EXISTS(SELECT 1 FROM staff_branch_scopes WHERE staff_id=?)
         AND NOT EXISTS(SELECT 1 FROM staff_direct_pop_scopes WHERE staff_id=?) ORDER BY name`).bind(actor.staffId,actor.staffId,actor.staffId).all()).results;
   }else if(scope.assigned){
     const available=await customerPackages(db,actor);
     const ids=[...new Set(available.results.map(row=>row.id).filter(id=>Number.isSafeInteger(id)&&id>0))];
     for(let start=0;start<ids.length;start+=50){
       const part=ids.slice(start,start+50);
       packages.push(...(await db.prepare(`SELECT ${fields} FROM packages WHERE is_active=1 AND id IN (${part.map(()=>"?").join(",")}) ORDER BY name`).bind(...part).all()).results);
     }
     packages.sort((a,b)=>String(a.name).localeCompare(String(b.name)));
   }
   return {tariffs:null,plans:[],extensionSections:[],section,meta:sections[section],pops:[],packages,zones:[],subzones:[],boxes:[],rows:[]};
 }
 const search=new URL(request.url).searchParams;
 const legacy=search.get("view")==="register";
 if(!legacy){
  if(section==="add"||section==="list")throw Response.redirect(new URL(section==="add"?"/branches?tab=pops&create=pop":"/branches?tab=pops",request.url),302);
  if(section==="funding"&&(["admin","super_admin"].includes(actor.role)||actor.permissions.includes("payments.branch_ledger.view")))throw Response.redirect(new URL("/pop/wallets",request.url),302);
  if(section==="tariff-config"){
   // Preserve existing scope links and both native legacy workspaces. The
   // named workflow is the head-office default, never a scoped-data fallback.
   if(search.get("view")==="tariffs"||(!search.has("view")&&!search.has("scope"))){
    const namedTariffs=await namedTariffWorkspace(context.cloudflare.env as AuthEnv,actor,search);
    if(namedTariffs&&(namedTariffs.ready||search.get("view")==="tariffs"))return {namedTariffs};
   }
   const tariffs=await packageAdministration(db,actor);
   if(tariffs){
    const baseSql="SELECT id AS operational_id,name,price FROM packages ORDER BY name";
    type Plan={operational_id:number;name:string;price:number;duration_days?:number;server_name?:string|null;profile_name?:string|null};
    let plans;
    try{plans=await db.prepare("SELECT pkg.id AS operational_id,pkg.name,pkg.price,pkg.duration_days,r.name AS server_name,pkg.mikrotik_profile_name AS profile_name FROM packages pkg LEFT JOIN erp_mikrotik_routers r ON r.id=pkg.mikrotik_router_id ORDER BY pkg.name").all<Plan>();}
    catch(error){if(!/no such (column|table)/i.test(String(error)))throw error;plans=await db.prepare(baseSql).all<Plan>();}
    return {tariffs,plans:plans.results};
   }
  }
 }

 const unrestricted=(["admin","super_admin"].includes(actor.role)&&!await db.prepare("SELECT 1 FROM enterprise_staff_scopes WHERE staff_id=? LIMIT 1").bind(actor.staffId).first());
 const scope=" EXISTS (SELECT 1 FROM staff_branch_scopes sc WHERE sc.staff_id=? AND sc.branch_id=p.branch_id AND (sc.pop_id IS NULL OR sc.pop_id=p.id))";
 const read=async(sql:string)=>{
  if(unrestricted)return db.prepare(sql).all();
  // All scoped POP queries must contain the POP alias and a deterministic ORDER BY.
  // Fail closed if a future query cannot be scoped, rather than leaking cross-branch rows.
  if(!/\b(?:FROM|JOIN)\s+pops\s+p\b/i.test(sql)||!/\sORDER BY\s/i.test(sql))
   throw new Response("POP query missing scope anchor",{status:500});
  return db.prepare(sql.replace(/\sORDER BY\s/i," WHERE "+scope+" ORDER BY ")).bind(actor.staffId).all();
 };
 const [pops,packages,zones,subzones,boxes]=await Promise.all([
  read("SELECT p.*,z.name AS zone_name,sz.name AS sub_zone_name,b.name AS box_name FROM pops p LEFT JOIN config_options z ON z.id=p.zone_id LEFT JOIN config_options sz ON sz.id=p.sub_zone_id LEFT JOIN config_options b ON b.id=p.box_id ORDER BY p.name"),
  Promise.resolve({results:[]}),
  db.prepare("SELECT id,name FROM config_options WHERE category='zone' AND status='active' ORDER BY name").all(),
  db.prepare("SELECT id,name,parent_id FROM config_options WHERE category='sub-zone' AND status='active' ORDER BY name").all(),
  db.prepare("SELECT id,name,parent_id FROM config_options WHERE category='box' AND status='active' ORDER BY name").all()
 ]);
 let rows:any[]=[];
 if(section==="tariff-config") rows=(await read("SELECT t.*,p.name AS pop_name FROM pop_tariffs t JOIN pops p ON p.id=t.pop_id ORDER BY t.created_at DESC LIMIT 200")).results as any[];
 if(section==="funding") rows=(await read("SELECT f.*,p.name AS pop_name FROM pop_funding f JOIN pops p ON p.id=f.pop_id ORDER BY f.entry_date DESC,f.id DESC LIMIT 200")).results as any[];
 if(section==="payments") rows=(await read("SELECT x.*,p.name AS pop_name,c.name AS customer_name FROM client_pgw_payments x JOIN pops p ON p.id=x.pop_id LEFT JOIN customers c ON c.id=x.customer_id ORDER BY x.payment_date DESC,x.id DESC LIMIT 200")).results as any[];
 if(section==="settlement") rows=(await read("SELECT s.*,p.name AS pop_name FROM pgw_settlements s JOIN pops p ON p.id=s.pop_id ORDER BY s.settlement_date DESC,s.id DESC LIMIT 200")).results as any[];
 if(section==="notice") rows=(await read("SELECT n.*,p.name AS pop_name FROM pop_notices n JOIN pops p ON p.id=n.pop_id ORDER BY n.created_at DESC LIMIT 200")).results as any[];
 return {tariffs:null,plans:[],extensionSections:section==="funding"?await formSections(db,"expense"):[],section,meta:sections[section],pops:pops.results,packages:packages.results,zones:zones.results,subzones:subzones.results,boxes:boxes.results,rows};
}

export async function action({context,params,request}:ActionFunctionArgs){
 if(request.method!=="POST")return Response.json({error:"Method not allowed"},{status:405});
 const section=String(params.section||"");if(!sections[section])return Response.json({error:"Invalid POP section"},{status:404});
 const actor=await requirePopFinance(context.cloudflare.env as AuthEnv,request,section);
 if(!isSameOrigin(request))return Response.json({error:"Invalid request origin"},{status:403});
 const db=(context.cloudflare.env as Env).DB;
 const unrestricted=(["admin","super_admin"].includes(actor.role)&&!await db.prepare("SELECT 1 FROM enterprise_staff_scopes WHERE staff_id=? LIMIT 1").bind(actor.staffId).first());
 const audit=async(action:string,entityType:string,entityId:string,details:unknown)=>db.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(?,?,?,?,?,?)").bind(actor.staffId,action,"pop",entityType,entityId,JSON.stringify(details)).run();
 const f=await request.formData();const intent=String(f.get("intent")||"create");
 const num=(k:string)=>Number(f.get(k)||0);const str=(k:string,max=500)=>String(f.get(k)||"").trim().slice(0,max);
 if(section==="tariff-config"&&["pop-tariff-preview","pop-tariff-save","pop-tariff-quote"].includes(intent))
  return namedTariffAction(context.cloudflare.env as AuthEnv,actor,f);
 if(section==="tariff-config"&&["tariff-save","tariff-default-all","tariff-reset","tariff-merchant","tariff-delete"].includes(intent)){
  try{await savePackageAdministration(db,actor,f);return {message:intent==="tariff-delete"?"Tariff rate deleted.":"Tariff settings saved."};}
  catch(error){if(error instanceof Response)throw error;return {error:error instanceof Error?error.message:"Unable to save tariff."};}
 }
 const rawPopId=f.get("pop_id");
 const popId=num("pop_id");
 if(section!=="add"&&section!=="list"&&(rawPopId===null||!/^\d+$/.test(String(rawPopId).trim())||!Number.isSafeInteger(popId)||popId<=0))return Response.json({error:"Select a valid positive whole-number POP ID."},{status:400});
 // Reject writes to missing or unassigned POPs before touching financial registers.
 if(FINANCIAL_SECTIONS.has(section)){
  if(!Number.isSafeInteger(popId)||popId<=0)return Response.json({error:"Select a valid POP."},{status:400});
  const pop=await db.prepare("SELECT id,branch_id FROM pops WHERE id=?").bind(popId).first<{id:number;branch_id:number|null}>();
  if(!pop)return Response.json({error:"POP not found."},{status:404});
  if(!pop.branch_id&&!unrestricted)return Response.json({error:"Assign the POP to a branch before financial entries."},{status:403});
  if(!unrestricted){
   const scope=await db.prepare("SELECT id FROM staff_branch_scopes WHERE staff_id=? AND branch_id=? AND (pop_id IS NULL OR pop_id=?) LIMIT 1").bind(actor.staffId,pop.branch_id,popId).first();
   if(!scope)return Response.json({error:"This POP is outside your assigned branch scope."},{status:403});
  }
 }
 // POP management changes must not cross an assigned branch/POP boundary.
 // Creating a new POP has no existing scope to validate, so reserve it for administrators.
 if(section==="add"||section==="list"){
  const isAdmin=unrestricted;
  if(intent!=="status"&&!isAdmin)return Response.json({error:"Only administrators may create POPs."},{status:403});
  if(intent==="status"&&!isAdmin){
   const id=num("id");
   if(!Number.isSafeInteger(id)||id<=0)return Response.json({error:"Invalid POP ID"},{status:400});
   const allowed=await db.prepare("SELECT p.id FROM pops p JOIN staff_branch_scopes sc ON sc.branch_id=p.branch_id AND (sc.pop_id IS NULL OR sc.pop_id=p.id) WHERE p.id=? AND sc.staff_id=? LIMIT 1").bind(id,actor.staffId).first();
   if(!allowed)return Response.json({error:"POP outside assigned branch scope"},{status:403});
  }
 }
 if(section==="tariff-config"||section==="notice"){
  if(!unrestricted){
   if(!Number.isSafeInteger(popId)||popId<=0)return Response.json({error:"Select a valid POP"},{status:400});
   const allowed=await db.prepare("SELECT p.id FROM pops p JOIN staff_branch_scopes sc ON sc.branch_id=p.branch_id AND (sc.pop_id IS NULL OR sc.pop_id=p.id) WHERE p.id=? AND sc.staff_id=? LIMIT 1").bind(popId,actor.staffId).first();
   if(!allowed)return Response.json({error:"POP outside assigned branch scope"},{status:403});
  }
 }
 if(section==="add"||section==="list"){
  const name=str("name",120),code=str("pop_code",40).toUpperCase(),status=str("status",20),zone=num("zone_id")||null,sub=num("sub_zone_id")||null,box=num("box_id")||null;
  if(intent==="status"){const rawId=f.get("id");const id=num("id");if(rawId===null||!/^[0-9]+$/.test(String(rawId).trim())||!Number.isSafeInteger(id)||id<=0||!["active","inactive","maintenance"].includes(status))return Response.json({error:"Invalid POP status"},{status:400});const isAdmin=unrestricted;const result=await db.prepare(isAdmin?"UPDATE pops SET status=?,updated_at=datetime('now') WHERE id=?":"UPDATE pops SET status=?,updated_at=datetime('now') WHERE id=? AND EXISTS (SELECT 1 FROM staff_branch_scopes sc WHERE sc.staff_id=? AND sc.branch_id=pops.branch_id AND (sc.pop_id IS NULL OR sc.pop_id=pops.id))").bind(...(isAdmin?[status,id]:[status,id,actor.staffId])).run();if(!result.meta?.changes)return Response.json({error:"POP not found"},{status:404});await audit("pop.status","pop",String(id),{status});return Response.redirect(new URL("/pop/list",request.url),303);}
  if([zone,sub,box].some(id=>id!==null&&(!Number.isSafeInteger(id)||id<=0)))return Response.json({error:"Zone, Sub Zone and Box IDs must be positive integers."},{status:400});
  if(!name||!code||!/^[-A-Z0-9_]{2,40}$/.test(code))return Response.json({error:"Enter a POP name and valid unique code."},{status:400});
  if(["zone_id","sub_zone_id","box_id"].some(key=>{const raw=f.get(key);return raw!==null&&String(raw).trim()!==""&&(!/^\d+$/.test(String(raw).trim())||!Number.isSafeInteger(Number(raw))||Number(raw)<=0);}))return Response.json({error:"Location IDs must be positive whole numbers."},{status:400});
  if((sub||box)&&!zone)return Response.json({error:"Select a Zone before Sub Zone or Box."},{status:400});
  if(box&&!sub)return Response.json({error:"Select a Sub Zone before Box."},{status:400});
  if(zone&&!await db.prepare("SELECT id FROM config_options WHERE id=? AND category='zone'").bind(zone).first())return Response.json({error:"Selected Zone does not exist."},{status:400});
  if(box){const r=await db.prepare("SELECT b.id FROM config_options b JOIN config_options s ON s.id=b.parent_id WHERE b.id=? AND b.category='box' AND s.id=? AND s.category='sub-zone' AND s.parent_id=?").bind(box,sub,zone).first();if(!r)return Response.json({error:"Selected Zone, Sub Zone and Box hierarchy does not match."},{status:400});}
  else if(sub){const r=await db.prepare("SELECT id FROM config_options WHERE id=? AND category='sub-zone' AND parent_id=?").bind(sub,zone).first();if(!r)return Response.json({error:"Selected Sub Zone does not belong to this Zone."},{status:400});}
  const mode=readPopMode(f.get("pop_mode"));if(!mode)return Response.json({error:"Invalid POP mode"},{status:400});
  try{const result=await db.prepare("INSERT INTO pops(pop_code,name,address,zone_id,sub_zone_id,box_id,contact_person,phone,status,notes,pop_mode) VALUES(?,?,?,?,?,?,?,?,?,?,?)").bind(code,name,str("address",300)||null,zone,sub,box,str("contact_person",120)||null,str("phone",30)||null,["active","inactive","maintenance"].includes(status)?status:"active",str("notes",1000)||null,mode).run();await audit("pop.create","pop",String(result.meta?.last_row_id||""),{code,name,zone,sub,box,mode});}catch{return Response.json({error:"Could not save POP. POP code must be unique."},{status:409});}
  return Response.redirect(new URL("/pop/list",request.url),303);
 }
 if(section==="tariff-config"){
  const name=str("name",120),charge=Number(f.get("monthly_charge")),from=str("effective_from",10),to=str("effective_to",10);
  if(!Number.isSafeInteger(popId)||popId<=0||!name||!Number.isFinite(charge)||charge<0)return Response.json({error:"Select POP, tariff name and a valid charge."},{status:400});
  const validTariffDate=(value:string)=>{if(!value)return true;const match=/^(\d{4})-(\d{2})-(\d{2})$/.exec(value);return !!match&&Number(match[1])>=100&&new Date(Date.UTC(Number(match[1]),Number(match[2])-1,Number(match[3]))).toISOString().slice(0,10)===value;};
  if(!validTariffDate(from)||!validTariffDate(to)||(from&&to&&from>to))return Response.json({error:"Enter valid tariff dates with effective end on or after start."},{status:400});

  if(!await db.prepare("SELECT id FROM pops WHERE id=?").bind(popId).first())return Response.json({error:"POP not found"},{status:400});
  const isAdmin=unrestricted;const result=await db.prepare(isAdmin?"INSERT INTO pop_tariffs(pop_id,name,monthly_charge,effective_from,effective_to,status,notes) VALUES(?,?,?,?,?,?,?)":"INSERT INTO pop_tariffs(pop_id,name,monthly_charge,effective_from,effective_to,status,notes) SELECT p.id,?,?,?,?,?,? FROM pops p WHERE p.id=? AND EXISTS (SELECT 1 FROM staff_branch_scopes sc WHERE sc.staff_id=? AND sc.branch_id=p.branch_id AND (sc.pop_id IS NULL OR sc.pop_id=p.id))").bind(...(isAdmin?[popId,name,charge,from||null,to||null,str("status",20)==="inactive"?"inactive":"active",str("notes",500)||null]:[name,charge,from||null,to||null,str("status",20)==="inactive"?"inactive":"active",str("notes",500)||null,popId,actor.staffId])).run();if(!result.meta?.changes)return Response.json({error:"POP outside assigned branch scope"},{status:403});await audit("pop.tariff.create","tariff",String(result.meta?.last_row_id||""),{pop_id:popId});
 }else if(section==="funding"){
  const amount=Number(f.get("amount")),type=str("entry_type",20),date=str("entry_date",10),desc=str("description",300);
  const parsedFundingDate=/^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  const validFundingDate=!!parsedFundingDate&&Number(parsedFundingDate[1])>=100&&new Date(Date.UTC(Number(parsedFundingDate[1]),Number(parsedFundingDate[2])-1,Number(parsedFundingDate[3]))).toISOString().slice(0,10)===date;
  if(!popId||!Number.isFinite(amount)||amount<=0||!["funding","expense"].includes(type)||!validFundingDate||!desc)return Response.json({error:"Enter valid POP, entry type, amount, date and description."},{status:400});
  let extra;try{extra=type==="expense"?await captureFields(db,"expense",fieldInput(f)):[];}catch(e){return Response.json({error:(e as Error).message},{status:400});}
  const statement=db.prepare("INSERT INTO pop_funding(pop_id,entry_type,amount,reference,description,entry_date) VALUES(?,?,?,?,?,?)").bind(popId,type,amount,str("reference",100)||null,desc,date);const [result]=await db.batch([statement,...fieldWrites(db,"expense",actor.staffId,extra)]);await audit("pop.funding.create","funding",String(result.meta?.last_row_id||""),{pop_id:popId});
 }else if(section==="payments"){
  const gateway=str("gateway",40),trx=str("transaction_ref",100),amount=Number(f.get("amount")),date=str("payment_date",10),customer=num("customer_id")||null,invoice=num("invoice_id")||null;
  const parsedDate=/^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  const validPaymentDate=!!parsedDate&&Number(parsedDate[1])>=100&&Number(parsedDate[1])<=9999&&new Date(Date.UTC(Number(parsedDate[1]),Number(parsedDate[2])-1,Number(parsedDate[3]))).toISOString().slice(0,10)===date;
  if(!popId||!gateway||!trx||!Number.isFinite(amount)||amount<=0||!validPaymentDate)return Response.json({error:"Enter valid POP, gateway reference, amount and date."},{status:400});
  if((customer!==null&&(!Number.isSafeInteger(customer)||customer<=0))||(invoice!==null&&(!Number.isSafeInteger(invoice)||invoice<=0)))return Response.json({error:"Customer and invoice IDs must be positive integers."},{status:400});
  if(customer&&!await db.prepare("SELECT id FROM customers WHERE id=?").bind(customer).first())return Response.json({error:"Customer not found."},{status:400});
  if(invoice){
   if(!customer)return Response.json({error:"Select a customer when linking an invoice."},{status:400});
   const linked=await db.prepare("SELECT id FROM invoices WHERE id=? AND customer_id=?").bind(invoice,customer).first();
   if(!linked)return Response.json({error:"Invoice does not belong to the selected customer."},{status:400});
  }
  try{const result=await db.prepare("INSERT INTO client_pgw_payments(pop_id,customer_id,invoice_id,gateway,transaction_ref,amount,payment_date,notes) VALUES(?,?,?,?,?,?,?,?)").bind(popId,customer,invoice,gateway,trx,amount,date,str("notes",500)||null).run();await audit("pop.payment.create","payment",String(result.meta?.last_row_id||""),{pop_id:popId});}catch{return Response.json({error:"Duplicate gateway transaction reference or invalid record."},{status:409});}
 }else if(section==="settlement"){
  const gateway=str("gateway",40),ref=str("settlement_ref",100),gross=Number(f.get("gross_amount")),fee=Number(f.get("fee_amount")||0),net=Number(f.get("net_amount")),date=str("settlement_date",10);
  const parsedSettlementDate=/^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  const validSettlementDate=!!parsedSettlementDate&&Number(parsedSettlementDate[1])>=100&&new Date(Date.UTC(Number(parsedSettlementDate[1]),Number(parsedSettlementDate[2])-1,Number(parsedSettlementDate[3]))).toISOString().slice(0,10)===date;
  if(!popId||!gateway||!ref||!Number.isFinite(gross)||gross<0||!Number.isFinite(fee)||fee<0||!Number.isFinite(net)||net<0||Math.abs(gross-fee-net)>0.01||!validSettlementDate)return Response.json({error:"Amounts must satisfy gross − fee = net and date must be valid."},{status:400});
  try{const result=await db.prepare("INSERT INTO pgw_settlements(pop_id,gateway,settlement_ref,gross_amount,fee_amount,net_amount,settlement_date,notes) VALUES(?,?,?,?,?,?,?,?)").bind(popId,gateway,ref,gross,fee,net,date,str("notes",500)||null).run();await audit("pop.settlement.create","settlement",String(result.meta?.last_row_id||""),{pop_id:popId});}catch{return Response.json({error:"Settlement reference must be unique."},{status:409});}
 }else if(section==="notice"){
  const title=str("title",150),message=str("message",3000),status=str("status",20);
  if(!Number.isSafeInteger(popId)||popId<=0||!title||!message)return Response.json({error:"Select POP and enter notice title and message."},{status:400});
  const isAdmin=unrestricted;const result=await db.prepare(isAdmin?"INSERT INTO pop_notices(pop_id,title,message,starts_at,ends_at,status) VALUES(?,?,?,?,?,?)":"INSERT INTO pop_notices(pop_id,title,message,starts_at,ends_at,status) SELECT p.id,?,?,?,?,? FROM pops p WHERE p.id=? AND EXISTS (SELECT 1 FROM staff_branch_scopes sc WHERE sc.staff_id=? AND sc.branch_id=p.branch_id AND (sc.pop_id IS NULL OR sc.pop_id=p.id))").bind(...(isAdmin?[popId,title,message,str("starts_at",30)||null,str("ends_at",30)||null,["draft","published"].includes(status)?status:"draft"]:[title,message,str("starts_at",30)||null,str("ends_at",30)||null,["draft","published"].includes(status)?status:"draft",popId,actor.staffId])).run();if(!result.meta?.changes)return Response.json({error:"POP outside assigned branch scope"},{status:403});await audit("pop.notice.create","notice",String(result.meta?.last_row_id||""),{pop_id:popId});
 }else{return Response.json({error:"This section is read-only."},{status:400});}
 return Response.redirect(new URL("/pop/"+section,request.url),303);
}

function PopSelect({pops,t}:{pops:any[];t:(value:string)=>string}){return <select name="pop_id" required style={input} defaultValue=""><option value="">{t("Select POP")}</option>{pops.map(p=><option key={p.id} value={p.id}>{p.pop_code} — {p.name}</option>)}</select>}
function Table({headers,rows,t}:{headers:string[];rows:any[];t?:(value:string)=>string}){return <div style={{overflowX:"auto"}}><StudioTable tableId="t1" columnKeys={headers} style={{width:"100%",borderCollapse:"collapse",minWidth:650}}><thead><tr>{headers.map(h=><th key={h} style={th}>{t?.(h)||h}</th>)}</tr></thead><tbody>{rows.length?rows.map((r,i)=><tr key={r.id||i}>{Object.entries(r).filter(([k])=>k!=="id").map(([k,v]:any,j)=><td key={j} style={td}>{v??"—"}</td>)}</tr>):<tr><td colSpan={headers.length} style={{...td,textAlign:"center",padding:25}}>{t?.("No records yet.")||"No records yet."}</td></tr>}</tbody></StudioTable></div>}
export default function PopPage(){
 const data=useLoaderData<typeof loader>();
 const result=useActionData() as {error?:string;message?:string}|undefined;
 if("namedTariffs" in data&&data.namedTariffs)return <PopNamedTariffs data={data.namedTariffs} result={result}/>;
 if("tariffs" in data&&data.tariffs)return <main className="support-workspace"><p><Link to="?view=tariffs">Named POP tariffs</Link></p><PackageAdministration data={data.tariffs} packages={data.plans} result={result} tariffOnly/><Link to="?view=register">Previous tariff register</Link></main>;
 return <PopRegister data={data as Extract<Awaited<ReturnType<typeof loader>>,{tariffs:null}>}/>;
}
function PopRegister({data}:{data:Extract<Awaited<ReturnType<typeof loader>>,{tariffs:null}>}){
 const {t}=useUiLanguage();
 const configuring=useLocalSettingsControls();
 const [expense,setExpense]=useState(false);
 const {extensionSections,section,meta,pops,packages,zones,subzones,boxes,rows}=data;
 const fields=(labels:string[])=>labels.map(x=><label key={x} style={{display:"grid",gap:5,fontSize:12,color:"#475569",textTransform:"capitalize"}}>{x.replaceAll("_"," ")}<input name={x} style={input}/></label>);
 return <div style={{maxWidth:1200}}>
 <div style={{marginBottom:18}}><div style={{fontSize:12,color:"#718096"}}>JupiterBD ERP / POP</div><h1 style={{fontSize:25,margin:"7px 0"}}>{t(meta.title)}</h1><p style={{color:"#64748b"}}>{t(meta.description)}</p></div>
 <nav style={{display:"flex",gap:7,flexWrap:"wrap",marginBottom:18}}>{Object.entries(sections).filter(([key])=>configuring||key!=="tariff-config").map(([key,v])=><Link key={key} to={"/pop/"+key} style={{padding:"8px 11px",borderRadius:8,background:section===key?"#941b81":"#e8eef8",color:section===key?"white":"#334155",fontSize:12,fontWeight:700}}>{t(v.title)}</Link>)}</nav>
 <section style={{background:"#fff",border:"1px solid #e2e8f0",borderRadius:12,padding:18,marginBottom:18}}>
 {section==="add"&&<Form method="post" style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(180px,1fr))",gap:10}}>{fields(["pop_code","name","address","contact_person","phone"])}<label>{t("POP mode")}<select name="pop_mode" style={input}>{Object.entries(popModes).map(([key,label])=><option key={key} value={key}>{t(label)}</option>)}</select></label><label style={{display:"grid",gap:5}}>{t("Zone")}<select name="zone_id" style={input}><option value="">{t("Select Zone")}</option>{zones.map((z:any)=><option value={z.id} key={z.id}>{z.name}</option>)}</select></label><label style={{display:"grid",gap:5}}>{t("Sub Zone")}<select name="sub_zone_id" style={input}><option value="">{t("Select Sub Zone")}</option>{subzones.map((z:any)=><option value={z.id} key={z.id}>{z.name}</option>)}</select></label><label style={{display:"grid",gap:5}}>{t("Box")}<select name="box_id" style={input}><option value="">{t("Select Box")}</option>{boxes.map((z:any)=><option value={z.id} key={z.id}>{z.name}</option>)}</select></label><label style={{display:"grid",gap:5}}>{t("Status")}<select name="status" style={input}><option>active</option><option>inactive</option><option>maintenance</option></select></label><label style={{display:"grid",gap:5}}>{t("Notes")}<input name="notes" style={input}/></label><button style={btn}>{t("Save POP")}</button></Form>}
 {section==="tariff-config"&&<><Form method="post" style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(180px,1fr))",gap:10}}><PopSelect pops={pops} t={t}/>{fields(["name","monthly_charge","effective_from","effective_to","notes"])}<label>{t("Status")}<select name="status" style={input}><option>active</option><option>inactive</option></select></label><button style={btn}>{t("Add Tariff")}</button></Form><div style={{marginTop:18}}><Table headers={["POP","Tariff","Monthly charge","From","To","Status","Notes"]} rows={rows.map((r:any)=>({id:r.id,POP:r.pop_name,Tariff:r.name,Charge:"৳"+r.monthly_charge,From:r.effective_from,To:r.effective_to,Status:r.status,Notes:r.notes}))} t={t}/></div></>}
 {section==="package"&&<Table headers={["Package","Speed","Price","Duration","Status"]} rows={packages.map((p:any)=>({id:p.id,Package:p.name,Speed:p.speed_mbps+" Mbps",Price:"৳"+p.price,Duration:p.duration_days+" days",Status:p.is_active?"Active":"Inactive"}))} t={t}/>}
 {section==="list"&&<><Table headers={["Code","POP","Mode","Zone","Sub Zone","Box","Address","Phone","Status"]} rows={pops.map((p:any)=>({id:p.id,Code:p.pop_code,POP:p.name,Mode:popModes[(p.pop_mode||"own") as PopMode],Zone:p.zone_name,SubZone:p.sub_zone_name,Box:p.box_name,Address:p.address,Phone:p.phone,Status:p.status}))} t={t}/><div style={{marginTop:12}}>{pops.map((p:any)=><Form key={p.id} method="post" style={{display:"inline-flex",gap:6,margin:"4px 6px 4px 0"}}><input type="hidden" name="intent" value="status"/><input type="hidden" name="id" value={p.id}/><select name="status" defaultValue={p.status} style={{...input,width:150}}><option value="active">{t("Active")}</option><option value="inactive">{t("Inactive")}</option><option value="maintenance">{t("Maintenance")}</option></select><button style={{...btn,padding:"8px 10px"}}>Update {p.pop_code}</button></Form>)}</div></>}
 {section==="funding"&&<><Form method="post" style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(170px,1fr))",gap:10}}><PopSelect pops={pops} t={t}/><label>{t("Entry type")}<select name="entry_type" style={input} onChange={e=>setExpense(e.target.value==="expense")}><option value="funding">{t("Funding")}</option><option value="expense">{t("Expense")}</option></select></label>{fields(["amount","reference","entry_date","description"])}{expense&&<PublishedFields sections={extensionSections}/>}<button style={btn}>{t("Save Entry")}</button></Form><div style={{marginTop:18}}><Table headers={["POP","Type","Amount","Reference","Date","Description"]} rows={rows.map((r:any)=>({id:r.id,POP:r.pop_name,Type:r.entry_type,Amount:"৳"+r.amount,Reference:r.reference,Date:r.entry_date,Description:r.description}))} t={t}/></div></>}
 {section==="payments"&&<><p style={{fontSize:12,color:"#9a5b12"}}>শুধু payment reference register হবে। Gateway verify না হওয়া পর্যন্ত invoice paid বা customer balance পরিবর্তন হবে না।</p><Form method="post" style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(170px,1fr))",gap:10}}><PopSelect pops={pops} t={t}/>{fields(["gateway","transaction_ref","amount","payment_date","customer_id","invoice_id","notes"])}<button style={btn}>{t("Register Reference")}</button></Form><div style={{marginTop:18}}><Table headers={["POP","Customer","Gateway","Reference","Amount","Date","Status"]} rows={rows.map((r:any)=>({id:r.id,POP:r.pop_name,Customer:r.customer_name,Gateway:r.gateway,Reference:r.transaction_ref,Amount:"৳"+r.amount,Date:r.payment_date,Status:r.status}))} t={t}/></div></>}
 {section==="settlement"&&<><p style={{fontSize:12,color:"#9a5b12"}}>এটি settlement statement register। ব্যাংক বা gateway-তে কোনো টাকা স্থানান্তর করে না।</p><Form method="post" style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(170px,1fr))",gap:10}}><PopSelect pops={pops} t={t}/>{fields(["gateway","settlement_ref","gross_amount","fee_amount","net_amount","settlement_date","notes"])}<button style={btn}>{t("Save Settlement")}</button></Form><div style={{marginTop:18}}><Table headers={["POP","Gateway","Reference","Gross","Fee","Net","Date","Status"]} rows={rows.map((r:any)=>({id:r.id,POP:r.pop_name,Gateway:r.gateway,Reference:r.settlement_ref,Gross:"৳"+r.gross_amount,Fee:"৳"+r.fee_amount,Net:"৳"+r.net_amount,Date:r.settlement_date,Status:r.status}))} t={t}/></div></>}
 {section==="notice"&&<><Form method="post" style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(180px,1fr))",gap:10}}><PopSelect pops={pops} t={t}/>{fields(["title","starts_at","ends_at"])}<label>{t("Status")}<select name="status" style={input}><option value="draft">{t("Draft")}</option><option value="published">{t("Published")}</option></select></label><label style={{gridColumn:"1/-1"}}>{t("Message")}<textarea name="message" required maxLength={3000} style={{...input,minHeight:100}}/></label><button style={btn}>{t("Save Notice")}</button></Form><div style={{marginTop:18}}><Table headers={["POP","Title","Message","Starts","Ends","Status"]} rows={rows.map((r:any)=>({id:r.id,POP:r.pop_name,Title:r.title,Message:r.message,Starts:r.starts_at,Ends:r.ends_at,Status:r.status}))} t={t}/></div></>}
 </section>
 </div>;
}
