import {getStaffSession,hasPermission,isSameOrigin,type AuthEnv,type StaffSession} from "./auth.server";
import {cascade} from "./cascade.server";
import {installationTenant} from "./installation-identity.server";
import {headquarters} from "./package-network.server";
import {sandboxPaymentSql} from "./provider-payment-history.server";
import {ACCOUNT_HEADS,ACCOUNTING_PAGES,parseTaka,type AccountHead,type AccountingPage,type EntryType} from "./accounting-entries";

type Rights=Awaited<ReturnType<typeof cascade>>;
export type Unit={key:string;name:string;kind:"head"|"branch"|"pop"};
type Access={env:AuthEnv;tenant:string;actor:StaffSession;rights:Rights;page:AccountingPage;units:Unit[];headOffice:boolean};
export type Entry={id:number;entry_type:EntryType;category:string;account_head:AccountHead;amount:number;reference_type:string;reference_id:string;note:string|null;entry_date:string;unit:string;created_by_name:string|null;created_at:string;voided_at:string|null};
export type HeadBalance={account_head:AccountHead;opening:number;income:number;expense:number;closing:number};
export type AccountingData={page:AccountingPage;today:string;month:string;day:string;category:string;head:string;startDate:string;
 entries:Entry[];categories:string[];totals:{income:number;expense:number;opening:number};byCategory:{entry_type:EntryType;category:string;amount:number;n:number}[];
 heads:HeadBalance[];canManage:boolean;requestId:string;truncated:boolean;
 units:Unit[];unit:string;headOffice:boolean;byUnit:{unit:string;income:number;expense:number}[]};
export type DashboardAccounting={income:number|null;expense:number|null;cash:number|null;href:{income:string;expense:string;cash:string}};

const SYNC_INTERVAL_MS=60_000;
const AUTO_SOURCES=["isp_payment","pos_receipt"];
function fail(message:string,status=400):never{throw new Response(message,{status,headers:{"Cache-Control":"private, no-store"}});}
export function dhakaToday(){return new Intl.DateTimeFormat("en-CA",{timeZone:"Asia/Dhaka",year:"numeric",month:"2-digit",day:"2-digit"}).format(new Date());}
const validDate=(s:string)=>/^\d{4}-\d\d-\d\d$/.test(s)&&Number.isFinite(Date.parse(s))&&new Date(s).toISOString().slice(0,10)===s;
const validMonth=(s:string)=>/^\d{4}-(0[1-9]|1[0-2])$/.test(s);
const validUUID=(s:string)=>/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(s);
function text(f:FormData,name:string,max:number,required=false){
 const s=String(f.get(name)??"").trim();
 if((required&&!s)||s.length>max||/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(s))fail(`Invalid ${name}`);
 return s;
}

export async function accountingReady(db:D1Database){
 const row=await db.prepare("SELECT count(*) n FROM sqlite_master WHERE type='table' AND name IN ('accounting_entries','accounting_sync_state')").first<{n:number}>();
 return Number(row?.n)===2&&!!await db.prepare("SELECT 1 FROM pragma_table_info('accounting_entries') WHERE name='unit'").first();
}

