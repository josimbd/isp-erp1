import type {PaymentPolicyEnv} from "./payment-tenant-policy.server";
import {paymentPortalTenant} from "./payment-tenant-policy.server";
import type {UpayMode,UpayEvidence} from "./upay-provider.server";
import type {MerchantEnvelope} from "./payment-merchant-vault.server";
export type UpayEnv=PaymentPolicyEnv & {PAYMENT_CREDENTIAL_ENCRYPTION_KEY?:string};
export const UPAY_TEST_LEDGER="upay Sandbox — test money only";
export const UPAY_TEST_SOURCE="provider-server-verify:upay-sandbox";
export type UpayControl={environment:UpayMode;profileId:string;revision:string;enabled:boolean;erpEnabled:boolean};
export type UpayRun={id:string;invoiceRef:string;profileId:string;revision:string;createdAt:string;updatedAt:string;amountMinor:number;kind:"synthetic"|"erp";status:"creating"|"checkout_ready"|"verifying"|"verified"|"settled"|"review"|"failed";customerId?:number;customerCode?:string;invoiceId?:number;sessionId?:string;checkout?:Pick<MerchantEnvelope,"encrypted_credentials"|"encryption_iv">;error?:string;steps:UpayEvidence[];lastVerify?:number;paymentKey?:string};
export const upayPrefix=(tenant:string)=>"payments:upay:v1:"+tenant+":";
export const upayControlKey=(tenant:string)=>upayPrefix(tenant)+"control";
export const upayRunKey=(tenant:string,id:string)=>upayPrefix(tenant)+"run:"+id;
export const validUpayId=(v:unknown):v is string=>typeof v==="string"&&/^\d{24}$/.test(v);
export const upayOrderId=()=>Date.now().toString()+String(crypto.getRandomValues(new Uint32Array(1))[0]).padStart(10,"0")+String(crypto.getRandomValues(new Uint8Array(1))[0]%10);
export async function readUpay<T>(e:UpayEnv,key:string):Promise<{raw:string;value:T}|null>{
 const row=await e.DB.prepare("SELECT value FROM settings WHERE key=?").bind(key).first<{value:string}>();
 return row?{raw:row.value,value:JSON.parse(row.value) as T}:null;
}
export const controlDefault:UpayControl={environment:"sandbox",profileId:"",revision:"",enabled:false,erpEnabled:false};
export async function upayControl(e:UpayEnv,t:string){return (await readUpay<UpayControl>(e,upayControlKey(t)))?.value??controlDefault;}
export const upayCohortAvailable=(e:UpayEnv,t:string)=>t==="owner_standalone"&&paymentPortalTenant(e)===t;
// Existing explicitly approved historical test cohort only. Never expand it
// automatically or depend on bKash master/mode; upay has its own OFF switch.
export async function upayCohortCount(e:UpayEnv,t:string){
 if(!upayCohortAvailable(e,t))return 0;
 return (await e.DB.prepare("SELECT COUNT(*) AS n FROM bkash_v2_erp_test_customers x JOIN customers c ON c.id=x.customer_id AND c.client_code=x.client_code COLLATE BINARY WHERE x.tenant_id=? AND c.archived_at IS NULL").bind(t).first<{n:number}>())?.n??0;
}
export async function upayTestInvoices(e:UpayEnv,t:string,code:unknown){
 const control=await upayControl(e,t);
 if(!upayCohortAvailable(e,t)||control.environment!=="sandbox"||!control.enabled||!control.erpEnabled)throw Error("UPAY_ERP_SANDBOX_OFF");
 if(typeof code!=="string"||!code.trim()||code.length>100)throw Error("UPAY_CUSTOMER_CODE_REQUIRED");
 const customers=(await e.DB.prepare("SELECT c.id,c.client_code FROM bkash_v2_erp_test_customers x JOIN customers c ON c.id=x.customer_id AND c.client_code=x.client_code COLLATE BINARY WHERE x.tenant_id=? AND c.client_code=? COLLATE BINARY AND c.archived_at IS NULL LIMIT 2").bind(t,code.trim()).all<{id:number;client_code:string}>()).results;
 if(customers.length!==1)throw Error("UPAY_TEST_CUSTOMER_NOT_APPROVED");
 const customer=customers[0];
 const invoices=(await e.DB.prepare("SELECT i.id,i.invoice_number,ROUND((i.amount-COALESCE((SELECT SUM(p.amount+COALESCE(p.discount_amount,0)) FROM payments p WHERE p.invoice_id=i.id AND p.customer_id=i.customer_id AND p.payment_status='completed'),0))*100) AS due FROM invoices i WHERE i.customer_id=? AND i.archived_at IS NULL AND i.status IN('unpaid','partial','overdue') AND NOT EXISTS(SELECT 1 FROM payments p WHERE p.invoice_id=i.id AND p.payment_status='pending') ORDER BY i.id DESC LIMIT 100").bind(customer.id).all<{id:number;invoice_number:string;due:number}>()).results;
 return {customerId:customer.id,customerCode:customer.client_code,invoices:invoices.filter(x=>Number.isSafeInteger(x.due)&&x.due>=100&&x.due<=10000000000)};
}
