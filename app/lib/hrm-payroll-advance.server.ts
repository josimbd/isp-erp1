import {featureEnabled} from "./enterprise-controls.server";
import {installationTenant} from "./installation-identity.server";
import type {AuthEnv} from "./auth.server";

const storage="hrm_payroll_advance_deductions";
export async function advanceRecoveryReady(db:D1Database){
 return Boolean(await db.prepare("SELECT 1 AS ready FROM sqlite_schema WHERE type='table' AND name=?").bind(storage).first());
}
/** Null when salary advances are switched off or not installed; payroll then behaves as before. */
export async function advanceTenant(env:AuthEnv){
 if(!await advanceRecoveryReady(env.DB)||!await featureEnabled(env,"hrm_salary_advances"))return null;
 return installationTenant(env);
}
/** Recovered so far: cash/bank repayments plus amounts held by any payroll, drafts included. */
export const recoveredMinor=(advance:string)=>`(COALESCE((SELECT sum(r.amount_minor) FROM hrm_salary_advance_receipts r WHERE r.tenant_id=${advance}.tenant_id AND r.advance_id=${advance}.id AND r.kind='repayment'),0)+COALESCE((SELECT sum(d.amount_minor) FROM ${storage} d WHERE d.tenant_id=${advance}.tenant_id AND d.advance_id=${advance}.id),0))`;
export const payrollAdvanceTotal=(payroll:string)=>`COALESCE((SELECT sum(d.amount_minor) FROM ${storage} d WHERE d.payroll_id=${payroll}.id),0)`;

/**
 * Replaces the advance recovery of one pending draft, oldest advance first.
 * Everything runs in one batch: the old amount goes back to net salary, then up to
 * `target` paisa is taken without exceeding net salary or an outstanding balance.
 * Approved and paid payroll never match the pending guard.
 */
export async function applyAdvanceRecovery(db:D1Database,tenant:string,payrollId:number,target:number,actor:number){
 const held="(SELECT COALESCE(sum(amount_minor),0) FROM "+storage+" WHERE tenant_id=? AND payroll_id=?)";
 const pending="id=? AND status='pending'";
 const result=await db.batch([
  db.prepare(`UPDATE payroll SET deductions=deductions-${held}/100.0,net_salary=net_salary+${held}/100.0 WHERE ${pending}`).bind(tenant,payrollId,tenant,payrollId,payrollId),
  db.prepare(`DELETE FROM ${storage} WHERE tenant_id=? AND payroll_id=? AND EXISTS(SELECT 1 FROM payroll WHERE ${pending})`).bind(tenant,payrollId,payrollId),
  db.prepare(`INSERT INTO ${storage}(tenant_id,payroll_id,advance_id,amount_minor,created_by)
   WITH open AS (SELECT a.id,a.created_at,a.amount_minor-${recoveredMinor("a")} AS due,MIN(?,CAST(p.net_salary*100+0.000001 AS INTEGER)) AS cap
    FROM payroll p JOIN hrm_salary_advances a ON a.staff_id=p.staff_id WHERE p.id=? AND p.status='pending' AND a.tenant_id=? AND a.state='approved'
    AND EXISTS(SELECT 1 FROM hrm_salary_advance_receipts r WHERE r.tenant_id=a.tenant_id AND r.advance_id=a.id AND r.kind='disbursement' AND substr(r.payment_date,1,7)<=p.month)),
   queue AS (SELECT id,due,cap,COALESCE(sum(due) OVER (ORDER BY created_at,id ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING),0) AS ahead FROM open WHERE due>0)
   SELECT ?,?,id,MIN(due,cap-ahead),? FROM queue WHERE cap>ahead`).bind(target,payrollId,tenant,tenant,payrollId,actor),
  db.prepare(`UPDATE payroll SET deductions=deductions+${held}/100.0,net_salary=net_salary-${held}/100.0 WHERE ${pending}`).bind(tenant,payrollId,tenant,payrollId,payrollId),
  db.prepare(`INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,before_json,after_json) SELECT ?,'hrm.payroll.advance_recovery','hrm','payroll',?,NULL,json_object('advance_minor',${held}) WHERE changes()=1`).bind(actor,String(payrollId),tenant,payrollId)
 ]);
 return Number(result[3].meta?.changes||0)===1;
}