// Which offices' ledgers a staff member may see. Head Office sees itself and
// the Branches and POPs it runs; a reseller POP's books (pop_mode other than
// 'own') are private to that POP. Scoped staff see only their own offices.
export async function accountingUnits(db:D1Database,actor:StaffSession):Promise<{units:Unit[];headOffice:boolean}>{
 const headOffice=await headquarters(db,actor);
 const scoped=await db.prepare("SELECT 1 FROM enterprise_staff_scopes WHERE staff_id=? LIMIT 1").bind(actor.staffId).first();
 // Unscoped staff who are not administrators keep the Head Office book they could already open.
 const central=headOffice||!scoped;
 const mine=(branch:string,pop:string)=>`EXISTS(SELECT 1 FROM enterprise_staff_scopes mine WHERE mine.staff_id=?1 AND mine.branch_id IS ${branch} AND (mine.pop_id IS NULL OR mine.pop_id=${pop}))`;
 const [branches,pops]=await Promise.all([
  db.prepare(`SELECT b.id,b.name FROM branches b WHERE ?2=1 OR EXISTS(SELECT 1 FROM enterprise_staff_scopes mine WHERE mine.staff_id=?1 AND mine.branch_id=b.id AND mine.pop_id IS NULL) ORDER BY b.name`)
   .bind(actor.staffId,central?1:0).all<{id:number;name:string}>(),
  db.prepare(`SELECT p.id,p.name FROM pops p WHERE CASE WHEN ?2=1 THEN p.pop_mode='own'
    ELSE EXISTS(SELECT 1 FROM enterprise_staff_scopes mine WHERE mine.staff_id=?1 AND mine.pop_id=p.id)
     OR (p.pop_mode='own' AND ${mine("p.branch_id","p.id")}) END ORDER BY p.name`)
   .bind(actor.staffId,central?1:0).all<{id:number;name:string}>()
 ]);
 return {headOffice:central,units:[...(central?[{key:"head",name:"Head Office",kind:"head" as const}]:[]),
  ...branches.results.map(b=>({key:"b:"+b.id,name:b.name,kind:"branch" as const})),
  ...pops.results.map(p=>({key:"p:"+p.id,name:p.name,kind:"pop" as const}))]};
}
// Keys come from numeric ids above, never from request text.
const unitList=(units:Unit[],unit="")=>{
 const keys=units.map(u=>u.key).filter(k=>/^(head|[bp]:\d+)$/.test(k)&&(!unit||k===unit));
 return keys.length?keys.map(k=>`'${k}'`).join(","):"''";
};
function canView(actor:StaffSession,rights:Rights){
 return (hasPermission(actor,"finance.journal.manage")&&rights.permission("finance.journal.manage"))||
  (hasPermission(actor,"dashboard.finance.view")&&rights.permission("dashboard.finance.view"));
}
function canManageIn(a:Access){
 return hasPermission(a.actor,"finance.journal.manage")&&a.rights.permission("finance.journal.manage")&&a.rights.pathLevel(ACCOUNTING_PAGES[a.page])>=3;
}

async function accountingAccess(env:AuthEnv,request:Request,page:AccountingPage):Promise<Access>{
 const actor=await getStaffSession(env,request,false,{throwOnError:true});
 if(!actor)fail("Staff authentication required",401);
 const rights=await cascade(env,actor);
 if(rights.pathLevel(ACCOUNTING_PAGES[page])<1||!canView(actor,rights))fail("Accounting permission required · হিসাব দেখার অনুমতি প্রয়োজন",403);
 if(!await accountingReady(env.DB))fail("Accounting schema is unavailable; apply the reviewed accounting migration first",503);
 const {units,headOffice}=await accountingUnits(env.DB,actor);
 if(!units.length)fail("No Branch or POP is assigned to you · আপনার কোনো ব্রাঞ্চ বা পপ নির্ধারিত নেই",403);
 return {env,tenant:await installationTenant(env),actor,rights,page,units,headOffice};
}

async function syncState(db:D1Database,tenant:string){
 await db.prepare("INSERT OR IGNORE INTO accounting_sync_state(tenant_id,start_date) VALUES(?,?)").bind(tenant,dhakaToday()).run();
 return (await db.prepare("SELECT start_date FROM accounting_sync_state WHERE tenant_id=?").bind(tenant).first<{start_date:string}>())?.start_date??dhakaToday();
}

// Mirrors completed ISP payments and recorded POS cash receipts into the
// ledger. Each source row maps to exactly one entry through the unique
// (tenant, reference_type, reference_id) key, so replays only refresh it.
// Sources that stop qualifying (reversed, corrected, sandbox) are voided.
// Money sits with whoever collected it: the collector's POP, else Branch, else Head Office.
const collectorUnit=(id:string)=>`coalesce((SELECT CASE WHEN s.pop_id IS NOT NULL THEN 'p:'||s.pop_id ELSE 'b:'||s.branch_id END
 FROM enterprise_staff_scopes s WHERE s.staff_id=${id} AND coalesce(s.pop_id,s.branch_id) IS NOT NULL ORDER BY s.pop_id IS NULL,s.pop_id,s.branch_id LIMIT 1),'head')`;
