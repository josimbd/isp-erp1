import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import ts from "typescript";

// Execute the actual Worker method without loading its unrelated HTTP modules.
const source = readFileSync("workers/app.ts", "utf8");
const parsed = ts.createSourceFile("worker.ts", source, ts.ScriptTarget.Latest, true);
let method;
function visit(node) {
  if (ts.isMethodDeclaration(node) && node.name.getText(parsed) === "scheduled") method = node;
  ts.forEachChild(node, visit);
}
visit(parsed);
assert.ok(method, "Worker scheduled method must exist");
const methodSource = method.getText(parsed).replace(/^async scheduled\(/, "async function scheduled(")
  .replace(/\bimport\(/g, "importFixture(");
const javascript = ts.transpileModule(methodSource + "\nreturn scheduled;", {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None },
}).outputText;
let installationBlocked = false, monitoringAllowed = true;
const automationCalls = [], opticalCalls = [], nagadCalls = [], imports = [], messages = [], routerTicks = [];
const noOp = async () => ({});
const bindings = {
  commercialGate:async()=>null, requireLicensedAction:async()=>null,
  installationGate: async () => installationBlocked,
  monitoringInstallation: async () => monitoringAllowed,
  importFixture: async path => {
    imports.push(path);
    if (path.endsWith("collector-automation.server")) return {
      runCollectorAutomations: async (env, time) => { automationCalls.push({ env, time }); return {}; },
    };
    if (path.endsWith("optical-discovery.server")) return {
      runOpticalScheduledProjection: async env => { opticalCalls.push(env); },
    };
    if (path.endsWith("nagad-checkout.server")) return {
      recoverNagad: async env => { nagadCalls.push(env); },
    };
    return { deliverSupportNotifications: noOp, expirePortalPromises: noOp, expireStaffGrace: noOp };
  },
  syncTenantPackage: noOp, detectNmsDeviceOutages: noOp, rollupNmsMetrics: noOp,
  readDailyBillingPreflight: noOp, runIpamRetention: noOp,
  runHrmSecurityArchive: async () => ({ ok: true }), runStorageGovernanceReadOnly: noOp,
  runAutoSuspend: noOp, runMonthlyBtrcDisSchedule: noOp, runDueDiscovery: async env => { routerTicks.push(env); },
  compactIpamReceipts: noOp, runMonthEndCustomerInactivity: noOp, runScheduledMonthlyBilling: noOp,
  dispatchInvoiceNotificationQueue: noOp, runCustomerSchedules: noOp, reconcileTurboBoosts: noOp,
  runScheduledAutoOff: noOp, prepareMikrotikAgentCommand: noOp, enqueueMikrotikAgentCommand: noOp,
  console: { warn: (...values) => messages.push(values), error: (...values) => messages.push(values), info() {} },
};
const scheduled = new Function(...Object.keys(bindings), javascript)(...Object.values(bindings));
const now = Date.UTC(2026, 11, 2, 0);
async function tick(mode, cron = "*/5 * * * *") {
  automationCalls.length = 0; opticalCalls.length = 0; nagadCalls.length = 0; imports.length = 0; messages.length = 0; routerTicks.length = 0;
  const pending = [], env = { ISP_PRODUCT_MODE: mode, DB: { prepare: () => ({ first: async () => null }) } };
  await scheduled({ cron, scheduledTime: now }, env, { waitUntil: promise => pending.push(promise) });
  await Promise.all(pending);
  assert.deepEqual(messages, [], "No fixture error should disguise a missed integration");
  return env;
}
installationBlocked = true;
await tick("monitoring"); assert.equal(imports.length, 0);
await tick("erp"); assert.equal(imports.length, 0);
installationBlocked = false; monitoringAllowed = false;
await tick("monitoring"); assert.equal(imports.length, 0, "Unverified monitoring installation cannot run automation");
monitoringAllowed = true;
for (const mode of ["monitoring", "erp"]) {
  const env = await tick(mode);
  assert.deepEqual(automationCalls, [{ env, time: now }], "Exactly one bounded automation invocation per five-minute tick");
  assert.equal(imports.filter(path => path.endsWith("collector-automation.server")).length, 1);
  assert.deepEqual(opticalCalls,[env],"One bounded optical projection per authorized five-minute tick");
  assert.equal(imports.filter(path => path.endsWith("optical-discovery.server")).length,1);
  assert.deepEqual(nagadCalls, mode === "erp" ? [env] : [], "Nagad recovery runs once per ERP five-minute tick and never in monitoring mode");
  await tick(mode, "0 2 * * *"); assert.equal(automationCalls.length, 0); assert.equal(opticalCalls.length,0); assert.equal(nagadCalls.length,0);
  await tick(mode, "5 18 * * *"); assert.equal(automationCalls.length, 0); assert.equal(opticalCalls.length,0); assert.equal(nagadCalls.length,0);
}
const minuteEnv=await tick("erp","* * * * *");
assert.deepEqual(routerTicks,[minuteEnv],"Dedicated minute tick runs only router synchronization");
assert.equal(automationCalls.length,0,"Minute tick does not accelerate collector automation");
assert.equal(opticalCalls.length,0,"Minute tick does not accelerate optical projection");
assert.equal(nagadCalls.length,0,"Minute tick does not run Nagad recovery");
assert.equal(imports.length,0,"Minute tick does not run billing/support/other imports");
await tick("monitoring","* * * * *");assert.equal(routerTicks.length,0,"Monitoring-only installation retains its existing scheduler");
installationBlocked=true;await tick("erp","* * * * *");assert.equal(routerTicks.length,0,"Unverified installation never runs router synchronization");
assert.ok(JSON.parse(readFileSync("wrangler.jsonc","utf8")).triggers.crons.includes("* * * * *"));
console.log("PASS Collector scheduled hook: five-minute automation preserved; separate one-minute router-only tick with installation gates");
