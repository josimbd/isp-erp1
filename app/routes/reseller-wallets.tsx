import { StudioTable } from "../components/StudioTable";
import {WalletReturns} from "../components/WalletReturns";
import {returnWorkspace,handleReturn} from "../lib/wallet-return.server";
import {Form,useActionData,useLoaderData} from "react-router";
import type {LoaderFunctionArgs,ActionFunctionArgs} from "react-router";
import {getStaffSession,hasPermission,isSameOrigin,type AuthEnv} from "../lib/auth.server";
import {installationTenant} from "../lib/installation-identity.server";
async function access(env:AuthEnv,request:Request,write=true){
 const actor=await getStaffSession(env,request,false,{throwOnError:true});
 if(!actor)throw new Response("Staff required",{status:401});
 if(!hasPermission(actor,"payments.wallet.view"))throw new Response("Wallet permission required",{status:403});
 const scoped=!!await env.DB.prepare("SELECT 1 FROM enterprise_staff_scopes WHERE staff_id=? LIMIT 1").bind(actor.staffId).first();
 const legacyScoped=await env.DB.prepare("SELECT 1 FROM staff_branch_scopes WHERE staff_id=? LIMIT 1").bind(actor.staffId).first();
 const manage=!legacyScoped&&!scoped&&["admin","super_admin"].includes(actor.role)&&hasPermission(actor,"payments.settlement.settings");
 if(!manage&&(write||!scoped||!hasPermission(actor,"payments.branch_ledger.view")))throw new Response("Wallet permission required",{status:403});
 return {tenant:await installationTenant(env),actor,manage};
}
type Wallet={id:number;scope:string;enabled:number;mode:string;rate_bps:number;credit_limit_minor:number;credit_expires_ms:number|null;balance:number;revision:number};
type Account={id:number;account_name:string};
type Entry={reversible:number|null;balance_after:number;actor_id:number|null;actor_name:string|null;reason:string|null;scope:string;ref:string;kind:string;delta_minor:number;gross_minor:number;tenant_minor:number;noted_at:string};
async function loadWallets({context,request}:LoaderFunctionArgs){
 const env=context.cloudflare.env as AuthEnv,{tenant,actor,manage}=await access(env,request,false);
 const fence=manage?"":` AND w.enabled=1 AND EXISTS(SELECT 1 FROM enterprise_staff_scopes sc WHERE sc.staff_id=? AND
   ((sc.pop_id IS NULL AND w.scope='branch:'||sc.branch_id) OR EXISTS(SELECT 1 FROM pops p WHERE w.scope='pop:'||p.id
     AND p.branch_id IS sc.branch_id AND (sc.pop_id IS NULL OR sc.pop_id=p.id))))`;
 const args=manage?[tenant]:[tenant,actor.staffId];
 const [wallets,entries]=await Promise.all([
   env.DB.prepare(`SELECT w.id,w.scope,w.enabled,w.revision,
    ${hasPermission(actor,"payments.wallet.mode.view")?"w.mode":"NULL"} mode,
    ${hasPermission(actor,"payments.wallet.commission.view")?"w.rate_bps":"NULL"} rate_bps,
    ${hasPermission(actor,"payments.wallet.credit.view")?"w.credit_limit_minor,w.credit_expires_ms":"NULL credit_limit_minor,NULL credit_expires_ms"},
    coalesce(sum(e.delta_minor),0) balance FROM reseller_wallets w LEFT JOIN reseller_wallet_entries e ON w.id=e.wallet_id
     WHERE w.tenant_id=?${fence} GROUP BY w.id ORDER BY scope`).bind(...args).all<Wallet>(),
   !hasPermission(actor,"payments.wallet.history.view")?Promise.resolve({results:[] as Entry[]}):env.DB.prepare(`SELECT w.scope,e.ref,CASE WHEN e.ref GLOB 'clawback:*' THEN 'BALANCE_CLAWBACK' WHEN e.ref GLOB 'clawback-reversal:*' THEN 'BALANCE_CLAWBACK_REVERSAL' ELSE e.kind END AS kind,
     e.delta_minor,e.gross_minor,e.tenant_minor,e.noted_at,e.actor_id,CASE WHEN e.ref GLOB 'clawback-reversal:*' THEN r.reason ELSE c.reason END reason, CASE WHEN e.ref GLOB 'clawback:*' AND r.clawback_id IS NULL THEN c.id END reversible,
     SUM(e.delta_minor) OVER (PARTITION BY e.wallet_id ORDER BY e.id ROWS UNBOUNDED PRECEDING) AS balance_after
     ,staff.name AS actor_name FROM reseller_wallet_entries e JOIN reseller_wallets w ON w.id=e.wallet_id LEFT JOIN staff ON staff.id=e.actor_id
     LEFT JOIN reseller_wallet_clawbacks c ON c.wallet_id=e.wallet_id AND c.tenant_id=w.tenant_id AND e.ref IN ('clawback:'||c.id,'clawback-reversal:'||c.id)
     LEFT JOIN reseller_wallet_clawback_reversals r ON r.clawback_id=c.id AND r.tenant_id=c.tenant_id
     WHERE w.tenant_id=? AND w.enabled=1${fence} ORDER BY e.id DESC LIMIT 100`).bind(...args).all<Entry>()]);
 const choices=manage?(await env.DB.prepare(`SELECT 'branch:'||id scope,name FROM branches WHERE status='active' UNION ALL
   SELECT 'pop:'||id,name FROM pops WHERE status='active' UNION ALL SELECT 'reseller:'||id,name FROM bw_resellers WHERE status='active' ORDER BY name`).all<{scope:string;name:string}>()).results:[];
 const accounts=manage?(await env.DB.prepare("SELECT id,account_name FROM finance_accounts WHERE branch_id IS NULL AND pop_id IS NULL AND status='active' ORDER BY account_name").all<Account>()).results:[];
 const canReturn=manage&&hasPermission(actor,"payments.wallet.return");
 return {showHistory:hasPermission(actor,"payments.wallet.history.view"),canReturn,canApproveReturn:manage&&hasPermission(actor,"payments.wallet.return.approve"),canRecharge:manage&&hasPermission(actor,"payments.wallet.recharge"),returns:canReturn&&hasPermission(actor,"payments.wallet.return.approve")?await returnWorkspace(env.DB,tenant):null,wallets:wallets.results,entries:entries.results,accounts,choices,manage:manage&&["terms","credit.view","mode.view","commission.view"].every(k=>hasPermission(actor,"payments.wallet."+k))};
}
function amount(v:FormDataEntryValue|null){
 const value=String(v??"").trim();
 if(!/^\d{1,9}(?:\.\d{1,2})?$/.test(value))throw new Response("Invalid amount",{status:400});
 const [units,fraction=""]=value.split(".");return Number(units)*100+Number(fraction.padEnd(2,"0"));
}
async function updateWallet({context,request}:ActionFunctionArgs){
 const env=context.cloudflare.env as AuthEnv,{tenant,actor}=await access(env,request);
 if(!isSameOrigin(request)||request.method!=="POST")throw new Response("Invalid request",{status:403});
 const f=await request.formData(),scope=String(f.get("scope")||""),intent=String(f.get("intent")||"save");
 const needed=["clawback","request-return"].includes(intent)?"return":
  ["reverse-clawback","approve-return"].includes(intent)?"return.approve":
  intent==="entry"?(f.get("kind")==="funding"?"recharge":"return"):"terms";
 if(!hasPermission(actor,"payments.wallet."+needed))throw new Response("Wallet action permission required",{status:403});
 if(["service-terms","save-return-policy","approve-return","request-return"].includes(intent))return handleReturn(env.DB,tenant,actor.staffId,f);
 const match=/^(branch|pop|reseller):([1-9]\d*)$/.exec(scope);if(!match)throw new Response("Invalid owner",{status:400});
 const wallet=await env.DB.prepare("SELECT * FROM reseller_wallets WHERE tenant_id=? AND scope=?").bind(tenant,scope).first<Wallet>();
 if(intent==="clawback"){
  if(!wallet?.enabled)throw new Response("Wallet unavailable",{status:409});
  const reference=String(f.get("ref")||"").trim(),reason=String(f.get("reason")||"").trim();
  const sum=amount(f.get("amount")),account=Number(f.get("account_id"));
  if(!/^[\w./-]{1,72}$/.test(reference)||!reason||reason.length>500||!sum||!Number.isSafeInteger(account)||account<1)
    throw new Response("Enter an amount, reason, reference and head office account",{status:400});
  try{
    await env.DB.prepare(`INSERT INTO reseller_wallet_clawbacks(tenant_id,wallet_id,reference,amount_minor,account_id,actor_id,reason)
      VALUES(?,?,?,?,?,?,?) ON CONFLICT(tenant_id,reference) DO NOTHING`).bind(tenant,wallet.id,reference,sum,account,actor.staffId,reason).run();
  }catch(e){
    if(/insufficient unused balance|inactive head office account|head office administrator required/.test(String(e)))return {message:"Available balance, account or permission changed."};
    throw e;
  }
  const posted=await env.DB.prepare("SELECT id FROM reseller_wallet_clawbacks WHERE tenant_id=? AND reference=? AND wallet_id=? AND amount_minor=? AND account_id=? AND actor_id=? AND reason=?")
    .bind(tenant,reference,wallet.id,sum,account,actor.staffId,reason).first();
  return {message:posted?"Unused balance returned to the main ISP account.":"This reference belongs to another transaction."};
 }
 if(intent==="reverse-clawback"){
  const reason=String(f.get("reason")||"").trim(),id=Number(f.get("clawback_id"));
  if(!wallet?.enabled||!Number.isSafeInteger(id)||id<1||!reason||reason.length>500)
    throw new Response("Invalid reversal",{status:400});
  const result=await env.DB.prepare(`INSERT INTO reseller_wallet_clawback_reversals(clawback_id,tenant_id,actor_id,reason)
    SELECT id,tenant_id,?,? FROM reseller_wallet_clawbacks WHERE id=? AND tenant_id=? AND wallet_id=?
    ON CONFLICT(clawback_id) DO NOTHING`).bind(actor.staffId,reason,id,tenant,wallet.id).run();
  return {message:result.meta.changes?"Reversal posted to both accounts.":"No new reversal posted."};
 }
 if(intent==="entry"){
  if(!wallet?.enabled)throw new Response("Wallet unavailable",{status:409});
  const ref=String(f.get("ref")||"").trim(),kind=String(f.get("kind")),sum=amount(f.get("amount"));
  if(!/^[\w./-]{1,72}$/.test(ref)||!["funding","charge"].includes(kind)||sum===0)throw new Response("Invalid transaction",{status:400});
  const delta=kind==="charge"?-sum:sum;
  const {walletReplay}=await import("../../src/core/idempotency");
  const replay=await walletReplay(env.DB,tenant,wallet.id,ref,actor.staffId,kind,delta);
  if(replay!==null)return {message:replay?"Entry recorded":"Transaction reference or wallet state changed"};
  try{await env.DB.prepare("INSERT OR IGNORE INTO reseller_wallet_entries(wallet_id,ref,kind,delta_minor,actor_id) SELECT id,?,?,?,? FROM reseller_wallets WHERE id=? AND tenant_id=? AND enabled=1 AND NOT EXISTS(SELECT 1 FROM reseller_wallet_entries WHERE wallet_id=? AND ref=?)").bind("operator:"+ref,kind,delta,actor.staffId,wallet.id,tenant,wallet.id,"operator:"+ref).run()}catch(e){if(String(e).includes("wallet credit limit"))return {message:"Credit limit exceeded"};throw e}
  const prev=await env.DB.prepare("SELECT delta_minor,kind FROM reseller_wallet_entries WHERE wallet_id=? AND ref=? AND actor_id=?").bind(wallet.id,"operator:"+ref,actor.staffId).first<{delta_minor:number;kind:string}>();
  return {message:prev?.delta_minor===delta&&prev.kind===kind?"Entry recorded":"Transaction reference or wallet state changed"};
 }
 const mode=String(f.get("mode")),rate=amount(f.get("rate")),limit=mode==="postpaid"?amount(f.get("limit")):0,enabled=f.get("enabled")==="on"?1:0,rev=Number(f.get("revision")||0);
 if(!["prepaid","postpaid"].includes(mode)||rate>10000||!Number.isSafeInteger(rev)||rev<0)throw new Response("Invalid wallet terms",{status:400});
 if(intent!=="save")throw new Response("Unknown wallet action",{status:400});
 const expiry=String(f.get("expiry")||"keep");
 if(!["keep","never","days"].includes(expiry))throw new Response("Invalid credit expiry",{status:400});
 let expires=mode==="postpaid"&&expiry==="keep"?(wallet?.credit_expires_ms??null):null;
 if(mode==="postpaid"&&expiry==="days"){
  const days=Number(f.get("expiry_days"));if(!Number.isSafeInteger(days)||days<1||days>36500)throw new Response("Invalid number of days",{status:400});
  expires=Date.now()+days*86400000;
 }
 const creditChanged=limit!==(wallet?.mode==="postpaid"?wallet.credit_limit_minor:0)||(mode==="postpaid"&&(expires??null)!==(wallet?.credit_expires_ms??null));
 if(creditChanged&&actor.role!=="super_admin")return {message:"Only the ISP Super Admin can set a credit limit."};
 const owners={branch:"branches",pop:"pops",reseller:"bw_resellers"} as const;
 const owner=await env.DB.prepare("SELECT id FROM "+owners[match[1] as keyof typeof owners]+" WHERE id=? AND status='active'").bind(Number(match[2])).first();
 if(!owner&&enabled)throw new Response("Inactive owner",{status:400});
 const save=rev?env.DB.prepare("UPDATE reseller_wallets SET mode=?,rate_bps=?,credit_limit_minor=?,credit_expires_ms=?,enabled=?,revision=revision+1 WHERE tenant_id=? AND scope=? AND revision=?").bind(mode,rate,limit,expires,enabled,tenant,scope,rev):
   env.DB.prepare("INSERT OR IGNORE INTO reseller_wallets(tenant_id,scope,mode,rate_bps,credit_limit_minor,credit_expires_ms,enabled) SELECT tenant_id,?,?,?,?,?,? FROM reseller_wallet_installation WHERE tenant_id=?").bind(scope,mode,rate,limit,expires,enabled,tenant);
 const [,result]=await env.DB.batch([env.DB.prepare("INSERT OR IGNORE INTO reseller_wallet_installation(singleton,tenant_id) VALUES(1,?)").bind(tenant),save]);
 return {message:result.meta.changes?"Wallet terms saved":"Wallet changed. Reload before saving."};
}
import {useState} from "react";
import "../components/expired-portal.css";
const money=(v:number)=>(v/100).toFixed(2);
function Terms({w,choices}:{w?:Wallet;choices:{scope:string;name:string}[]}){
 const [mode,setMode]=useState(w?.mode||"prepaid"),[expiry,setExpiry]=useState("keep");
 return <Form method="post" className="expired-grid">{w?<input type="hidden" name="scope" value={w.scope}/>:<label>Branch / POP / reseller<select name="scope" required>{choices.map(c=><option key={c.scope} value={c.scope}>{c.name} · {c.scope}</option>)}</select></label>}<input type="hidden" name="revision" value={w?.revision||0}/><label>Billing mode<select name="mode" value={mode} onChange={e=>setMode(e.target.value)}><option>prepaid</option><option>postpaid</option></select></label><label>Commission (%)<input type="number" name="rate" min="0" max="100" step=".01" defaultValue={(w?.rate_bps||0)/100} required/></label>{mode==="postpaid"&&<label>Credit limit (BDT)<input type="number" name="limit" min="0" step=".01" defaultValue={money(w?.credit_limit_minor||0)} required/></label>}{mode==="postpaid"&&<><small>Lowering the limit preserves existing debt. নতুন সীমা ভবিষ্যৎ ডেবিটে প্রযোজ্য হবে।</small>
 <label>Unused credit expiry · অব্যবহৃত ক্রেডিটের মেয়াদ<select name="expiry" value={expiry} onChange={e=>setExpiry(e.target.value)}>
 <option value="keep">Keep current expiry</option><option value="never">No expiry</option><option value="days">Expire after days</option></select></label>
 {w?.credit_expires_ms&&<small>{new Date(w.credit_expires_ms).toISOString()}</small>}
 {expiry==="days"&&<label>Days from save · আজ থেকে দিন<input name="expiry_days" type="number" min="1" max="36500" defaultValue="1" required/></label>}
 <small>After expiry, new debits can use the positive balance. মেয়াদ শেষে জমা টাকা খরচ করা যাবে, নতুন ঋণ নেওয়া যাবে না।</small></>}
 <label><input type="checkbox" name="enabled" defaultChecked={!!w?.enabled}/> Enable wallet and commission</label><button>Save terms</button></Form>;
}
function WalletClawbacks({wallets,accounts,choices}:{wallets:Wallet[];accounts:Account[];choices:{scope:string;name:string}[]}){
 const enabled=wallets.filter(wallet=>wallet.enabled);
 const [owner,setOwner]=useState("");
 const selected=enabled.find(wallet=>wallet.scope===owner)??enabled[0];
 return <section className="expired-editor"><h2>Deduct / Clawback Balance · অব্যবহৃত টাকা ফেরত</h2>
  {selected?<><label>Branch / POP wallet <select value={selected.scope} onChange={e=>setOwner(e.target.value)}>{enabled.map(w=><option key={w.id} value={w.scope}>{choices.find(c=>c.scope===w.scope)?.name??w.scope}</option>)}</select></label>
   <Clawback key={selected.id} wallet={selected} accounts={accounts}/></>:<p>Enable a wallet below to return its unused funds to the main ISP. / অব্যবহৃত টাকা মূল ISP-তে ফেরত দিতে নিচে একটি ওয়ালেট চালু করুন।</p>}</section>;
}
function Clawback({wallet,accounts}:{wallet:Wallet;accounts:Account[]}){
 const [requested,setRequested]=useState("");
 const value=Number(requested),valid=Number.isFinite(value)&&value>0&&value<=wallet.balance/100;
 return <section><h3>Previous → New Balance · আগের ও নতুন ব্যালেন্স</h3>
 <Form method="post" className="expired-grid">
  <input type="hidden" name="intent" value="clawback"/><input type="hidden" name="scope" value={wallet.scope}/>
  <label>Amount · টাকা<input name="amount" type="number" min=".01" max={money(Math.max(0,wallet.balance))} step=".01" value={requested} onChange={e=>setRequested(e.target.value)} required/></label>
  <label>Credit to main ISP account · মূল ISP হিসাব<select name="account_id" required defaultValue=""><option value="">Select account</option>
   {accounts.map(a=><option key={a.id} value={a.id}>{a.account_name}</option>)}</select></label>
  <label>Reason · কারণ<input name="reason" maxLength={500} required/></label><label>Unique reference · রেফারেন্স<input name="ref" maxLength={72} required/></label>
  <output aria-live="polite">{valid?`Wallet ৳${money(wallet.balance)} − ৳${value.toFixed(2)} = ৳${money(wallet.balance-Math.round(value*100))}. Main ISP +৳${value.toFixed(2)}.`:"Enter an amount within the unused balance."}</output>
  <small>মূল ISP হিসাবে এই পরিমাণ যোগ হবে এবং ওয়ালেট থেকে একই টাকা কমবে। The credit limit is excluded from available cash.</small>
  <button disabled={!valid||!accounts.length}>Return balance · টাকা ফেরত নিন</button>
 </Form></section>;
}
function missingWalletSchema(error:unknown){
 return /no such (?:table: (?:main\.)?(?:reseller_wallet\w*|wallet_\w+)|column: (?:w\.)?credit_expires_ms)\b/i.test(String(error));
}
export async function loader(args:LoaderFunctionArgs){
 try{return {ready:true as const,...await loadWallets(args)};}
 catch(error){if(!missingWalletSchema(error))throw error;return {ready:false as const};}
}
export async function action(args:ActionFunctionArgs){
 try{return await updateWallet(args);}
 catch(error){
  if(!missingWalletSchema(error))throw error;
  throw new Response("Wallet schema unavailable",{status:503,headers:{"Cache-Control":"no-store"}});
 }
}
export default function Wallets(){
 const data=useLoaderData<typeof loader>(),result=useActionData<typeof action>();
 if(!data.ready)return <main className="support-workspace"><h1>Branch, POP &amp; reseller wallets</h1><p role="status">Wallet setup is pending. Balances and transactions are unavailable until the wallet migrations are applied.</p></main>;
 const {wallets,entries,choices,accounts,manage,returns}=data;
 return <main className="support-workspace"><p><a href="/pop/wallets">← Wallets &amp; Recharge / ওয়ালেট ও রিচার্জ</a></p><h1>Branch Funding &amp; Wallet</h1><a href="/pop/funding?view=register">Funding register / আগের তহবিলের হিসাব</a>{result&&<p role="status">{result.message}</p>}
 {data.canReturn&&<WalletClawbacks wallets={wallets} accounts={accounts} choices={choices}/>}
 {returns&&<WalletReturns data={returns} scopes={wallets.filter(w=>w.enabled&&/^(branch|pop):/.test(w.scope)).map(w=>w.scope)}/>}
 {manage&&<details open><summary>Add wallet · ওয়ালেট তৈরি</summary><Terms choices={choices.filter(c=>!wallets.some(w=>w.scope===c.scope))}/></details>}
 {wallets.map(w=><section className="expired-editor" key={w.id}><h2>{choices.find(c=>c.scope===w.scope)?.name||w.scope}</h2>{manage&&<details open><summary>Prepaid / Postpaid · ওয়ালেটের ঋণসীমা</summary><Terms w={w} choices={choices} key={w.revision}/></details>}
 {!!w.enabled&&<><p>Balance · BDT {money(w.balance)}</p>{data.canRecharge&&<Form method="post" id={"fund-"+w.scope} className="expired-grid"><input type="hidden" name="scope" value={w.scope}/><input type="hidden" name="intent" value="entry"/><label>Transaction<select name="kind"><option value="funding">Funding</option>{data.canReturn&&<option value="charge">Charge</option>}</select></label><label>Amount (BDT)<input name="amount" type="number" min=".01" step=".01" required/></label><label>Unique reference<input name="ref" required/></label><button>Record entry</button></Form>}
 {data.showHistory&&<StudioTable tableId="t1"><caption>Recent entries (BDT)</caption><thead><tr>{["Date","Reference","Movement","Previous balance / আগের ব্যালান্স","Credit or debit / জমা বা খরচ","New balance / নতুন ব্যালান্স","Gross collected","ISP share","Created by / এন্ট্রিকারী","Reason / কারণ"].map(h=><th key={h}>{h}</th>)}</tr></thead><tbody>{entries.filter(e=>e.scope===w.scope).map(e=><tr key={e.ref}><td>{e.noted_at}</td><td>{e.ref}</td><td>{e.kind}</td><td>{money(e.balance_after-e.delta_minor)}</td><td>{money(e.delta_minor)}</td><td>{money(e.balance_after)}</td><td>{money(e.gross_minor)}</td><td>{money(e.tenant_minor)}</td><td>{e.actor_name??e.actor_id??"System / সিস্টেম"}</td><td>{e.reason??"—"}{data.canApproveReturn&&e.reversible&&<details><summary>Reverse clawback / টাকা ফেরত দিন</summary>
 <Form method="post"><input type="hidden" name="intent" value="reverse-clawback"/><input type="hidden" name="scope" value={w.scope}/>
 <input type="hidden" name="clawback_id" value={e.reversible}/><label>Reason / কারণ<input name="reason" required maxLength={500}/></label>
 <p>Return {money(-e.delta_minor)} from the ISP account to this wallet. / মূল হিসাব থেকে এই টাকা ওয়ালেটে ফেরত যাবে।</p><button>Post reversal / ফেরত দিন</button></Form></details>}</td></tr>)}</tbody></StudioTable>}</>}</section>)}</main>;
}
