const fs = require("node:fs"),
  path = require("node:path"),
  http = require("node:http"),
  assert = require("node:assert/strict");
const root = path.resolve(__dirname, "..");
const dep = (p) => require(require.resolve(p, { paths: [root] }));
const ts = dep("typescript"),
  esbuild = dep("esbuild"),
  { Miniflare, convertV4MiniflareOptions } = dep("miniflare");
for (const ext of [".ts", ".tsx"])
  require.extensions[ext] = (m, p) =>
    m._compile(
      ts.transpileModule(fs.readFileSync(p, "utf8"), {
        compilerOptions: {
          module: ts.ModuleKind.CommonJS,
          jsx: ts.JsxEmit.ReactJSX,
          target: ts.ScriptTarget.ES2022,
          esModuleInterop: true,
        },
      }).outputText,
      p,
    );
// Node loads only the server side of the TSX. Supply the real CSS to
// the browser page below, without evaluating styles as CommonJS.
require.extensions[".css"] = () => {};
const css=fs.readFileSync(path.join(root,"app/styles/studio-shell.css"),"utf8");
const { chromium } = require("playwright"),
  route = require(path.join(root, "app/routes/settings.nocode-studio.tsx"));
const token = require("node:crypto").randomBytes(32).toString("hex");
const mkReq = (url, headers = {}, method = "GET", body) =>
  new Request(url, { method, headers, body });