function mirrorStatements(db:D1Database,tenant:string,start:string,withPos:boolean){
 const qualifying=`lower(p.payment_status)='completed' AND NOT ${sandboxPaymentSql("p")}
   AND date(p.payment_date,'+6 hours')>=?2 AND round((p.amount+coalesce(p.advance_amount,0))*100)>0`;
 const refresh=`ON CONFLICT(tenant_id,reference_type,reference_id) DO UPDATE SET amount=excluded.amount,account_head=excluded.account_head,
   entry_date=excluded.entry_date,voided_at=NULL,voided_by=NULL
  WHERE accounting_entries.amount<>excluded.amount OR accounting_entries.account_head<>excluded.account_head
   OR accounting_entries.entry_date<>excluded.entry_date OR accounting_entries.voided_at IS NOT NULL`;
 const statements=[
  db.prepare(`INSERT INTO accounting_entries(tenant_id,entry_type,category,account_head,amount,reference_type,reference_id,note,entry_date,created_by,unit)
   SELECT ?1,'INCOME','ISP Bill Collection',
    CASE WHEN lower(trim(coalesce(p.payment_method,'')))='cash' THEN 'Cash'
     WHEN lower(trim(coalesce(p.payment_method,''))) LIKE 'bkash%' THEN 'bKash'
     WHEN lower(trim(coalesce(p.payment_method,''))) LIKE 'nagad%' THEN 'Nagad'
     WHEN lower(trim(coalesce(p.payment_method,''))) IN ('bank','bank_transfer') THEN 'Bank' ELSE 'Other' END,
    CAST(round((p.amount+coalesce(p.advance_amount,0))*100) AS INTEGER),'isp_payment',CAST(p.id AS TEXT),
    nullif(substr(coalesce(i.invoice_number,''),1,140),''),date(p.payment_date,'+6 hours'),
    (SELECT s.id FROM staff s WHERE s.id=coalesce(p.received_by,p.entry_by)),${collectorUnit("coalesce(p.received_by,p.entry_by)")}
   FROM payments p LEFT JOIN invoices i ON i.id=p.invoice_id WHERE ${qualifying} ${refresh}`).bind(tenant,start),
  db.prepare(`UPDATE accounting_entries SET voided_at=CURRENT_TIMESTAMP WHERE tenant_id=?1 AND reference_type='isp_payment' AND voided_at IS NULL
   AND reference_id NOT IN (SELECT CAST(p.id AS TEXT) FROM payments p WHERE ${qualifying})`).bind(tenant,start)
 ];
 if(withPos)statements.push(
  db.prepare(`INSERT INTO accounting_entries(tenant_id,entry_type,category,account_head,amount,reference_type,reference_id,note,entry_date,created_by,unit)
   SELECT r.tenant_id,'INCOME','POS Sales','Cash',r.amount,'pos_receipt',CAST(r.id AS TEXT),nullif(substr(coalesce(r.reference,''),1,140),''),r.posted_on,
    (SELECT s.id FROM staff s WHERE s.id=r.actor_id),${collectorUnit("r.actor_id")}
   FROM pos_recorded_cash r WHERE r.tenant_id=?1 AND r.posted_on>=?2 AND r.amount>0 ${refresh}`).bind(tenant,start),
  db.prepare(`UPDATE accounting_entries SET voided_at=CURRENT_TIMESTAMP WHERE tenant_id=?1 AND reference_type='pos_receipt' AND voided_at IS NULL
   AND reference_id NOT IN (SELECT CAST(r.id AS TEXT) FROM pos_recorded_cash r WHERE r.tenant_id=?1 AND r.posted_on>=?2 AND r.amount>0)`).bind(tenant,start));
 return statements;
}

