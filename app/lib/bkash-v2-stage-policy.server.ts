import {one,V2Error,type V2Env} from "./bkash-v2-token.server";
export const STAGE_TENANT="v2-preview-test001";
export type StageEnv=V2Env & {BKASH_V2_STAGE_ID?:string;BKASH_V2_STAGE_ONLY?:string;BKASH_V2_STAGE_ACCESS_KEY?:string;BKASH_V2_CREDENTIAL_VAULT_KEY?:string};
export type Stage={stage_id:string;customer_id:number;merchant_account_id:number;branch_id:number;package_id:number;enabled:number};
export async function stageScope(e:StageEnv):Promise<Stage>{
 if(e.BKASH_V2_STAGE_ONLY!=="true"||e.BKASH_V2_ENVIRONMENT!=="sandbox"||e.BKASH_V2_ENABLED!=="true"||e.BKASH_V2_LIVE_APPROVED||e.BKASH_V2_MERCHANT_ACCOUNT_ID||!/^([a-f0-9]{64})$/.test(e.BKASH_V2_STAGE_ID||"")||e.PAYMENT_POLICY_MODE!=="owner_standalone"||e.PAYMENT_POLICY_DB||e.PAYMENT_POLICY_TENANT_ID)throw new V2Error("PREVIEW_ONLY",403);
 const stage=await one<Stage>(e,"SELECT s.* FROM bkash_v2_stage_control s JOIN customers c ON c.id=s.customer_id JOIN payment_merchant_accounts m ON m.id=s.merchant_account_id WHERE s.stage_id=? AND c.client_code='TEST-001' COLLATE BINARY AND c.archived_at IS NULL AND c.package_id=s.package_id AND c.branch_id=s.branch_id AND m.provider='BKASH_TOKENIZED_CHECKOUT' AND m.environment='sandbox' AND m.status='verified' AND m.branch_id=s.branch_id AND NOT EXISTS(SELECT 1 FROM customers other WHERE other.id<>c.id) AND NOT EXISTS(SELECT 1 FROM payment_merchant_accounts other WHERE other.environment='live')",e.BKASH_V2_STAGE_ID);
 if(!stage)throw new V2Error("PREVIEW_DB_MARKER_MISMATCH",403);return stage;
}