async function run() {
  const js = await esbuild.build({
    absWorkingDir: root,
    stdin: {
      contents: `
import React from 'react';import{createRoot}from'react-dom/client';import{createBrowserRouter,RouterProvider}from'react-router';
import Studio from './app/routes/settings.nocode-studio';import {UiLanguageContext} from './app/lib/ui-language-context';
const router=createBrowserRouter([{id:'root',path:'*',loader:async({request})=>{const r=await fetch('/data'+new URL(request.url).search);if(!r.ok)throw r;return {...await r.json(),platformOwner:true,canManageTeam:true,sessionPermissions:["*"]}},action:async({request})=>{const r=await fetch('/data'+new URL(request.url).search,{method:'POST',body:await request.formData()});const data=await r.json();return data},Component:Studio}]);
createRoot(document.querySelector('#root')).render(<UiLanguageContext.Provider value="en"><RouterProvider router={router}/></UiLanguageContext.Provider>);`,
      loader: "tsx",
      resolveDir: root,
    },
    jsx: "automatic",
    write: false,
    bundle: true,
    loader: {".css":"empty"},
    platform: "browser",
    logLevel: "silent",
    plugins: [
      {
        name: "router-server-boundary",
        setup(b) {
          b.onResolve({ filter: /\.server$/ }, (args) => ({
            path: args.path,
            namespace: "server-only",
          }));
          b.onLoad({ filter: /.*/, namespace: "server-only" }, () => ({
            contents: "module.exports={}",
            loader: "js",
          }));
        },
      },
    ],
  });
  const mf = new Miniflare(
    convertV4MiniflareOptions({
      name: "studio-test",
      compatibilityDate: "2025-09-01",
      modules: true,
      script: "export default {fetch(){return new Response()}}",
      d1Databases: ["DB"],
      kvNamespaces: ["CACHE"],
    }),
  );
  let server, browser;
  try {
    const db = await mf.getD1Database("DB"),
      cache = await mf.getKVNamespace("CACHE"),
      env = { DB: db, CACHE: cache, PAYMENT_POLICY_MODE: "owner_standalone" };
    for (const name of [
      "0102_zero_code_master_studio.sql",
      "2026-12-13-zero-code-page-inspector.sql",
    ]) {
      const sql = fs
        .readFileSync(path.join(root, "migrations", name), "utf8")
        .split(/;\r?\n(?=(?:\s*(?:--[^\n]+\n\s*)*(?:CREATE|INSERT)\b)|\s*$)/)
        .filter((s) => s.trim())
        .map((s) => db.prepare(s));
      for (let i = 0; i < sql.length; i += 12)
        await db.batch(sql.slice(i, i + 12));
    }
    await db.exec(
      "CREATE TABLE enterprise_staff_scopes(staff_id INTEGER);\nCREATE TABLE staff_branch_scopes(staff_id INTEGER);\nCREATE TABLE staff_direct_pop_scopes(staff_id INTEGER);\nCREATE TABLE staff(id INTEGER PRIMARY KEY,name TEXT,email TEXT,role TEXT,is_active INTEGER);\nCREATE TABLE hrm_staff_account_controls(staff_id INTEGER,login_enabled INTEGER,revoked_after_ms INTEGER);\nCREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT);\nINSERT INTO staff VALUES(7,'Studio admin','admin@example.invalid','admin',1);",
    );
    await cache.put(
      "auth:session:" + token,
      JSON.stringify({
        staffId: 7,
        createdAt: Date.now(),
        lastActivityAt: Date.now(),
      }),
    );
    const ctx = { cloudflare: { env } },
      url = "http://localhost/settings/nocode-studio";
    await assert.rejects(
      route.loader({ request: mkReq(url), context: ctx }),
      (r) => r.status === 401,
    );
    await assert.rejects(
      route.action({
        request: mkReq(
          url,
          {
            Cookie: "jupiter_session=" + token,
            Origin: "https://elsewhere.invalid",
          },
          "POST",
          new URLSearchParams(),
        ),
        context: ctx,
      }),
      (r) => r.status === 403,
    );
    const signed=()=>mkReq(url,{Cookie:"jupiter_session="+token});
    await assert.rejects(route.loader({request:signed(),context:ctx}),(e)=>e.status===403);
    await db.exec("INSERT INTO staff VALUES(8,'Owner fixture','owner@example.invalid','super_admin',1);");
    await cache.put("auth:session:"+token,JSON.stringify({staffId:8,createdAt:Date.now(),lastActivityAt:Date.now()}));
    server = http.createServer(async (req, res) => {
      try {
        const base = "http://" + req.headers.host;
        if (req.url.startsWith("/data")) {
          const input = Buffer.concat(await Array.fromAsync(req));
          const request = mkReq(
            base +
              "/settings/nocode-studio" +
              (req.url.includes("?")
                ? req.url.slice(req.url.indexOf("?"))
                : ""),
            req.headers,
            req.method,
            req.method === "POST" ? input : undefined,
          );
          const result = await route[
            req.method === "POST" ? "action" : "loader"
          ]({ context: ctx, request, params: {} });
          res.writeHead(result instanceof Response ? result.status : 200, {
            "Content-Type": "application/json",
          });
          res.end(
            result instanceof Response
              ? await result.text()
              : JSON.stringify(result),
          );
        } else if (req.url === "/app.js") {
          res.writeHead(200, { "Content-Type": "application/javascript" });
          res.end(js.outputFiles[0].contents);
        } else {
          res.writeHead(200, { "Content-Type": "text/html" });
          res.end(
            '<meta name="viewport" content="width=device-width,initial-scale=1"><style>body{font:16px Arial;margin:8px;--bg-surface:white;--surface-border:#ddd;--color-text-main:#222;--radius-card:12px}'+css+'</style><div id="root"></div><script src="/app.js"></script>',
          );
        }
      } catch (e) {
        res.writeHead(e.status || 500);
        res.end(JSON.stringify({ error: e.message || "test request failed" }));
        console.error(e);
      }
    });
    await new Promise((r) => server.listen(0, "127.0.0.1", r));
    const address = "http://127.0.0.1:" + server.address().port;
    browser = await chromium.launch({ headless: true });
    const page = await browser.newPage({
        viewport: { width: 360, height: 800 },
      }),
      errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.context().addCookies([
      { url: address, name: "jupiter_session", value: token },
      { url: address, name: "jupiter-ui-language", value: "en" },
    ]);
    await page.goto(address + "/settings/nocode-studio");
    await page.getByLabel("Select a page").waitFor();
    assert.equal(await page.getByLabel("Select a page").inputValue(), "/");
    for (const width of [360, 390, 412, 980, 1024, 1280, 1440, 1536]) {
      await page.setViewportSize({ width, height: 800 });
      assert.ok(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
        "overflow " + width,
      );
    }
    await page.setViewportSize({ width: 360, height: 800 });
    await page.getByLabel("Select a page").selectOption("/billing");
    const btn = page.getByRole("button", { name: "Amount · Visibility" });
    await btn.waitFor();
    await btn.click();
    await page.waitForFunction(
      () =>
        document
          .querySelector('button[aria-label="Amount · Visibility"]')
          ?.getAttribute("aria-pressed") === "false",
    );
    await page.reload();
    await btn.waitFor();
    assert.equal(await btn.getAttribute("aria-pressed"), "false");
    assert.ok(
      await page
        .getByRole("link", {
          name: "Payment gateways & settlement",
          exact: true,
        })
        .isVisible(),
    );
    const tabs=page.locator(".studio-shell");
    const menu=page.locator("nav.pg-master");
    assert.deepEqual(await menu.getByRole("link").allTextContents(),["Brand & Colors","Menus & Sidebar","Dashboard Cards","Form & Table Builder","3-Tier Permissions"]);
    assert.equal(await menu.locator("a").first().getAttribute("href"),"/settings/customizer");
    assert.equal(await menu.locator("a").last().getAttribute("href"),"/team-access");
    for (const [label, key] of [
      ["Menus & Sidebar", "menu"],
      ["Dashboard Cards", "card"],
      ["Form & Table Builder", "field"],
      ["Display colors", "theme"],
      ["Edit wording", "text"],
    ]) {
      await tabs.getByRole("link", { name: label, exact: true }).click();
      await page.waitForFunction(
        (k) => location.search.includes("tab=" + k),
        key,
      );
      assert.ok(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
        "tab overflow " + key,
      );
    }
    await tabs
      .getByRole("link", { name: "Form & Table Builder", exact: true })
      .click();
    const add = page.locator(".studio-add").first();
    await add.locator(":scope > summary").filter({hasText: "Add New Field"}).click();
    await add.getByLabel("Field name · English", { exact: true }).fill("Road number");
    await add.getByLabel("Field name · Bengali", { exact: true }).fill("সড়ক নম্বর");
    await add.getByRole("button", { name: "Review changes" }).click();
    await add.getByRole("button", { name: "Save Changes", exact: true }).click();
    await page
      .locator(".studio-item summary")
      .filter({ hasText: "Road number" })
      .waitFor();
    await tabs
      .getByRole("link", { name: "Edit by page", exact: true })
      .click();
    await page.getByLabel("Select a page").selectOption("/customers/new");
    await page
      .locator(".studio-item summary")
      .filter({ hasText: "Road number" })
      .waitFor();
    assert.deepEqual(errors, []);
    console.log(
      "PASS authenticated Studio loader/action, anonymous and cross-origin denial, default Inspector, same field across both views, all five tabs, native payment tool, column toggle survives reload, 360–1536 px overflow.",
    );
  } finally {
    if (browser) await browser.close();
    if (server) await new Promise((r) => server.close(r));
    await mf.dispose();
  }
}
run().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