export async function syncAccountingEntries(db:D1Database,tenant:string,force=false){
 const start=await syncState(db,tenant),now=Date.now();
 // Claim the sync slot first so concurrent dashboard loads do not repeat it.
 const claim=await db.prepare("UPDATE accounting_sync_state SET synced_at_ms=? WHERE tenant_id=? AND (?=1 OR synced_at_ms<=?) RETURNING start_date")
  .bind(now,tenant,force?1:0,now-SYNC_INTERVAL_MS).first<{start_date:string}>();
 if(!claim)return start;
 const withPos=!!await db.prepare("SELECT 1 FROM sqlite_master WHERE type='view' AND name='pos_recorded_cash'").first();
 await db.batch(mirrorStatements(db,tenant,claim.start_date,withPos));
 return claim.start_date;
}

// Costs are read from the records that own them, never copied: a corrected or
// reversed payment changes the book by itself and nothing can count twice.
// Salaries are daily totals per office without names, because staff who may see
// the accounts are not always allowed to see payroll.
const headOf=(method:string)=>`CASE WHEN lower(${method})='cash' THEN 'Cash' WHEN lower(${method}) LIKE 'bkash%' THEN 'bKash' WHEN lower(${method}) LIKE 'nagad%' THEN 'Nagad'
  WHEN lower(${method}) LIKE 'bank%' OR lower(${method}) IN ('cheque','check') THEN 'Bank' ELSE 'Other' END`;
const COLUMNS="id,tenant_id,entry_type,category,account_head,amount,reference_type,reference_id,note,entry_date,created_by,created_at,voided_at,unit";
async function book(db:D1Database,tenant:string,start:string){
 if(!/^[A-Za-z0-9._:-]{1,128}$/.test(tenant)||!validDate(start))fail("Accounting installation unavailable",503);
 const found=new Set((await db.prepare(`SELECT name FROM sqlite_master WHERE name IN ('hrm_payroll_disbursements','hrm_salary_advance_receipts','hrm_salary_advances',
  'accounting_journal_documents','bw_buy_payments','inv_vendor_purchase_links','inventory_pos_documents','jos_inventory_branches')`).all<{name:string}>()).results.map(r=>r.name));
 const has=(...names:string[])=>names.every(n=>found.has(n)),parts=[`SELECT ${COLUMNS} FROM accounting_entries WHERE tenant_id='${tenant}'`];
 // D1 allows few UNION terms, so each source is a single one.
 const daily=(key:number,ref:string,from:string)=>`SELECT -(min(x.n)*10+${key}),'${tenant}',x.type,x.category,x.head,sum(x.paisa),'${ref}',x.day||':'||x.unit||':'||x.head||':'||x.type,
   count(*)||' payment(s)',x.day,NULL,x.day,NULL,x.unit FROM (${from}) x WHERE x.paisa>0 AND x.day>='${start}' GROUP BY x.day,x.unit,x.head,x.type,x.category`;
 // One payroll book per database, so these rows belong to this installation.
 if(has("hrm_payroll_disbursements"))parts.push(daily(1,"payroll",
  `SELECT d.id n,'EXPENSE' type,'Staff Salary' category,CAST(round(d.amount*100) AS INTEGER) paisa,d.payment_date day,${headOf("d.payment_method")} head,${collectorUnit("d.staff_id")} unit FROM hrm_payroll_disbursements d`));
 if(has("hrm_salary_advance_receipts","hrm_salary_advances"))parts.push(daily(2,"salary_advance",
  `SELECT r.rowid n,CASE r.kind WHEN 'repayment' THEN 'INCOME' ELSE 'EXPENSE' END type,CASE r.kind WHEN 'repayment' THEN 'Salary Advance Returned' ELSE 'Salary Advance' END category,
   r.amount_minor paisa,r.payment_date day,${headOf("r.payment_method")} head,${collectorUnit("a.staff_id")} unit
   FROM hrm_salary_advance_receipts r JOIN hrm_salary_advances a ON a.tenant_id=r.tenant_id AND a.id=r.advance_id WHERE r.tenant_id='${tenant}'`));
 if(has("accounting_journal_documents")){
  const bandwidth=has("bw_buy_payments"),stock=has("inv_vendor_purchase_links","inventory_pos_documents","jos_inventory_branches");
  // A purchase belongs to the office whose stock received it. Other bills belong to the office that paid.
  parts.push(`SELECT -(v.id*10+4),v.tenant_id,'EXPENSE',${bandwidth?"CASE WHEN b.voucher_id IS NOT NULL THEN 'Bandwidth Bill' ELSE ":""}${stock?"CASE WHEN k.payable_id IS NOT NULL THEN 'Inventory Purchase' ELSE 'Vendor Payment' END":"'Vendor Payment'"}${bandwidth?" END":""},
    ${bandwidth?`CASE WHEN b.voucher_id IS NULL THEN 'Cash' ELSE ${headOf("b.method")} END`:"'Cash'"},v.net_minor,'vendor_payment',CAST(v.id AS TEXT),substr(v.counterparty,1,140),v.posted_on,v.actor_id,v.created_at,NULL,
    ${stock?`CASE WHEN k.payable_id IS NULL THEN ${collectorUnit("v.actor_id")} WHEN o.code GLOB 'erp:pop:[0-9]*' THEN 'p:'||substr(o.code,9) WHEN o.code GLOB 'erp:branch:[0-9]*' THEN 'b:'||substr(o.code,12) ELSE 'head' END`:collectorUnit("v.actor_id")}
   FROM accounting_journal_documents v${bandwidth?" LEFT JOIN bw_buy_payments b ON b.voucher_id=v.id AND b.tenant_id=v.tenant_id":""}${stock?` LEFT JOIN inv_vendor_purchase_links k ON k.payable_id=v.vendor_invoice AND k.tenant_id=v.tenant_id
    LEFT JOIN inventory_pos_documents d ON d.id=k.purchase_id LEFT JOIN jos_inventory_branches o ON o.id=d.branch_id`:""}
   WHERE v.tenant_id='${tenant}' AND v.kind='vendor_payment' AND v.posting_sign=1 AND v.reversed_by_reference IS NULL AND v.net_minor>0 AND v.posted_on>='${start}'`);
 }
 return "("+parts.join(" UNION ALL ")+")";
}

