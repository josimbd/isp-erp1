import assert from "node:assert/strict";
import {accountPortal, mountAccountRoutes} from "./isp-account-portal.mjs";
import {rehearseRegistration} from "./registration-schema-review.mjs";
import {readFileSync} from "node:fs";

const origin = "https://site.example.invalid";
const landing = {fetch: () => new Response("site")};
let calls = 0;
const service = {fetch(request) {
  calls++;
  return new Response(new URL(request.url).pathname, {headers: {"Set-Cookie": "test=ok; Secure; HttpOnly"}});
}};
const settings = {ACCOUNT_ORIGIN: origin, ACCOUNT_PORTAL_ENABLED: "true", ACCOUNT_PORTAL: service};
function visit(path, env = settings, init) {
  const request = new Request(origin + path, init);
  return mountAccountRoutes({landing, accountRouter: accountPortal(request, env)}).fetch(request);
}
for (const path of ["/", "/erp", "/api/contact", "/pricing", "/accounting"]) {
  assert.equal(await (await visit(path)).text(), "site");
}
for (const env of [{}, {...settings, ACCOUNT_PORTAL_ENABLED: "false"}, {...settings, ACCOUNT_ORIGIN: ""}]) {
  assert.equal((await visit("/register", env)).status, 503);
}
assert.equal((await visit("/login?next=abc")).status, 404);
assert.equal((await visit("/trial/admin")).status, 404);
assert.equal((await visit("/trial/otp", settings, {method:"POST"})).status, 403);
assert.equal((await visit("/account", settings, {headers:{Authorization:"invalid"}})).status, 403);
assert.equal(calls, 0);
for (const path of ["/register", "/login", "/account/systems", "/account/app.mjs", "/trial/plans"]) {
  const response = await visit(path);
  assert.equal(await response.text(), path);
  assert.match(response.headers.get("Cache-Control"), /no-store/);
}
const verify = await visit("/trial/verify", settings, {method:"POST", headers:{Origin:origin}});
assert.match(verify.headers.get("Set-Cookie"), /HttpOnly/);
assert.equal((await visit("/login", {...settings, ACCOUNT_PORTAL:{fetch(){throw Error()}}})).status, 503);
assert.throws(() => rehearseRegistration("invalid"), /differs/);
console.log("PASS isolated public account routing, disabled state, same-origin, cookie, schema mismatch");
if (process.env.REGISTRATION_REVIEW_SQL) {
  console.log(rehearseRegistration(readFileSync(process.env.REGISTRATION_REVIEW_SQL, "utf8")));
}
