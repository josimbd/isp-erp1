type Transfer={id:number;request_number:string;from_account:string;to_account:string;amount:number;requested_by:number;status:string};
const refuse=(status:number,error:string)=>({ok:false as const,status,error});
/** Approve or reject one pending transfer. Approval posts both accounts in one write. */
export async function decideTransfer(db:D1Database,staffId:number,id:number,decision:"approved"|"rejected",reason:string){
 const transfer=await db.prepare("SELECT id,request_number,from_account,to_account,amount,requested_by,status FROM payment_transfer_requests WHERE id=?").bind(id).first<Transfer>();
 if(!transfer)return refuse(404,"Transfer request not found");
 if(transfer.status!=="pending")return refuse(409,"Transfer request is no longer pending");
 if(Number(transfer.requested_by)===staffId)return refuse(403,"You cannot approve or reject your own transfer request");
  try{
    if(decision==="approved"){
      const [from,to]=await Promise.all([
        db.prepare("SELECT id FROM finance_accounts WHERE account_name=? COLLATE NOCASE AND status='active'").bind(transfer.from_account).first<{id:number}>(),
        db.prepare("SELECT id FROM finance_accounts WHERE account_name=? COLLATE NOCASE AND status='active'").bind(transfer.to_account).first<{id:number}>()
      ]);
      if(!from||!to)return refuse(409,"Both source and destination must be created as active Finance Accounts before approval");
      const balance=await db.prepare("SELECT COALESCE(SUM(CASE WHEN direction='in' THEN amount ELSE -amount END),0) AS amount FROM finance_ledger_entries WHERE account_id=?").bind(from.id).first<{amount:number}>();
      if(Number(balance?.amount||0)+0.00001<Number(transfer.amount))return refuse(409,"Insufficient ledger balance in the source account");
      const results=await db.batch([
        db.prepare("UPDATE payment_transfer_requests SET status='completed',approved_by=?,approved_at=datetime('now'),completed_at=datetime('now'),updated_at=datetime('now') WHERE id=? AND status='pending' AND approved_by IS NULL AND requested_by<>? AND (SELECT COALESCE(SUM(CASE WHEN direction='in' THEN amount ELSE -amount END),0) FROM finance_ledger_entries WHERE account_id=?)>=?").bind(staffId,id,staffId,from.id,transfer.amount),
        db.prepare("INSERT INTO finance_ledger_entries(account_id,direction,amount,currency,entry_type,reference_type,reference_id,description,created_by) SELECT ?,'out',?,'BDT','account_transfer','payment_transfer',?,?,? WHERE EXISTS(SELECT 1 FROM payment_transfer_requests WHERE id=? AND status='completed' AND approved_by=?) AND NOT EXISTS(SELECT 1 FROM finance_ledger_entries WHERE reference_type='payment_transfer' AND reference_id=? AND direction='out' AND entry_type='account_transfer')").bind(from.id,transfer.amount,transfer.request_number,"Transfer to "+transfer.to_account,staffId,id,staffId,transfer.request_number),
        db.prepare("INSERT INTO finance_ledger_entries(account_id,direction,amount,currency,entry_type,reference_type,reference_id,description,created_by) SELECT ?,'in',?,'BDT','account_transfer','payment_transfer',?,?,? WHERE EXISTS(SELECT 1 FROM payment_transfer_requests WHERE id=? AND status='completed' AND approved_by=?) AND NOT EXISTS(SELECT 1 FROM finance_ledger_entries WHERE reference_type='payment_transfer' AND reference_id=? AND direction='in' AND entry_type='account_transfer')").bind(to.id,transfer.amount,transfer.request_number,"Transfer from "+transfer.from_account,staffId,id,staffId,transfer.request_number),
        db.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) SELECT ?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM payment_transfer_requests WHERE id=? AND status='completed' AND approved_by=?) AND NOT EXISTS(SELECT 1 FROM erp_audit_logs WHERE module='payments' AND entity_type='payment_transfer' AND entity_id=? AND action='payment_transfer.completed')").bind(staffId,"payment_transfer.completed","payments","payment_transfer",String(id),JSON.stringify({decision,reason,amount:transfer.amount,from:transfer.from_account,to:transfer.to_account}),id,staffId,String(id))
      ]);
      if(Number(results[0]?.meta?.changes||0)!==1)return refuse(409,"Transfer request was already processed");
      return {ok:true as const,message:"Transfer approved and posted to both account ledgers"};
    }
    const results=await db.batch([
      db.prepare("UPDATE payment_transfer_requests SET status='rejected',approved_by=?,approved_at=datetime('now'),updated_at=datetime('now') WHERE id=? AND status='pending' AND approved_by IS NULL AND requested_by<>?").bind(staffId,id,staffId),
      db.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) SELECT ?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM payment_transfer_requests WHERE id=? AND status='rejected' AND approved_by=?) AND NOT EXISTS(SELECT 1 FROM erp_audit_logs WHERE module='payments' AND entity_type='payment_transfer' AND entity_id=? AND action='payment_transfer.rejected')").bind(staffId,"payment_transfer.rejected","payments","payment_transfer",String(id),JSON.stringify({decision,reason}),id,staffId,String(id))
    ]);
    if(Number(results[0]?.meta?.changes||0)!==1)return refuse(409,"Transfer request was already processed");
    return {ok:true as const,message:"Transfer request rejected"};
  }catch{return refuse(500,"Transfer decision could not be saved; no ledger posting was confirmed");}
}
/** Staff with a Branch/POP assignment see only transfers of that Branch/POP. */
export const transferScope=`(NOT EXISTS(SELECT 1 FROM enterprise_staff_scopes WHERE staff_id=?) OR EXISTS(SELECT 1 FROM enterprise_staff_scopes mine WHERE mine.staff_id=?
 AND (requested_by=mine.staff_id OR (from_branch_id IS NOT NULL AND mine.branch_id=from_branch_id AND (mine.pop_id IS NULL OR mine.pop_id=from_pop_id))
  OR (to_branch_id IS NOT NULL AND mine.branch_id=to_branch_id AND (mine.pop_id IS NULL OR mine.pop_id=to_pop_id)))))`;
/** An assigned Branch/POP staff member cannot accept money for the Head Office. */
export const transferHeadOffice=async(db:D1Database,staffId:number)=>
 !await db.prepare("SELECT 1 FROM enterprise_staff_scopes WHERE staff_id=? LIMIT 1").bind(staffId).first();