const LIVE="e.tenant_id=? AND e.voided_at IS NULL";
const signed="CASE e.entry_type WHEN 'INCOME' THEN e.amount ELSE -e.amount END";

async function headBalances(db:D1Database,tenant:string,day:string,units:string,ledger:string){
 const rows=await db.prepare(`SELECT e.account_head,
   coalesce(sum(CASE WHEN e.entry_date<?2 OR e.entry_date=?2 AND e.reference_type='opening' THEN ${signed} END),0) opening,
   coalesce(sum(CASE WHEN e.entry_date=?2 AND e.entry_type='INCOME' AND e.reference_type<>'opening' THEN e.amount END),0) income,
   coalesce(sum(CASE WHEN e.entry_date=?2 AND e.entry_type='EXPENSE' THEN e.amount END),0) expense
  FROM ${ledger} e WHERE e.tenant_id=?1 AND e.voided_at IS NULL AND e.unit IN (${units}) AND e.entry_date<=?2 GROUP BY e.account_head`)
  .bind(tenant,day).all<{account_head:AccountHead;opening:number;income:number;expense:number}>();
 const found=new Map(rows.results.map(r=>[r.account_head,r]));
 return ACCOUNT_HEADS.filter(h=>h!=="Other"||found.has(h)).map(h=>{
  const r=found.get(h)??{account_head:h,opening:0,income:0,expense:0};
  return {...r,closing:r.opening+r.income-r.expense};
 });
}

