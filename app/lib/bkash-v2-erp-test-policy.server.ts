import {one,run,all,V2Error,clock,type V2Env} from "./bkash-v2-token.server";
import {paymentPortalTenant} from "./payment-tenant-policy.server";
export const TEST_SOURCE="provider-server-verify:bkash-v2-erp-test";
export const TEST_LEDGER="bKash V2 Sandbox";
export type TestEnv=V2Env & {BKASH_V2_ERP_TEST_ALLOWED?:string;BKASH_V2_ERP_TEST_MAX_ID?:string;BKASH_V2_ERP_TEST_CUTOFF_UTC?:string;BKASH_V2_STAGE_ONLY?:string};
export function testRuntime(e:TestEnv,t:string){
 return t==="owner_standalone"&&paymentPortalTenant(e)===t&&e.BKASH_V2_ERP_TEST_ALLOWED==="true"&&e.BKASH_V2_ENVIRONMENT==="sandbox"&&e.BKASH_V2_ENABLED==="true"&&e.BKASH_V2_STAGE_ONLY!=="true"&&/^[1-9]\d{0,11}$/.test(e.BKASH_V2_ERP_TEST_MAX_ID??"")&&/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(e.BKASH_V2_ERP_TEST_CUTOFF_UTC??"");
}
export async function testState(e:TestEnv,t:string){
 if(!testRuntime(e,t))return {enabled:false,count:0,approved:false};
 const x=await one<{enabled:number;count:number}>(e,"SELECT enabled,(SELECT COUNT(*) FROM bkash_v2_erp_test_customers x WHERE x.tenant_id=s.tenant_id) AS count FROM bkash_v2_erp_test_control s WHERE tenant_id=?",t);
 return {enabled:x?.enabled===1,count:x?.count??0,approved:!!x};
}
// First confirmation snapshots only the existing customers; later toggles never expand it.
export async function controlTest(e:TestEnv,t:string,actor:number,enable:boolean,confirmation:unknown){
 if(!testRuntime(e,t))throw new V2Error("ERP_SANDBOX_LOCKED",403);
 const mode=await one<{environment:string}>(e,"SELECT environment FROM bkash_v2_mode_control WHERE tenant_id=?",t);
 if(mode&&mode.environment!=="sandbox")throw new V2Error("ERP_SANDBOX_LOCKED",403);
 if(enable&&confirmation!=="APPROVE EXISTING TEST CLIENTS")throw new V2Error("OWNER_CONFIRMATION_REQUIRED",403);
 const existing=await testState(e,t);
 if(!existing.approved&&enable){
  await e.DB.batch([
   e.DB.prepare("INSERT INTO bkash_v2_erp_test_control VALUES(?,1,?,?)").bind(t,actor,clock()),
   e.DB.prepare("INSERT INTO bkash_v2_erp_test_customers(tenant_id,customer_id,client_code) SELECT ?,id,client_code FROM customers WHERE archived_at IS NULL AND client_code IS NOT NULL AND trim(client_code)<>'' AND id<=? AND datetime(created_at)<=datetime(?)").bind(t,Number(e.BKASH_V2_ERP_TEST_MAX_ID),e.BKASH_V2_ERP_TEST_CUTOFF_UTC),
   e.DB.prepare("INSERT INTO finance_accounts(account_name,account_type,status,created_by) SELECT ?,'cash','active',? WHERE NOT EXISTS(SELECT 1 FROM finance_accounts WHERE account_name=? COLLATE NOCASE)").bind(TEST_LEDGER,actor,TEST_LEDGER)
  ]);
 }else if(existing.approved){await run(e,"UPDATE bkash_v2_erp_test_control SET enabled=? WHERE tenant_id=?",enable?1:0,t);}
 return testState(e,t);
}
export async function requireTest(e:TestEnv,t:string){
 if(!testRuntime(e,t)||!(await testState(e,t)).enabled)throw new V2Error("ERP_SANDBOX_OFF",403);
 const control=await one<{enabled:number;environment:string}>(e,"SELECT enabled,environment FROM bkash_v2_mode_control WHERE tenant_id=?",t);
 if(control?.enabled!==1||control.environment!=="sandbox")throw new V2Error("ERP_SANDBOX_OFF",403);
}
export async function testInvoices(e:TestEnv,t:string,code:unknown){
 await requireTest(e,t);
 if(typeof code!=="string"||code.trim().length<1||code.length>100)throw new V2Error("CUSTOMER_CODE_REQUIRED");
 const x=await all<{id:number;client_code:string}>(e,"SELECT c.id,c.client_code FROM bkash_v2_erp_test_customers x JOIN customers c ON c.id=x.customer_id AND c.client_code=x.client_code COLLATE BINARY WHERE x.tenant_id=? AND c.archived_at IS NULL AND c.client_code=? COLLATE BINARY LIMIT 2",t,code.trim());
 if(x.length!==1)throw new V2Error("TEST_CUSTOMER_NOT_FOUND_OR_AMBIGUOUS",404);
 const invoices=await all<{id:number;invoice_number:string;due:number}>(e,"SELECT i.id,i.invoice_number,ROUND((i.amount-COALESCE((SELECT SUM(p.amount+COALESCE(p.discount_amount,0)) FROM payments p WHERE p.invoice_id=i.id AND p.payment_status='completed'),0))*100) AS due FROM invoices i WHERE i.customer_id=? AND i.archived_at IS NULL AND i.status IN('unpaid','partial','overdue') AND NOT EXISTS(SELECT 1 FROM payments p WHERE p.invoice_id=i.id AND p.payment_status='pending') ORDER BY i.id DESC LIMIT 100",x[0].id);
 return {customerId:x[0].id,customerCode:x[0].client_code,invoices:invoices.filter(i=>Number.isSafeInteger(i.due)&&i.due>0)};
}
// This fence is evaluated again inside the same atomic financial write.
export const erpTestProofSql="EXISTS(SELECT 1 FROM bkash_v2_erp_test_control s JOIN bkash_v2_mode_control m ON m.tenant_id=s.tenant_id JOIN bkash_v2_erp_test_orders o ON o.tenant_id=s.tenant_id JOIN bkash_v2_erp_test_customers x ON x.tenant_id=o.tenant_id AND x.customer_id=o.customer_id JOIN customers c ON c.id=x.customer_id AND c.client_code=x.client_code COLLATE BINARY JOIN bkash_v2_transactions t ON t.merchant_invoice_number=o.merchant_invoice_number AND t.tenant_id=o.tenant_id WHERE s.tenant_id=? AND s.enabled=1 AND m.enabled=1 AND m.environment='sandbox' AND c.archived_at IS NULL AND t.environment='sandbox' AND t.status='verified' AND t.payment_id IS NOT NULL AND t.sandbox_invoice='ERP-'||o.invoice_id AND o.merchant_invoice_number=? AND o.invoice_id=? AND o.customer_id=? AND t.amount_minor=? AND t.trx_id=? AND EXISTS(SELECT 1 FROM invoices i WHERE i.id=o.invoice_id AND i.customer_id=o.customer_id AND i.archived_at IS NULL AND i.status IN('unpaid','partial','overdue') AND NOT EXISTS(SELECT 1 FROM payments pp WHERE pp.invoice_id=i.id AND pp.payment_status='pending') AND ROUND((i.amount-COALESCE((SELECT SUM(pp.amount+COALESCE(pp.discount_amount,0)) FROM payments pp WHERE pp.invoice_id=i.id AND pp.payment_status='completed'),0))*100)=t.amount_minor))";
