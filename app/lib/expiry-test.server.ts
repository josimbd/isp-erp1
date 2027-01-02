import { billingHeaders, maskedPhone, portalPppoeName, type BillingPortalEnv } from "./billing-portal.server";
import { projectPortal, type PortalView } from "./expired-portal-view.server";
import { getPaymentSettlementScope } from "./payment-settlement.server";
import type { StaffSession } from "./auth.server";

type Candidate = { id: number; name: string; code: string; mobile: string; expiry: string; paused: number };
export type TestResult = { customers?: Candidate[]; portal?: PortalView; error?: string };
export async function testCustomer(env: BillingPortalEnv, actor: StaffSession, form: FormData) {
  const respond = (value: TestResult) => Response.json(value, { headers: billingHeaders });
  if (form.get("op") === "preview") {
    const id = Number(form.get("customer"));
    if (!Number.isSafeInteger(id) || id < 1 || !(await getPaymentSettlementScope(env.DB, id, actor)).allowed)
      return respond({ error: "গ্রাহক পাওয়া যায়নি।" });
    const found = await env.DB.prepare("SELECT 1 FROM customers WHERE id=? AND archived_at IS NULL")
      .bind(id)
      .first();
    if (!found) return respond({ error: "গ্রাহক পাওয়া যায়নি।" });
    return respond({ portal: await projectPortal(env, id, true) });
  }
  const q = String(form.get("query") ?? "").trim();
  if (q.length > 80 || (q && q.length < 2)) return respond({ error: "কমপক্ষে দুটি অক্ষর লিখুন।" });
  const username = await portalPppoeName(env.DB);
  const paused = "q.desired_state='off' AND q.sync_state='synced' AND q.requested_by_staff_id IS NULL";
  const stmt = env.DB
    .prepare(`SELECT c.id,c.name,c.client_code AS code,coalesce(nullif(c.mobile_number,''),c.phone) AS mobile,
   substr(c.expire_date,1,10) AS expiry,CASE WHEN ${paused} THEN 1 ELSE 0 END AS paused
   FROM customers c LEFT JOIN customer_connection_control q ON q.customer_id=c.id
   WHERE c.archived_at IS NULL AND ${q ? `(instr(lower(c.name),lower(?))>0 OR lower(c.client_code)=lower(?) OR lower(${username})=lower(?) OR c.mobile_number=? OR c.phone=?)` : paused}
   ORDER BY paused DESC,c.id DESC LIMIT 20`);
  const rows = await (q ? stmt.bind(q, q, q, q, q) : stmt).all<Candidate>();
  return respond({ customers: rows.results.map((c) => ({ ...c, mobile: maskedPhone(c.mobile || "") })) });
}