export async function loadAccounting(env:AuthEnv,request:Request,page:AccountingPage):Promise<AccountingData>{
 const a=await accountingAccess(env,request,page),db=env.DB,u=new URL(request.url),today=dhakaToday();
 const month=u.searchParams.get("month")||today.slice(0,7),day=u.searchParams.get("date")||today;
 const category=(u.searchParams.get("category")||"").trim().slice(0,80),head=u.searchParams.get("head")||"";
 const unit=u.searchParams.get("unit")||"";
 if(!validMonth(month)||!validDate(day)||head&&!ACCOUNT_HEADS.includes(head as AccountHead))fail("Invalid filter");
 if(unit&&!a.units.some(x=>x.key===unit))fail("You cannot view that office · এই অফিসের হিসাব দেখার অনুমতি নেই",403);
 const units=unitList(a.units,unit);
 const startDate=await syncAccountingEntries(db,a.tenant).catch(error=>{console.error("Accounting sync unavailable",error);return null;})
  ??await syncState(db,a.tenant);
 const ledger=await book(db,a.tenant,startDate);
 const type:EntryType|null=page==="income"?"INCOME":page==="expense"?"EXPENSE":null;
 const where=page==="daily"?" AND e.entry_date=?":" AND substr(e.entry_date,1,7)=?";
 const scope=page==="daily"?day:month;
 const filters=" AND e.unit IN ("+units+")"+(type?" AND e.entry_type='"+type+"'":"")+(category?" AND e.category=?":"")+(head?" AND e.account_head=?":"");
 const args=[a.tenant,scope,...(category?[category]:[]),...(head?[head]:[])];
 const limit=500;
 const [entries,totals,byCategory,categories,heads,byUnit]=await Promise.all([
  db.prepare(`SELECT e.id,e.entry_type,e.category,e.account_head,e.amount,e.reference_type,e.reference_id,e.note,e.entry_date,e.unit,e.created_at,e.voided_at,s.name created_by_name
   FROM ${ledger} e LEFT JOIN staff s ON s.id=e.created_by WHERE e.tenant_id=?${where}${filters}
   ORDER BY e.entry_date DESC,e.created_at DESC,e.id DESC LIMIT ${limit+1}`).bind(...args).all<Entry>(),
  db.prepare(`SELECT coalesce(sum(CASE WHEN e.entry_type='INCOME' AND e.reference_type<>'opening' THEN e.amount END),0) income,
   coalesce(sum(CASE WHEN e.entry_type='EXPENSE' THEN e.amount END),0) expense,
   coalesce(sum(CASE WHEN e.reference_type='opening' THEN e.amount END),0) opening
   FROM ${ledger} e WHERE ${LIVE}${where}${filters}`).bind(...args).first<{income:number;expense:number;opening:number}>(),
  db.prepare(`SELECT e.entry_type,e.category,sum(e.amount) amount,count(*) n FROM ${ledger} e
   WHERE ${LIVE}${where}${filters} AND e.reference_type<>'opening' GROUP BY e.entry_type,e.category ORDER BY e.entry_type DESC,amount DESC LIMIT 100`).bind(...args)
   .all<{entry_type:EntryType;category:string;amount:number;n:number}>(),
  db.prepare(`SELECT DISTINCT e.category FROM ${ledger} e WHERE ${LIVE} AND e.unit IN (${units})${type?" AND e.entry_type='"+type+"'":""} AND e.reference_type<>'opening' ORDER BY e.category LIMIT 200`)
   .bind(a.tenant).all<{category:string}>(),
  headBalances(db,a.tenant,page==="daily"?day:today,units,ledger),
  db.prepare(`SELECT e.unit,coalesce(sum(CASE WHEN e.entry_type='INCOME' AND e.reference_type<>'opening' THEN e.amount END),0) income,
   coalesce(sum(CASE WHEN e.entry_type='EXPENSE' THEN e.amount END),0) expense
   FROM ${ledger} e WHERE ${LIVE}${where}${filters} GROUP BY e.unit`).bind(...args).all<{unit:string;income:number;expense:number}>()
 ]);
 return {page,today,month,day,category,head,startDate,
  entries:entries.results.slice(0,limit),truncated:entries.results.length>limit,
  categories:categories.results.map(c=>c.category),totals:totals??{income:0,expense:0,opening:0},
  byCategory:byCategory.results,heads,canManage:canManageIn(a),requestId:crypto.randomUUID(),
  units:a.units,unit,headOffice:a.headOffice,byUnit:byUnit.results};
}

