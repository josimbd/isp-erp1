// Local/browser-only test. A fake status endpoint is used; no ERP/provider writes.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { mkdtemp, rm } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";

const playwright = process.env.PLAYWRIGHT_MODULE
  ? await import(pathToFileURL(process.env.PLAYWRIGHT_MODULE).href)
  : await import("playwright");
const dir = await mkdtemp(resolve(tmpdir(), "bkash-settings-ui-"));
let server;
let browser;
try {
  const bundled = await build({
    absWorkingDir: process.cwd(),
    stdin: {
      contents: `import {createRoot} from "react-dom/client"; import React from "react";
      import {createMemoryRouter,RouterProvider} from "react-router";
      import Settings from "./app/routes/settings.payments.bkash-paybill-v14";
      const router=createMemoryRouter([{path:"/",Component:Settings,loader:()=>location.search === "?review" ? {review:[{trx_id:"FIXTURE-42",invoice_id:31,amount_minor:50000,billing_period:"2026-12",reason:"verification_unavailable"}]} : {}}]);
      createRoot(document.querySelector("#app")).render(<RouterProvider router={router}/>);`,
      loader: "tsx", resolveDir: process.cwd(),
    },
    bundle: true, write: false, outdir: dir, jsx: "automatic",
    plugins: [{ name: "fixture-only-auth", setup(builder) {
      builder.onResolve({ filter: /(?:auth\.server|payment-settings-access\.server|installation-identity\.server|bkash-paybill-v14\.server|use-ui-language)$/ }, args =>
        ({ path: args.path, namespace: "fixture" }));
      builder.onLoad({ filter: /.*/, namespace: "fixture" }, () => ({
        contents: `export function getStaffSession(){ return null; }
          export function settingsTabAccess(){ return {mfs:false}; }
          export function installationTenant(){ return "fixture"; }
          export function bkashV14ReviewQueue(){ return []; }
          export function useUiLanguage(){ return {language:location.search === "?bn" ? "bn" : "en"}; }`,
      }));
    } }],
  });
  const js = bundled.outputFiles.find(file => file.path.endsWith(".js")).text;
  const css = bundled.outputFiles.find(file => file.path.endsWith(".css")).text;
  let configured = false;
  let ready = true;
  let reject = false;
  const writes = [];
  const recordedRequests = [];
  server = createServer(async (req, res) => {
    recordedRequests.push(req.url);
    if (req.url === "/app.js") {
      res.writeHead(200, { "Content-Type": "application/javascript" }).end(js);
    } else if (req.url === "/app.css") {
      res.writeHead(200, { "Content-Type": "text/css" }).end(css);
    } else if (req.url === "/api/bkash-paybill-v14/settings") {
      if (req.method === "GET") {
        res.writeHead(200, { "Content-Type": "application/json" })
          .end(JSON.stringify({ success: true, configured, ready, enabled:false, ingress:false }));
        return;
      }
      assert.equal(req.method, "POST");
      assert.equal(req.headers["content-type"], "application/json");
      assert.equal(req.headers.origin, `http://127.0.0.1:${server.address().port}`);
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      writes.push(JSON.parse(Buffer.concat(chunks).toString("utf8")));
      // A returned error payload is never reflected in the browser.
      if (reject) {
        res.writeHead(403, { "Content-Type": "application/json" })
          .end(JSON.stringify({ error: "MUST_NOT_DISPLAY" }));
        return;
      }
      configured = true;
      res.writeHead(200, { "Content-Type": "application/json" }).end('{"success":true}');
    } else {
      res.writeHead(200, { "Content-Type": "text/html" }).end(
        '<!doctype html><style>body{font:16px/1.5 sans-serif}p[role]{min-height:1.5rem}</style><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
        '<link rel="stylesheet" href="/app.css"><div id="app"></div><script src="/app.js"></script>',
      );
    }
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  browser = await playwright.chromium.launch({
    executablePath: process.env.CHROMIUM_BINARY || undefined, headless: true,
    args: ["--no-sandbox", "--disable-dev-shm-usage"],
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  const page = await browser.newPage({ viewport: { width: 360, height: 640 } });
  page.setDefaultTimeout(7000);
  const fixture = { username: "synthetic-ui-fixture", password: "synthetic-password", keyValue: "synthetic-key" };
  const fill = async () => {
    await page.getByLabel(/^UserName(?:\s*Configured)?$/).fill(fixture.username);
    await page.getByLabel(/^Password(?:\s*Configured)?$/).fill(fixture.password);
    await page.getByLabel(/^keyValue(?:\s*Configured)?$/).fill(fixture.keyValue);
  };
  await page.goto(base);
  await page.getByText("No credentials saved.").waitFor({ state: "attached" });
  assert.equal(await page.getByLabel("Password").getAttribute("type"), "password");
  assert.equal(await page.getByLabel("keyValue").getAttribute("type"), "password");
  await fill();
  await page.locator("form").dispatchEvent("submit");
  await page.getByText("Credentials saved.", { exact: true }).waitFor({ state: "attached" });
  assert.deepEqual(writes, [fixture]);
  assert.equal(await page.getByLabel("Password").inputValue(), "");
  assert.equal(await page.getByLabel("keyValue").inputValue(), "");
  assert.equal(await page.getByLabel("UserName").inputValue(), "");
  assert.deepEqual(await page.evaluate(() => [sessionStorage.length, localStorage.length]), [0, 0]);
  assert.ok(recordedRequests.every(url => Object.values(fixture).every(secret => !url.includes(secret))));
  assert.equal(new URL(page.url()).search, "");
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  reject = true;
  await fill();
  await page.locator("form").dispatchEvent("submit");
  await page.getByRole("alert").filter({hasText:/Save could not be confirmed/}).waitFor({ state: "attached" });
  assert.equal(await page.getByText("MUST_NOT_DISPLAY").count(), 0);
  assert.equal(await page.getByLabel("Password").inputValue(), "");
  await page.goto(base + "/?bn");
  await page.getByRole("button", { name: "ক্রেডেনশিয়াল বদলান" }).waitFor({ state: "attached" });
  assert.equal(await page.getByLabel("UserName").inputValue(), "");
  await page.goto(base + "/?review");
  await page.getByRole("heading", {name: "Payments awaiting review"}).waitFor({state: "attached"});
  assert.match(await page.getByText("FIXTURE-42").locator("..").textContent(), /500\.00.*Verification unavailable/);
  assert.equal(await page.getByRole("button", { name: /approve|settle/i }).count(), 0);
  ready = false;
  await page.goto(base);
  await page.getByText("Credential storage is not ready.").waitFor({ state: "attached" });
  assert.equal(await page.getByLabel("Password").count(), 0);
  console.log("bKash PayBill v1.4 settings UI: JSON POST, initial/rotation states, no secret echo or persistence, failed save, Bengali, narrow viewport and storage-readiness gates passed.");
} finally {
  await browser?.close();
  if (server) await new Promise(resolve => server.close(resolve));
  await rm(dir, { recursive: true, force: true });
}
