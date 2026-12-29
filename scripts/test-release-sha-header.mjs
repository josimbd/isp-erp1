// Release-evidence regression: no production request, no secrets, no D1 writes.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const worker = readFileSync("workers/app.ts", "utf8");
const workflow = readFileSync(".github/workflows/github-ubuntu-deploy.yml", "utf8").replaceAll("\r\n", "\n");

const headerStart = worker.indexOf("function securityHeaders(response: Response): Response {");
const headerEnd = worker.indexOf("function requiredPermission(", headerStart);
assert.ok(headerStart >= 0 && headerEnd > headerStart, "Release evidence must remain inside existing response-header middleware");
const middleware = worker.slice(headerStart, headerEnd);
assert.ok(middleware.includes('X-Jupiter-Release-SHA'), "Header must cover normal protected Worker responses");
assert.ok(worker.includes("import.meta.env.VITE_JUPITERBD_RELEASE_SHA"), "Worker must use build-time release SHA");
assert.ok(worker.includes('headers.set("X-Jupiter-Release-SHA", releaseSha)'), "Every secured Worker response must expose exact build SHA");
assert.ok(worker.includes('if (/^[0-9a-f]{40}$/i.test(releaseSha))'), "Never emit an unknown or malformed release identifier");
assert.ok(workflow.includes('VITE_JUPITERBD_RELEASE_SHA: ${{ github.sha }}'), "GitHub Ubuntu build must embed triggering main commit SHA");
assert.match(workflow, /Deploy Cloudflare Worker \(no D1 migrations\)/, "Release evidence must not enable production database migrations");
assert.ok(workflow.includes("Verify custom-domain release SHA after deploy"), "Production deployment must verify the custom domain");
assert.ok(workflow.includes("EXPECTED_RELEASE_SHA: ${{ github.sha }}"), "Release verifier must compare against the exact commit");
assert.ok(workflow.includes("https://erp.jupiterbd.net/api/dashboard"), "Release verifier must request the custom domain");
assert.ok(workflow.includes("x-jupiter-release-sha:"), "Release verifier must check the response header");
assert.ok(workflow.includes("exit 1"), "Release verifier must fail closed on mismatches");
const triggerBlock = workflow.slice(workflow.indexOf("\non:\n"),workflow.indexOf("\npermissions:"));
assert.match(triggerBlock,/\n  workflow_dispatch:/,"Emergency workflow must remain manually callable");
assert.doesNotMatch(triggerBlock,/\n  (?:push|pull_request|schedule|workflow_run):/,"No automatic competing deploy trigger");
assert.match(workflow,/  deploy:\s*\n    if: github\.repository != 'josimbd\/isp-erp1' && \(github\.event_name == 'workflow_dispatch' && github\.ref == 'refs\/heads\/main'\)/,"Legacy deploy must remain held in the new QA repository and explicitly dispatched on main elsewhere");
console.log("PASS: immutable Worker release header and manual-only emergency deployment policy");