async function boundedForm(request:Request){
 const length=Number(request.headers.get("Content-Length")||0);
 if(!Number.isSafeInteger(length)||length>16384)fail("Accounting form exceeds size limit",413);
 if(!request.headers.get("Content-Type")?.startsWith("application/x-www-form-urlencoded"))fail("Only URL-encoded forms are supported",415);
 const body=await request.text();if(body.length>16384)fail("Accounting form exceeds size limit",413);
 return new URLSearchParams(body);
}

export async function mutateAccounting(env:AuthEnv,request:Request,page:AccountingPage){
 if(request.method!=="POST"||!isSameOrigin(request))fail("Same-origin POST required",403);
 const a=await accountingAccess(env,request,page),{tenant,actor}=a,db=env.DB;
 if(!canManageIn(a))fail("Accounting manage permission required · হিসাব সংরক্ষণের অনুমতি প্রয়োজন",403);
 const raw=await boundedForm(request),f=new FormData();raw.forEach((v,k)=>f.append(k,v));
 const intent=text(f,"intent",30,true),today=dhakaToday();
 const audit=(action:string,entity:string,after:unknown)=>db.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(?,?,'accounting','accounting_entry',?,?)")
  .bind(actor.staffId,"accounting."+action,entity,JSON.stringify({tenant_id:tenant,...after as object}));
 if(intent==="entry.create"||intent==="opening.create"){
  const requestId=text(f,"request_id",36,true);if(!validUUID(requestId))fail("Invalid request identifier");
  const opening=intent==="opening.create";
  const type=opening?"INCOME":text(f,"entry_type",10,true);
  if(type!=="INCOME"&&type!=="EXPENSE")fail("Invalid entry type");
  const head=text(f,"account_head",10,true) as AccountHead;if(!ACCOUNT_HEADS.includes(head))fail("Invalid account head");
  const category=opening?"Opening Balance":text(f,"category",80,true);
  const amount=parseTaka(text(f,"amount",18,true));if(amount===null)fail("Enter a valid amount above zero · সঠিক টাকার পরিমাণ লিখুন");
  const entryDate=text(f,"entry_date",10,true);if(!validDate(entryDate)||entryDate>today)fail("Choose a valid date that is not in the future");
  const note=text(f,"note",500)||null,refType=opening?"opening":"manual";
  const unit=text(f,"unit",20)||a.units[0].key;
  if(!a.units.some(x=>x.key===unit))fail("You cannot add to that office · এই অফিসে এন্ট্রি দেওয়ার অনুমতি নেই",403);
  const existing=await db.prepare("SELECT entry_type,category,account_head,amount,entry_date,coalesce(note,'') note,created_by,unit FROM accounting_entries WHERE tenant_id=? AND reference_type=? AND reference_id=?").bind(tenant,refType,requestId).first<{entry_type:string;category:string;account_head:string;amount:number;entry_date:string;note:string;created_by:number|null;unit:string}>();
  if(existing){
   if(existing.entry_type!==type||existing.category!==category||existing.account_head!==head||existing.amount!==amount||existing.entry_date!==entryDate||existing.note!==(note??"")||existing.created_by!==actor.staffId||existing.unit!==unit)fail("This form was already used for a different entry. Refresh and try again.",409);
   return {message:"Already saved · একই এন্ট্রি আবার যোগ হয়নি"};
  }
  const results=await db.batch([
   db.prepare(`INSERT INTO accounting_entries(tenant_id,entry_type,category,account_head,amount,reference_type,reference_id,note,entry_date,created_by,unit)
    VALUES(?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(tenant_id,reference_type,reference_id) DO NOTHING`).bind(tenant,type,category,head,amount,refType,requestId,note,entryDate,actor.staffId,unit),
   audit(opening?"opening.create":"entry.create",requestId,{entry_type:type,category,account_head:head,amount,entry_date:entryDate,unit})
  ]);
  if(results.some(r=>!r.success))fail("Accounting write unavailable",503);
  return {message:opening?"Opening balance saved · প্রারম্ভিক জের সংরক্ষিত":"Entry saved · এন্ট্রি সংরক্ষিত"};
 }
 if(intent==="entry.void"){
  const id=Number(text(f,"id",16,true)),reason=text(f,"reason",300,true);if(!Number.isSafeInteger(id)||id<1)fail("Invalid entry");
  const row=await db.prepare("SELECT reference_type,voided_at FROM accounting_entries WHERE tenant_id=? AND id=? AND unit IN ("+unitList(a.units)+")").bind(tenant,id).first<{reference_type:string;voided_at:string|null}>();
  if(!row)fail("Entry not found",404);
  if(AUTO_SOURCES.includes(row.reference_type))fail("This entry follows its ISP bill or POS receipt. Correct the original record instead.",409);
  if(row.voided_at)return {message:"Already voided · আগেই বাতিল করা হয়েছে"};
  await db.batch([
   db.prepare("UPDATE accounting_entries SET voided_at=CURRENT_TIMESTAMP,voided_by=?,note=substr(coalesce(note||char(10),'')||'Void: '||?,1,500) WHERE tenant_id=? AND id=? AND voided_at IS NULL").bind(actor.staffId,reason,tenant,id),
   audit("entry.void",String(id),{reason})
  ]);
  return {message:"Entry voided · এন্ট্রি বাতিল হয়েছে"};
 }
 if(intent==="start.update"){
  if(!a.headOffice)fail("Only Head Office can change the ledger start date",403);
  const start=text(f,"start_date",10,true);if(!validDate(start)||start>today)fail("Choose a valid start date that is not in the future");
  await syncState(db,tenant);
  await db.batch([
   db.prepare("UPDATE accounting_sync_state SET start_date=?,synced_at_ms=0,updated_by=?,updated_at=CURRENT_TIMESTAMP WHERE tenant_id=?").bind(start,actor.staffId,tenant),
   audit("start.update",tenant,{start_date:start})
  ]);
  await syncAccountingEntries(db,tenant,true);
  return {message:"Ledger start date updated · হিসাব শুরুর তারিখ হালনাগাদ হয়েছে"};
 }
 fail("Unknown accounting action");
}

