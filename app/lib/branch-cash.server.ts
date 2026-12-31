import {audit,inScope,minor,optional,reference,wholeNumber,type SuiteActor} from "./branch-suite.server";
import {decideTransfer} from "./payment-transfer.server";

export type CashAccount={id:number;account_name:string;branch_id:number;branch_name:string;pop_name:string|null;balance:number};
export type Handover={id:number;request_number:string;from_account:string;to_account:string;amount:number;reason:string;status:string;requested_by:number;requester:string|null;approver:string|null;created_at:string;branch_name:string|null};
export type CashLine={id:number;account_name:string;direction:"in"|"out";amount:number;entry_type:string;description:string|null;created_at:string};
const cash=(s:SuiteActor)=>`FROM finance_accounts a JOIN branches b ON b.id=a.branch_id LEFT JOIN pops p ON p.id=a.pop_id
 WHERE a.account_type='cash' AND a.status='active' AND ${inScope("a.branch_id","a.pop_id")}`;
/** Own Branch cash uses the existing finance accounts, ledger and approved transfers. */
export async function branchCash(s:SuiteActor){
 const read=async()=>{
  const [accounts,head,handovers,lines,branches]=await Promise.all([
   s.db.prepare(`SELECT a.id,a.account_name,a.branch_id,b.name AS branch_name,p.name AS pop_name,
    COALESCE((SELECT SUM(CASE WHEN l.direction='in' THEN l.amount ELSE -l.amount END) FROM finance_ledger_entries l WHERE l.account_id=a.id),0) AS balance ${cash(s)} ORDER BY b.name,a.account_name`).bind(...s.binds).all<CashAccount>(),
   s.db.prepare("SELECT id,account_name FROM finance_accounts WHERE branch_id IS NULL AND pop_id IS NULL AND status='active' ORDER BY account_name").all<{id:number;account_name:string}>(),
   s.db.prepare(`SELECT t.id,t.request_number,t.from_account,t.to_account,t.amount,t.reason,t.status,t.requested_by,r.name AS requester,v.name AS approver,t.created_at,b.name AS branch_name
    FROM payment_transfer_requests t LEFT JOIN staff r ON r.id=t.requested_by LEFT JOIN staff v ON v.id=t.approved_by LEFT JOIN branches b ON b.id=t.from_branch_id
    WHERE t.from_branch_id IS NOT NULL AND t.to_branch_id IS NULL AND ${inScope("t.from_branch_id","t.from_pop_id")} ORDER BY t.id DESC LIMIT 100`).bind(...s.binds).all<Handover>(),
   s.db.prepare(`SELECT l.id,a.account_name,l.direction,l.amount,l.entry_type,l.description,l.created_at FROM finance_ledger_entries l JOIN finance_accounts a ON a.id=l.account_id
    WHERE a.id IN (SELECT a.id ${cash(s)}) ORDER BY l.id DESC LIMIT 100`).bind(...s.binds).all<CashLine>(),
   s.headOffice?s.db.prepare("SELECT id,name FROM branches WHERE status='active' ORDER BY name").all<{id:number;name:string}>():Promise.resolve({results:[]})
  ]);
  return {accounts:accounts.results,head:head.results,handovers:handovers.results,lines:lines.results,branches:branches.results};
 };
 return optional(read());
}
export async function createCashAccount(s:SuiteActor,f:FormData){
 if(!s.headOffice||!s.can("payments.accounts.manage"))throw new Response("Permission required",{status:403});
 const id=wholeNumber(f.get("branch_id")),opening=minor(f.get("opening")||"0"),branch=await s.db.prepare("SELECT name FROM branches WHERE id=? AND status='active'").bind(id).first<{name:string}>();
 if(!branch)throw new Response("Select an active branch.",{status:400});
 const name=branch.name.slice(0,60)+" · Cash-in-Hand";
 if(await s.db.prepare("SELECT 1 FROM finance_accounts WHERE account_name=? OR (branch_id=? AND pop_id IS NULL AND account_type='cash' AND status='active')").bind(name,id).first())throw new Response("This branch already has a cash account.",{status:409});
 await s.db.batch([
  s.db.prepare("INSERT INTO finance_accounts(account_name,account_type,created_by,branch_id) VALUES(?,'cash',?,?)").bind(name,s.actor.staffId,id),
  ...(opening?[s.db.prepare(`INSERT INTO finance_ledger_entries(account_id,direction,amount,currency,entry_type,reference_type,reference_id,description,created_by,branch_id)
   SELECT id,'in',?,'BDT','opening_balance','finance_account',CAST(id AS TEXT),'Opening balance',?,? FROM finance_accounts WHERE account_name=?`).bind(opening/100,s.actor.staffId,id,name)]:[]),
  audit(s,"branch.cash.create","branch",id,{name,opening_minor:opening})
 ]);
 return "Saved.";
}
export async function submitHandover(s:SuiteActor,f:FormData){
 if(!s.can("payments.transfer.request"))throw new Response("Permission required",{status:403});
 const from=wholeNumber(f.get("from")),to=wholeNumber(f.get("to")),amount=minor(f.get("amount")),ref=reference(f.get("reference")),note=String(f.get("note")||"").trim().slice(0,300);
 if(!amount)throw new Response("Enter a valid amount.",{status:400});
 const source=await s.db.prepare(`SELECT a.id,a.account_name,a.branch_id,a.pop_id,COALESCE((SELECT SUM(CASE WHEN l.direction='in' THEN l.amount ELSE -l.amount END) FROM finance_ledger_entries l WHERE l.account_id=a.id),0)
   -COALESCE((SELECT SUM(t.amount) FROM payment_transfer_requests t WHERE t.from_account_id=a.id AND t.status='pending'),0) AS free ${cash(s)} AND a.id=?`)
  .bind(...s.binds,from).first<{id:number;account_name:string;branch_id:number;pop_id:number|null;free:number}>();
 const target=await s.db.prepare("SELECT id,account_name FROM finance_accounts WHERE id=? AND branch_id IS NULL AND pop_id IS NULL AND status='active'").bind(to).first<{id:number;account_name:string}>();
 if(!source||!target)throw new Response("Select a branch cash account and a Head Office account.",{status:400});
 const old=await s.db.prepare("SELECT from_account_id,amount,requested_by FROM payment_transfer_requests WHERE request_number=?").bind(ref).first<{from_account_id:number;amount:number;requested_by:number}>();
 if(old){if(old.from_account_id===from&&Math.round(old.amount*100)===amount&&old.requested_by===s.actor.staffId)return "Handover sent to Head Office.";throw new Response("This reference is already used.",{status:409});}
 if(Math.round(source.free*100)<amount)throw new Response("The account does not have enough cash.",{status:409});
 await s.db.batch([
  s.db.prepare(`INSERT INTO payment_transfer_requests(request_number,from_account,to_account,amount,reference,reason,requested_by,from_account_id,to_account_id,from_branch_id,from_pop_id)
   VALUES(?,?,?,?,'branch_handover',?,?,?,?,?,?)`).bind(ref,source.account_name,target.account_name,amount/100,note||"Head Office handover",s.actor.staffId,source.id,target.id,source.branch_id,source.pop_id),
  audit(s,"branch.cash.handover","branch",source.branch_id,{reference:ref,amount_minor:amount,to:target.id})
 ]);
 return "Handover sent to Head Office.";
}
export async function decideHandover(s:SuiteActor,f:FormData){
 if(!s.headOffice||!s.can("payments.transfer.approve"))throw new Response("Permission required",{status:403});
 const id=wholeNumber(f.get("id")),decision=f.get("decision")==="approved"?"approved":f.get("decision")==="rejected"?"rejected":null;
 if(!decision||!await s.db.prepare("SELECT 1 FROM payment_transfer_requests WHERE id=? AND from_branch_id IS NOT NULL AND to_branch_id IS NULL").bind(id).first())throw new Response("Handover not found.",{status:404});
 const result=await decideTransfer(s.db,s.actor.staffId,id,decision,"");
 if(!result.ok)throw new Response(result.error,{status:result.status});
 return decision==="approved"?"Handover received.":"Handover rejected.";
}
