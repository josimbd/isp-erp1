import {getStaffSession,hasPermission,isSameOrigin,type AuthEnv,type StaffSession} from "./auth.server";
import {cascade} from "./cascade.server";
import {installationTenant} from "./installation-identity.server";
import {authorizeExport,markCsv} from "./export-guard.server";
import {calculateBandwidthLine,parseBandwidthQuantity,parseBandwidthRate,parseBandwidthMoney,parseBandwidthVat,formatBandwidthMoney} from "./bandwidth-money";

const buyPath="/modules/bandwidth-buy";
type Access={env:AuthEnv;tenant:string;actor:StaffSession;rights:Awaited<ReturnType<typeof cascade>>};
export const BUY_TABS=["categories","items","providers","bills"] as const;
type Tab=typeof BUY_TABS[number];
export type Category={id:string;name:string;parent_id:string|null;description:string;status:string;requestId:string};
export type Item={id:string;code:string;name:string;category_id:string;unit:string;vat_bps:number;income_account_id:number|null;expense_account_id:number|null;description:string;status:string;requestId:string};
export type Provider={id:number;name:string;company:string|null;contact_person:string|null;phone:string|null;email:string|null;status:string;address:string;mobile:string;website:string;social_link:string;due_minor:number;requestId:string};
export type Line={item_id:string;item_name:string;unit:string;quantity_milli:number;rate_minor:number;vat_bps:number;from_date:string|null;to_date:string|null;base_minor:number;vat_minor:number};
export type Bill={id:string;provider_id:number;provider_name:string;bill_no:string;provider_invoice:string;period:string;issued_on:string;due_on:string;notes:string;return_note:string;daily:number;net_minor:number;vat_minor:number;discount_minor:number;status:string;revision:number;voucher_id:number|null;active_voucher_id:number|null;payable_minor:number;paid_minor:number;due_minor:number;approval_date:string|null;requestId:string;payRequestId:string;voidRequestId:string;approvalRequestId:string;lines:Line[]};
export type Payment={bill_id:string;request_id:string;voucher_id:number;paid_minor:number;discount_minor:number;method:string;paid_by:string;received_by:string;reference:string;notes:string;posted_on:string;reversed_by_reference:string|null};
export type BuyData={tab:Tab;today:string;month:string;search:string;status:string;provider:string;categories:Category[];items:Item[];providers:Provider[];bills:Bill[];payments:Payment[];accounts:{id:number;account_name:string}[];canManage:boolean;canApprove:boolean;canSettle:boolean;canCorrect:boolean;canExport:boolean;canViewJournal:boolean;requestId:string;totalMinor:number;paidMinor:number;dueMinor:number};
function fail(message:string,status=400):never{throw new Response(message,{status,headers:{"Cache-Control":"private, no-store"}});}
const uuid=()=>crypto.randomUUID();
const validUUID=(s:string)=>/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(s);
function field(f:FormData,name:string,max:number,required=false){const s=String(f.get(name)??"").trim();if((required&&!s)||s.length>max||/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(s))fail(`Invalid ${name}`);return s;}
function ident(s:string){if(!validUUID(s))fail("Invalid record identifier");return s;}
function numericId(s:string){if(!/^[1-9]\d*$/.test(s)||!Number.isSafeInteger(Number(s)))fail("Invalid record identifier");return Number(s);}
function status(s:string){if(s!=="active"&&s!=="inactive")fail("Invalid status");return s;}
function date(s:string){if(!/^\d{4}-\d\d-\d\d$/.test(s)||!Number.isFinite(Date.parse(s))||new Date(s).toISOString().slice(0,10)!==s)fail("Invalid date");return s;}
const monthValid=(s:string)=>/^\d{4}-(0[1-9]|1[0-2])$/.test(s);
function today(){return new Intl.DateTimeFormat("en-CA",{timeZone:"Asia/Dhaka",year:"numeric",month:"2-digit",day:"2-digit"}).format(new Date());}
function canAct(a:Access,p:string){return a.rights.pathLevel(buyPath)===3&&a.rights.permission(p)&&hasPermission(a.actor,p);}
function requirePerm(a:Access,p:string){if(!canAct(a,p))fail("Bandwidth permission required · ব্যান্ডউইথ অনুমতি প্রয়োজন",403);}
function finance(a:Access){requirePerm(a,"finance.journal.manage");}
export async function buyAccess(env:AuthEnv,request:Request):Promise<Access>{
 const actor=await getStaffSession(env,request,false,{throwOnError:true});
 if(!actor)fail("Staff authentication required",401);
 if(!["admin","super_admin"].includes(actor.role)||!hasPermission(actor,"finance.journal.manage"))fail("Bandwidth Buy administrator finance permission required",403);
 // Like the canonical journal, global vendor balances are installation-wide.
 if(await env.DB.prepare("SELECT 1 FROM staff_branch_scopes WHERE staff_id=? UNION ALL SELECT 1 FROM enterprise_staff_scopes WHERE staff_id=? LIMIT 1").bind(actor.staffId,actor.staffId).first())fail("Installation-wide vendor permission required",403);
 const tenant=await installationTenant(env),rights=await cascade(env,actor);
 if(rights.pathLevel(buyPath)<1||!rights.permission("finance.journal.manage"))fail("Bandwidth permission required",403);
 const ready=await env.DB.prepare("SELECT count(*) n FROM sqlite_master WHERE name IN ('bw_catalog_items','bw_buy_bills','bw_buy_mutations','accounting_journal_documents','bw_provider_profiles','bw_providers','accounting_journal_seals','accounting_journal_corrections','bw_catalog_categories','bw_buy_lines','bw_buy_payments')").first<{n:number}>();
 if(Number(ready?.n)!==11)fail("Bandwidth purchase schema is unavailable; complete reviewed migration first",503);
 return {env,tenant,actor,rights};
}
async function digest(value:unknown){return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(JSON.stringify(value))))).map(n=>n.toString(16).padStart(2,"0")).join("");}
async function mutation(a:Access,requestId:string,action:string,target:string,value:unknown,build:()=>Promise<D1PreparedStatement[]>|D1PreparedStatement[],revision:number|null=null){
 const {env,tenant,actor}=a,db=env.DB;ident(requestId);const fingerprint=await digest(value);
 const read=()=>db.prepare("SELECT action,target_id,fingerprint,actor_id FROM bw_buy_mutations WHERE tenant_id=? AND request_id=?").bind(tenant,requestId).first<{action:string;target_id:string;fingerprint:string;actor_id:number}>();
 const replay=async()=>{const old=await read();if(!old)return false;if(old.action!==action||old.target_id!==target||old.fingerprint!==fingerprint||old.actor_id!==actor.staffId)fail("Request ID already used for different action",409);return true;};
 if(await replay())return {message:"Already saved · no duplicate entry"};
 const writes=await build();
 try{const results=await db.batch([db.prepare("INSERT INTO bw_buy_mutations(tenant_id,request_id,action,target_id,fingerprint,expected_revision,actor_id) VALUES(?,?,?,?,?,?,?)").bind(tenant,requestId,action,target,fingerprint,revision,actor.staffId),...writes,
 db.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(?,?,'bandwidth','bandwidth_buy',?,?)").bind(actor.staffId,"bandwidth.buy."+action,target,JSON.stringify({tenant_id:tenant,request_id:requestId,fingerprint}))]);
 if(results.some(r=>!r.success))fail("Bandwidth write unavailable",503);
 }catch(error){if(await replay())return {message:"Already saved · no duplicate entry"};if(error instanceof Response)throw error;if(/constraint|immutable|payable|bandwidth bill|vendor payment|journal/i.test(String(error)))fail("Action conflicts with existing records or changed balance. Refresh and review.",409);throw error;}
 return {message:"Saved successfully"};
}
const escLike=(x:string)=>"%"+x.replace(/[\\%_]/g,"\\$&")+"%";
const activeVouchers=`(WITH RECURSIVE chain(tenant_id,bill_id,id) AS (
 SELECT tenant_id,id,voucher_id FROM bw_buy_bills WHERE status='posted' AND voucher_id IS NOT NULL
 UNION SELECT c.tenant_id,c.bill_id,r.replacement_voucher_id FROM chain c JOIN accounting_journal_corrections r ON r.tenant_id=c.tenant_id AND r.original_voucher_id=c.id
) SELECT c.tenant_id,c.bill_id,v.id,v.net_minor,v.vat_minor,v.sd_minor,v.posted_on,v.counterparty FROM chain c
 JOIN accounting_journal_documents v ON v.tenant_id=c.tenant_id AND v.id=c.id
 WHERE v.kind='vendor_invoice' AND v.posting_sign=1 AND v.reversed_by_reference IS NULL)`;
const projection=`SELECT b.*,v.id active_voucher_id, v.posted_on approval_date,
 CASE WHEN b.status='draft' THEN b.net_minor+b.vat_minor-b.discount_minor WHEN v.id IS NOT NULL THEN v.net_minor+v.vat_minor+v.sd_minor ELSE 0 END payable_minor,
 coalesce((SELECT sum(p.net_minor*p.posting_sign) FROM accounting_journal_documents p WHERE p.tenant_id=b.tenant_id AND p.kind='vendor_payment' AND p.vendor_invoice=v.id),0) paid_minor
 FROM bw_buy_bills b LEFT JOIN ${activeVouchers} v ON v.tenant_id=b.tenant_id AND v.bill_id=b.id`;
export async function loadBandwidthBuy(env:AuthEnv,request:Request):Promise<BuyData|Response>{
 const a=await buyAccess(env,request),{tenant}=a,u=new URL(request.url),db=env.DB,tabArg=u.searchParams.get("tab")||"items";
 const exportMode=u.searchParams.get("format")==="csv";
 if(exportMode){requirePerm(a,"reports.bulk_export");await a.rights.auditAction("bandwidth.buy.export","csv");}
 const tab=BUY_TABS.includes(tabArg as Tab)?tabArg as Tab:"items",month=u.searchParams.get("month")??today().slice(0,7),search=(u.searchParams.get("q")??"").trim().slice(0,140),filter=u.searchParams.get("status")||"all",provider=u.searchParams.get("provider")||"";
 if(month&&!monthValid(month))fail("Invalid month");if(!["all","draft","posted","paid","due","void","reversed"].includes(filter))fail("Invalid status filter");if(provider)numericId(provider);
 const bind=[tenant,month,month,provider,provider||0,search,escLike(search),escLike(search),escLike(search)];
 const base=projection+` WHERE b.tenant_id=? AND (?='' OR b.period=?) AND (?='' OR b.provider_id=?) AND (?='' OR b.bill_no LIKE ? ESCAPE '\\' OR b.provider_name LIKE ? ESCAPE '\\' OR b.provider_invoice LIKE ? ESCAPE '\\')`;
 const filtered=`WITH x AS (${base}) SELECT *,payable_minor-paid_minor due_minor FROM x WHERE ?='all' OR status=? OR (?='paid' AND status='posted' AND active_voucher_id IS NOT NULL AND paid_minor=payable_minor) OR (?='due' AND status='posted' AND active_voucher_id IS NOT NULL AND paid_minor<payable_minor) OR (?='reversed' AND status='posted' AND active_voucher_id IS NULL)`;
 const result=await db.prepare(filtered+" ORDER BY issued_on DESC,id LIMIT 501").bind(...bind,filter,filter,filter,filter,filter).all<Omit<Bill,"requestId"|"payRequestId"|"voidRequestId"|"approvalRequestId"|"lines">>();
 if(result.results.length>500)fail("Too many bills; narrow month or provider filters",400);
 const totals=await db.prepare(`WITH x AS (${filtered}) SELECT coalesce(sum(CASE WHEN status='posted' THEN payable_minor ELSE 0 END),0) total,coalesce(sum(CASE WHEN status='posted' THEN paid_minor ELSE 0 END),0) paid,coalesce(sum(CASE WHEN status='posted' THEN due_minor ELSE 0 END),0) due FROM x`).bind(...bind,filter,filter,filter,filter,filter).first<{total:number;paid:number;due:number}>();
 if(exportMode){
  const fingerprint=await authorizeExport(env,a.actor,"bandwidth.buy"),cell=(v:unknown)=>{const s=String(v??"");return '"'+(typeof v!=="number"&&/^[\s]*[=+@-]/.test(s)?"'":"")+s.replaceAll('"','""')+'"';};
  const data=[["Bill no","Provider","Provider invoice","Period","Issue date","Due date","Status","Payable (BDT)","Paid (BDT)","Due (BDT)"],...result.results.map(b=>[b.bill_no,b.provider_name,b.provider_invoice,b.period,b.issued_on,b.due_on,b.status,formatBandwidthMoney(b.payable_minor),formatBandwidthMoney(b.paid_minor),formatBandwidthMoney(b.due_minor)])];
  return new Response("\uFEFF"+markCsv(data.map(r=>r.map(cell).join(",")).join("\r\n"),fingerprint),{headers:{"Content-Type":"text/csv; charset=utf-8","Content-Disposition":"attachment; filename=bandwidth-purchase.csv","Cache-Control":"private, no-store","X-ERP-Document":fingerprint}});
 }
 const [cats,items,providers,accounts,lineRows,payments]=await Promise.all([
  db.prepare("SELECT id,name,parent_id,description,status FROM bw_catalog_categories WHERE tenant_id=? ORDER BY name,id LIMIT 1001").bind(tenant).all<Omit<Category,"requestId">>(),
  db.prepare("SELECT id,code,name,category_id,unit,vat_bps,income_account_id,expense_account_id,description,status FROM bw_catalog_items WHERE tenant_id=? ORDER BY name,id LIMIT 1001").bind(tenant).all<Omit<Item,"requestId">>(),
  db.prepare(`SELECT p.id,p.name,p.company,p.contact_person,p.phone,p.email,p.status,x.address,x.mobile,x.website,x.social_link,
    coalesce((SELECT sum(v.net_minor+v.vat_minor+v.sd_minor-(SELECT coalesce(sum(a.net_minor*a.posting_sign),0) FROM accounting_journal_documents a WHERE a.tenant_id=b.tenant_id AND a.vendor_invoice=v.id AND a.kind='vendor_payment'))
     FROM bw_buy_bills b JOIN ${activeVouchers} v ON v.tenant_id=b.tenant_id AND v.bill_id=b.id WHERE b.tenant_id=x.tenant_id AND b.provider_id=p.id),0) due_minor
    FROM bw_provider_profiles x JOIN bw_providers p ON p.id=x.provider_id WHERE x.tenant_id=? ORDER BY p.name,p.id LIMIT 1001`).bind(tenant).all<Omit<Provider,"requestId">>(),
  db.prepare("SELECT id,account_name FROM finance_accounts WHERE status='active' AND branch_id IS NULL AND pop_id IS NULL ORDER BY account_name LIMIT 1001").all<{id:number;account_name:string}>(),
  db.prepare(`WITH found AS (${filtered}) SELECT l.bill_id,l.item_id,l.item_name,l.unit,l.quantity_milli,l.rate_minor,l.vat_bps,l.from_date,l.to_date,l.base_minor,l.vat_minor FROM bw_buy_lines l JOIN found b ON b.tenant_id=l.tenant_id AND b.id=l.bill_id ORDER BY l.bill_id,l.line_no`).bind(...bind,filter,filter,filter,filter,filter).all<Line&{bill_id:string}>(),
  db.prepare(`WITH found AS (${filtered}) SELECT p.bill_id,p.request_id,p.voucher_id,p.paid_minor,p.discount_minor,p.method,p.paid_by,p.received_by,p.reference,p.notes,v.posted_on,v.reversed_by_reference FROM bw_buy_payments p JOIN found b ON b.tenant_id=p.tenant_id AND b.id=p.bill_id JOIN accounting_journal_documents v ON v.id=p.voucher_id AND v.tenant_id=p.tenant_id ORDER BY v.posted_on DESC,p.voucher_id DESC LIMIT 5001`).bind(...bind,filter,filter,filter,filter,filter).all<Payment>()
 ]);
 if([cats,items,providers,accounts].some(x=>x.results.length>1000)||payments.results.length>5000)fail("Too many records; narrow the view",503);
 const lines=new Map<string,Line[]>();for(const {bill_id,...line} of lineRows.results){const group=lines.get(bill_id)||[];group.push(line);lines.set(bill_id,group);}
 const canFinance=canAct(a,"finance.journal.manage"),canManage=canFinance,canApprove=canFinance,canSettle=canFinance;
 return {tab,today:today(),month,search,status:filter,provider,categories:cats.results.map(x=>({...x,requestId:uuid()})),items:items.results.map(x=>({...x,requestId:uuid()})),providers:providers.results.map(x=>({...x,requestId:uuid()})),accounts:accounts.results,
 bills:result.results.map(b=>({...b,requestId:uuid(),payRequestId:uuid(),voidRequestId:uuid(),approvalRequestId:uuid(),lines:lines.get(b.id)||[]})),payments:payments.results,canManage,canApprove,canSettle,canCorrect:canSettle&&canAct(a,"finance.journal.correct"),canExport:canAct(a,"reports.bulk_export"),canViewJournal:a.rights.pathLevel("/finance/journal")>=1&&a.rights.permission("finance.journal.manage"),requestId:uuid(),totalMinor:totals?.total??0,paidMinor:totals?.paid??0,dueMinor:totals?.due??0};
}
async function account(db:D1Database,f:FormData,name:string){const raw=field(f,name,16);if(!raw)return null;const id=numericId(raw);if(!await db.prepare("SELECT 1 FROM finance_accounts WHERE id=? AND status='active' AND branch_id IS NULL AND pop_id IS NULL").bind(id).first())fail("Invalid installation account");return id;}
function optionalUrl(s:string){if(!s)return "";try{const u=new URL(s);if(!["https:","http:"].includes(u.protocol)||u.username||u.password)fail("Invalid website or social link");return u.href;}catch{fail("Invalid website or social link");}}
function cents(fn:(s:string)=>number,s:string){try{return fn(s);}catch{fail("Invalid quantity, rate, VAT, or money");}}
async function limitedForm(request:Request){
 const reader=request.body?.getReader();if(!reader)fail("Empty bandwidth form");let size=0;const chunks:Uint8Array[]=[];
 try{while(true){const result=await reader.read();if(result.done)break;size+=result.value.length;if(size>65536){await reader.cancel();fail("Bandwidth form exceeds size limit",413);}chunks.push(result.value);}}finally{reader.releaseLock();}
 const body=new Uint8Array(size);let offset=0;for(const bytes of chunks){body.set(bytes,offset);offset+=bytes.length;}
 let decoded:string;try{decoded=new TextDecoder("utf-8",{fatal:true}).decode(body);}catch{fail("Invalid form encoding");}
 const f=new FormData();for(const [key,value] of new URLSearchParams(decoded)){if(key.length>80||value.length>1000)fail("Invalid bandwidth form field");f.append(key,value);}return f;
}
async function draftInput(a:Access,f:FormData){
 const providerId=numericId(field(f,"provider_id",16,true)),billNo=field(f,"bill_no",80,true),providerInvoice=field(f,"provider_invoice",120),period=field(f,"period",7,true),issuedOn=date(field(f,"issued_on",10,true)),dueOn=date(field(f,"due_on",10,true)),notes=field(f,"notes",1000),returnNote=field(f,"return_note",45),daily=f.get("daily")==="1",discountMinor=cents(parseBandwidthMoney,field(f,"discount",18)||"0");
 if(!monthValid(period)||dueOn<issuedOn||issuedOn>today())fail("Invalid bill period, issue or due date");
 const provider=await a.env.DB.prepare("SELECT p.name FROM bw_provider_profiles x JOIN bw_providers p ON p.id=x.provider_id WHERE x.tenant_id=? AND p.id=? AND p.status='active'").bind(a.tenant,providerId).first<{name:string}>();if(!provider)fail("Active provider required");
 const raw=["item_id","quantity","rate","vat","from_date","to_date"].map(key=>f.getAll(key).map(String));if(!raw[0].length||raw[0].length>50||raw.some(x=>x.length!==raw[0].length))fail("Bill requires 1–50 complete lines");
 const ids=[...new Set(raw[0].map(ident))];const catalog=await a.env.DB.prepare(`SELECT i.id,i.name,i.unit,i.vat_bps FROM bw_catalog_items i JOIN bw_catalog_categories c ON c.tenant_id=i.tenant_id AND c.id=i.category_id
     WHERE i.tenant_id=? AND i.id IN (${ids.map(()=>"?").join(",")}) AND i.status='active' AND c.status='active'`).bind(a.tenant,...ids).all<{id:string;name:string;unit:string;vat_bps:number}>();
 const byId=new Map(catalog.results.map(item=>[item.id,item]));const lines=[];let netMinor=0,vatMinor=0;
 for(let i=0;i<raw[0].length;i++){
   const itemId=ident(raw[0][i]),item=byId.get(itemId);if(!item)fail("Active catalog item required");
   const quantityMilli=cents(parseBandwidthQuantity,raw[1][i]),rateMinor=cents(parseBandwidthRate,raw[2][i]),vatBps=raw[3][i].trim()===""?item.vat_bps:cents(parseBandwidthVat,raw[3][i]),fromDate=raw[4][i]||null,toDate=raw[5][i]||null;
   let calc;try{calc=calculateBandwidthLine({quantityMilli,rateMinor,vatBps,period,fromDate:fromDate||undefined,toDate:toDate||undefined,daily});}catch{fail("Invalid quantity, rate, or service dates");}
   netMinor+=calc.baseMinor;vatMinor+=calc.vatMinor;lines.push({itemId,itemName:item.name,unit:item.unit,quantityMilli,rateMinor,vatBps,fromDate,toDate,baseMinor:calc.baseMinor,vatMinor:calc.vatMinor});
 }
 if(!Number.isSafeInteger(netMinor+vatMinor)||netMinor+vatMinor-discountMinor<=0||netMinor+vatMinor-discountMinor>299999999997||discountMinor>netMinor||(discountMinor>0&&vatMinor>0))fail("Invalid total or discount. VAT-bearing discounts require adjusted line rates.");if(vatMinor>0&&!returnNote)fail("VAT requires a Mushak return note");
 return {providerId,providerName:provider.name,billNo,providerInvoice,period,issuedOn,dueOn,notes,returnNote,daily,discountMinor,netMinor,vatMinor,lines};
}
function lineWrites(db:D1Database,tenant:string,id:string,lines:Awaited<ReturnType<typeof draftInput>>["lines"]){
 const writes:D1PreparedStatement[]=[];for(let i=0;i<lines.length;i+=7){const batch=lines.slice(i,i+7);const args=batch.flatMap((l,n)=>[tenant,id,i+n+1,l.itemId,l.itemName,l.unit,l.quantityMilli,l.rateMinor,l.vatBps,l.fromDate,l.toDate,l.baseMinor,l.vatMinor]);writes.push(db.prepare("INSERT INTO bw_buy_lines(tenant_id,bill_id,line_no,item_id,item_name,unit,quantity_milli,rate_minor,vat_bps,from_date,to_date,base_minor,vat_minor) VALUES "+batch.map(()=>"(?,?,?,?,?,?,?,?,?,?,?,?,?)").join(",")).bind(...args));}return writes;
}
export async function mutateBandwidthBuy(env:AuthEnv,request:Request){
 const a=await buyAccess(env,request),{tenant,actor}=a,db=env.DB;if(request.method!=="POST"||!isSameOrigin(request))fail("Same-origin POST required",403);
 const length=Number(request.headers.get("Content-Length")||0);if(!Number.isSafeInteger(length)||length>65536)fail("Bandwidth form exceeds size limit",413);
 if(!request.headers.get("Content-Type")?.startsWith("application/x-www-form-urlencoded"))fail("Only bounded URL-encoded forms are supported; file upload is unavailable",415);
 const f=await limitedForm(request),intent=field(f,"intent",40,true),requestId=ident(field(f,"request_id",36,true));
 const manage=()=>finance(a);
 if(intent==="category.save"){
  manage();const id=field(f,"id",36)?ident(field(f,"id",36)):requestId,name=field(f,"name",140,true),parent=field(f,"parent_id",36)||null,desc=field(f,"description",500),s=status(field(f,"status",10,true));if(parent){ident(parent);if(parent===id||!await db.prepare("SELECT 1 FROM bw_catalog_categories WHERE tenant_id=? AND id=?").bind(tenant,parent).first())fail("Invalid category parent");if(await db.prepare(`WITH RECURSIVE descendants(id) AS (SELECT id FROM bw_catalog_categories WHERE tenant_id=? AND id=? UNION SELECT c.id FROM bw_catalog_categories c JOIN descendants d ON c.parent_id=d.id WHERE c.tenant_id=?) SELECT 1 FROM descendants WHERE id=?`).bind(tenant,id,tenant,parent).first())fail("Category parent cycle");}
  const edit=!!field(f,"id",36);if(edit&&!await db.prepare("SELECT 1 FROM bw_catalog_categories WHERE tenant_id=? AND id=?").bind(tenant,id).first())fail("Category not found",404);
  return mutation(a,requestId,intent,id,{name,parent,desc,s,edit},()=>[edit?db.prepare("UPDATE bw_catalog_categories SET name=?,parent_id=?,description=?,status=?,updated_at=CURRENT_TIMESTAMP WHERE tenant_id=? AND id=?").bind(name,parent,desc,s,tenant,id):db.prepare("INSERT INTO bw_catalog_categories(id,tenant_id,name,parent_id,description,status) VALUES(?,?,?,?,?,?)").bind(id,tenant,name,parent,desc,s)]);
 }
 if(intent==="item.save"){
  manage();const edit=!!field(f,"id",36),id=edit?ident(field(f,"id",36)):requestId,code=field(f,"code",80,true),name=field(f,"name",140,true),category=ident(field(f,"category_id",36,true)),unit=field(f,"unit",40,true),vat=cents(parseBandwidthVat,field(f,"vat",10,true)),income=await account(db,f,"income_account_id"),expense=await account(db,f,"expense_account_id"),desc=field(f,"description",500),s=status(field(f,"status",10,true));
  if(!await db.prepare("SELECT 1 FROM bw_catalog_categories WHERE tenant_id=? AND id=? AND status='active'").bind(tenant,category).first())fail("Active category required");if(edit&&!await db.prepare("SELECT 1 FROM bw_catalog_items WHERE tenant_id=? AND id=?").bind(tenant,id).first())fail("Item not found",404);
  const values=[code,name,category,unit,vat,income,expense,desc,s];return mutation(a,requestId,intent,id,{values,edit},()=>[edit?db.prepare("UPDATE bw_catalog_items SET code=?,name=?,category_id=?,unit=?,vat_bps=?,income_account_id=?,expense_account_id=?,description=?,status=?,updated_at=CURRENT_TIMESTAMP WHERE tenant_id=? AND id=?").bind(...values,tenant,id):db.prepare("INSERT INTO bw_catalog_items(code,name,category_id,unit,vat_bps,income_account_id,expense_account_id,description,status,tenant_id,id) VALUES(?,?,?,?,?,?,?,?,?,?,?)").bind(...values,tenant,id)]);
 }
 if(intent==="provider.save"){
  manage();const raw=field(f,"id",16),id=raw?numericId(raw):null,name=field(f,"name",140,true),company=field(f,"company",140),contact=field(f,"contact_person",140),phone=field(f,"phone",50),email=field(f,"email",254),s=status(field(f,"status",10,true)),address=field(f,"address",500),mobile=field(f,"mobile",50),website=optionalUrl(field(f,"website",500)),social=optionalUrl(field(f,"social_link",500));if(email&&!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))fail("Invalid email");
  if(id&&!await db.prepare("SELECT 1 FROM bw_provider_profiles WHERE tenant_id=? AND provider_id=?").bind(tenant,id).first())fail("Provider not found",404);
  const p=[name,company,contact,phone,email,s],x=[address,mobile,website,social];return mutation(a,requestId,intent,id?String(id):requestId,{p,x,id},()=>id?[
   db.prepare("UPDATE bw_providers SET name=?,company=?,contact_person=?,phone=?,email=?,status=? WHERE id=? AND EXISTS(SELECT 1 FROM bw_provider_profiles WHERE tenant_id=? AND provider_id=bw_providers.id)").bind(...p,id,tenant),db.prepare("UPDATE bw_provider_profiles SET address=?,mobile=?,website=?,social_link=?,updated_at=CURRENT_TIMESTAMP WHERE tenant_id=? AND provider_id=?").bind(...x,tenant,id)]:[
   db.prepare("INSERT INTO bw_providers(name,company,contact_person,phone,email,status,bandwidth_mbps,cost_per_mbps,monthly_cost) VALUES(?,?,?,?,?,?,0,0,0)").bind(...p),
   db.prepare("INSERT INTO bw_provider_profiles(tenant_id,provider_id,address,mobile,website,social_link) VALUES(?,last_insert_rowid(),?,?,?,?)").bind(tenant,...x)]);
 }
 if(intent==="bill.create"||intent==="bill.edit"){
  manage();const edit=intent==="bill.edit",id=edit?ident(field(f,"id",36,true)):requestId,revision=edit?numericId(field(f,"revision",16,true)):null,v=await draftInput(a,f);
  const values=[v.providerId,v.providerName,v.billNo,v.providerInvoice,v.period,v.issuedOn,v.dueOn,v.notes,v.returnNote,Number(v.daily),v.netMinor,v.vatMinor,v.discountMinor];
  return mutation(a,requestId,intent,id,v,()=>[...(edit?[
   db.prepare("UPDATE bw_buy_bills SET provider_id=?,provider_name=?,bill_no=?,provider_invoice=?,period=?,issued_on=?,due_on=?,notes=?,return_note=?,daily=?,net_minor=?,vat_minor=?,discount_minor=?,revision=revision+1,updated_at=CURRENT_TIMESTAMP WHERE tenant_id=? AND id=? AND status='draft' AND revision=?").bind(...values,tenant,id,revision),
   db.prepare("DELETE FROM bw_buy_lines WHERE tenant_id=? AND bill_id=?").bind(tenant,id)]:[db.prepare("INSERT INTO bw_buy_bills(provider_id,provider_name,bill_no,provider_invoice,period,issued_on,due_on,notes,return_note,daily,net_minor,vat_minor,discount_minor,tenant_id,id,created_by) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)").bind(...values,tenant,id,actor.staffId)]),
   ...lineWrites(db,tenant,id,v.lines)],revision);
 }
 if(intent==="bill.void"){
  manage();const id=ident(field(f,"id",36,true)),rev=numericId(field(f,"revision",16,true)),reason=field(f,"reason",500,true);return mutation(a,requestId,intent,id,{rev,reason},()=>[db.prepare("UPDATE bw_buy_bills SET status='void',revision=revision+1,notes=notes||char(10)||?,updated_at=CURRENT_TIMESTAMP WHERE tenant_id=? AND id=? AND status='draft' AND revision=?").bind("Void: "+reason,tenant,id,rev)],rev);
 }
 if(intent==="bill.post"){
  finance(a);if(!["admin","super_admin"].includes(actor.role))fail("Admin approval required",403);const id=ident(field(f,"id",36,true)),rev=numericId(field(f,"revision",16,true)),postedOn=date(field(f,"posted_on",10,true));if(postedOn>today())fail("Future posting date not allowed");
  return mutation(a,requestId,intent,id,{rev,postedOn},()=>[
   db.prepare(`INSERT INTO accounting_vouchers(tenant_id,reference,posted_on,kind,counterparty,net_minor,vat_minor,sd_minor,return_note,actor_id)
    SELECT tenant_id,'bw-buy:'||id,?,'vendor_invoice',provider_name,net_minor-discount_minor,vat_minor,0,nullif(return_note,''),? FROM bw_buy_bills WHERE tenant_id=? AND id=? AND status='draft' AND issued_on<=?`).bind(postedOn,actor.staffId,tenant,id,postedOn),
   db.prepare("UPDATE bw_buy_bills SET status='posted',voucher_id=(SELECT id FROM accounting_vouchers WHERE tenant_id=? AND reference=?),approved_by=?,revision=revision+1,updated_at=CURRENT_TIMESTAMP WHERE tenant_id=? AND id=? AND status='draft' AND revision=?").bind(tenant,"bw-buy:"+id,actor.staffId,tenant,id,rev)],rev);
 }
 if(intent==="bill.pay"){
  finance(a);const id=ident(field(f,"id",36,true)),rev=numericId(field(f,"revision",16,true)),postedOn=date(field(f,"posted_on",10,true)),amount=cents(parseBandwidthMoney,field(f,"amount",18,true)),discount=cents(parseBandwidthMoney,field(f,"discount",18)||"0"),method=field(f,"method",40,true),paidBy=field(f,"paid_by",140,true),receivedBy=field(f,"received_by",140,true),reference=field(f,"payment_reference",140,true),notes=field(f,"notes",500),source=field(f,"source_entry",16)?numericId(field(f,"source_entry",16)):null;
  if(postedOn>today()||amount<=0||!["cash","bank","mobile","cheque","other"].includes(method))fail("Invalid payment receipt");
  const payload={rev,postedOn,amount,discount,method,paidBy,receivedBy,reference,notes,source};
  return mutation(a,requestId,intent,id,payload,async()=>{
    const voucher=await db.prepare(`SELECT v.*,coalesce((SELECT sum(p.net_minor*p.posting_sign) FROM accounting_journal_documents p WHERE p.tenant_id=v.tenant_id AND p.vendor_invoice=v.id AND p.kind='vendor_payment'),0) paid FROM ${activeVouchers} v WHERE v.tenant_id=? AND v.bill_id=?`).bind(tenant,id).first<{id:number;net_minor:number;vat_minor:number;sd_minor:number;paid:number;posted_on:string;counterparty:string}>();
    if(!voucher||postedOn<voucher.posted_on||amount+discount>voucher.net_minor+voucher.vat_minor+voucher.sd_minor-voucher.paid)fail("No active payable, invalid date, or amount exceeds outstanding balance",409);
    const writes:D1PreparedStatement[]=[];
    if(discount>0){
     requirePerm(a,"finance.journal.correct");if(voucher.vat_minor!==0||voucher.sd_minor!==0||voucher.paid!==0||discount>=voucher.net_minor)fail("Settlement discount requires an unpaid VAT-free bill and authorized correction; otherwise use reviewed credit-note workflow",409);
     const ref="bw-dis:"+requestId,reason="Vendor settlement discount: "+reference;
     writes.push(db.prepare("INSERT INTO accounting_journal_reversals(tenant_id,reference,original_voucher_id,posted_on,reason,actor_id) VALUES(?,?,?,?,?,?)").bind(tenant,ref+":R",voucher.id,postedOn,reason,actor.staffId),
       db.prepare("INSERT INTO accounting_vouchers(tenant_id,reference,posted_on,kind,counterparty,net_minor,vat_minor,sd_minor,actor_id) VALUES(?,?,?,'vendor_invoice',?,?,0,0,?)").bind(tenant,ref+":C",postedOn,voucher.counterparty,voucher.net_minor-discount,actor.staffId),
       db.prepare("INSERT INTO accounting_journal_corrections(tenant_id,reference,original_voucher_id,replacement_voucher_id,evidence_entry,reason,actor_id) VALUES(?,?,?,(SELECT id FROM accounting_vouchers WHERE tenant_id=? AND reference=?),NULL,?,?)").bind(tenant,ref,voucher.id,tenant,ref+":C",reason,actor.staffId));
    }
    writes.push(db.prepare(`INSERT INTO accounting_vouchers(tenant_id,reference,posted_on,kind,counterparty,net_minor,vat_minor,sd_minor,source_entry,vendor_invoice,actor_id)
      SELECT tenant_id,?,?,'vendor_payment',counterparty,?,0,0,?,id,? FROM ${activeVouchers} WHERE tenant_id=? AND bill_id=? AND posted_on<=?`).bind("bw-pay:"+requestId,postedOn,amount,source,actor.staffId,tenant,id,postedOn),
      db.prepare(`INSERT INTO bw_buy_payments(tenant_id,bill_id,request_id,voucher_id,paid_minor,discount_minor,method,paid_by,received_by,reference,notes) VALUES(?,?,?,(SELECT id FROM accounting_vouchers WHERE tenant_id=? AND reference=?),?,?,?,?,?,?,?)`).bind(tenant,id,requestId,tenant,"bw-pay:"+requestId,amount,discount,method,paidBy,receivedBy,reference,notes));return writes;
  },rev);
 }
 fail("Unknown bandwidth purchase action");
}
