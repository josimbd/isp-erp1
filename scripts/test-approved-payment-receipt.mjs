import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const route = readFileSync("app/routes/billing-payment-receipt.tsx", "utf8");
const routes = readFileSync("app/routes.ts", "utf8");
const collection = readFileSync("app/routes/daily-collection.tsx", "utf8");

assert.ok(routes.includes('route("billing/payment-receipt", "routes/billing-payment-receipt.tsx")'), "receipt route is registered");
assert.ok(route.includes('hasPermission(session, "payments.view")'), "requires payment-view permission");
assert.ok(route.includes("lower(p.payment_status)='completed'"), "only completed payments can produce a receipt");
assert.ok(route.includes("AND p.approved_at IS NOT NULL"), "a completed payment must have recorded approval before an approved receipt can print");
assert.ok(collection.includes("p.payment_status,p.approved_at,p.notes"), "collection loader includes approval metadata");
assert.ok(!route.includes("export async function action("), "payment receipt must remain read-only");
assert.ok(route.includes("i.archived_at IS NULL") && route.includes("c.archived_at IS NULL"), "archived invoices and customers are excluded");
assert.ok(route.includes("paymentReviewAllowed(env.DB, Number(payment.customer_id), session)"), "receipt is checked against the actor's Branch/POP scope");
assert.ok(route.includes("if (!await paymentReviewAllowed("), "out-of-scope receipt requests fail closed");
assert.ok(route.includes('"Cache-Control": "no-store"'), "receipt response is not cached");
assert.match(collection, /p\.payment_status==="completed"&&p\.approved_at&&p\.invoice_id&&<a href=\{\"\/billing\/payment-receipt\?payment_id=\"/);
assert.ok(route.indexOf("if (!await paymentReviewAllowed(")<route.indexOf("SELECT referenced_months_json"),"Reference tags are loaded only after the approved receipt scope check");
assert.match(route,/Referenced months \(receipt note only\)/);
assert.match(route,/Not separate invoice payments/);
console.log("PASS: approved payment receipt authorization, status, scope, cache, and UI guards");

await import("./test-billing-email.mjs");