// Dashboard Income / Expense / Cash On Hand. Returns null when the viewer has
// no accounting access or the schema is missing; each value stays null until
// at least one live entry exists, so the card keeps its empty state.
export async function readDashboardAccounting(env:AuthEnv,actor:StaffSession,rights:Rights):Promise<DashboardAccounting|null>{
 const db=env.DB;
 if(!canView(actor,rights)||!Object.values(ACCOUNTING_PAGES).some(p=>rights.pathLevel(p)>0))return null;
 if(!await accountingReady(db))return null;
 const {units}=await accountingUnits(db,actor);if(!units.length)return null;
 const tenant=await installationTenant(env).catch(()=>null);if(!tenant)return null;
 const start=await syncAccountingEntries(db,tenant).catch(error=>{console.error("Accounting sync unavailable",error);return null;})??await syncState(db,tenant);
 const ledger=await book(db,tenant,start);
 const today=dhakaToday(),month=today.slice(0,7);
 const row=await db.prepare(`SELECT count(*) n,
   sum(CASE WHEN e.entry_type='INCOME' AND e.reference_type<>'opening' AND substr(e.entry_date,1,7)=?2 THEN e.amount END) income,
   sum(CASE WHEN e.entry_type='EXPENSE' AND substr(e.entry_date,1,7)=?2 THEN e.amount END) expense,
   sum(CASE WHEN e.account_head='Cash' THEN ${signed} END) cash
  FROM ${ledger} e WHERE e.tenant_id=?1 AND e.voided_at IS NULL AND e.unit IN (${unitList(units)}) AND e.entry_date<=?3`)
  .bind(tenant,month,today).first<{n:number;income:number|null;expense:number|null;cash:number|null}>();
 const any=Number(row?.n)>0,show=(page:AccountingPage,v:number|null|undefined)=>any&&rights.pathLevel(ACCOUNTING_PAGES[page])>0?Number(v??0):null;
 return {income:show("income",row?.income),expense:show("expense",row?.expense),cash:show("daily",row?.cash),
  href:{income:ACCOUNTING_PAGES.income+"?month="+month,expense:ACCOUNTING_PAGES.expense+"?month="+month,cash:ACCOUNTING_PAGES.daily}};
}
