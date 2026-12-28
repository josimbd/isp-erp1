const assert = require("node:assert/strict");
const { build } = require("esbuild");
const { chromium } = require("playwright");

async function run() {
  const bundle = await build({
    stdin: { resolveDir: process.cwd(), loader: "tsx", contents: `
      import { createRoot } from "react-dom/client";
      import { createMemoryRouter, RouterProvider } from "react-router";
      import BillingRunPage from "./app/routes/billing-run";

      const settings = { enabled: 1, fixed_billing_day: 31, invoice_due_day: 10, notify_sms: 0, notify_email: 0, revision: "fixture-schedule-1" };
      window.loads = 0;
      window.submissions = [];
      async function receive({ request }) {
        const body = await request.json();
        window.submissions.push(body);
        if (body.enabled !== undefined) {
          if(body.expected_revision!==settings.revision)return {success:false,error:"Stale settings"};
          settings.notify_email = Number(body.notify_email);
          settings.revision = "fixture-schedule-2";
        }
        return { success: true, message: "Invoices generated", created: 1 };
      }
      const router = createMemoryRouter([
        { path: "/billing/run", Component: BillingRunPage, loader() {
          if (++window.loads > 3) throw Error("Unexpected billing preview reload");
          return { settings: { ...settings }, period: "2028-02", mode: "monthly_fixed_date",
            fixedIssueDate: "2028-02-29", defaultDueDate: "2028-02-29", canCreate: true,
            canManageSchedule: true, prorate: false, preview: { eligible: 1 } };
        } },
        { path: "/api/billing-runs", action: receive },
        { path: "/api/monthly-billing-settings", action: receive }
      ], { initialEntries: ["/billing/run"] });
      createRoot(document.getElementById("root")).render(<RouterProvider router={router}/>);
    ` },
    bundle: true, write: false, jsx: "automatic", define: { "process.env.NODE_ENV": '"production"' },
    plugins: [{ name: "omit-server-fixtures", setup(build) {
      build.onResolve({ filter: /\.server$/ }, args => ({ path: args.path, namespace: "server-fixture" }));
      build.onLoad({ filter: /.*/, namespace: "server-fixture" }, () => ({ contents: "module.exports={}" }));
    } }],
  });
  const browser = await chromium.launch({executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE||undefined,args:["--no-sandbox","--disable-dev-shm-usage"]});
  try {
    const page = await browser.newPage();
    page.on("dialog", dialog => dialog.accept());
    await page.route("**/*", route => route.fulfill({ contentType: "text/html", body: '<div id="root"></div>' }));
    await page.goto("http://fixture.test");
    await page.evaluate(() => localStorage.setItem("jupiter-ui-language", "en"));
    await page.addScriptTag({ content: bundle.outputFiles[0].text });
    const generate = page.getByRole("button", { name: "Generate Monthly Invoices" });
    const due = page.getByLabel("Invoice due date");
    await due.waitFor();
    assert.equal(await due.getAttribute("min"), "2028-02-29");
    await due.fill("2028-02-28");
    assert.ok(await generate.isDisabled());
    await due.fill("2028-02-29");
    await page.getByLabel("Queue SMS").check();
    await page.getByLabel("Automatic email").check();
    assert.equal(await page.getByLabel("Automatic SMS").isChecked(), false);
    assert.equal(await page.getByLabel("Queue email").isChecked(), false);
    await generate.click();
    await page.getByRole("status").filter({ hasText: "Invoices generated" }).waitFor();
    assert.equal(await page.evaluate(() => window.loads), 2);
    assert.equal(await page.getByLabel("Automatic email").isChecked(), true);
    await page.getByRole("button", { name: "Save Schedule" }).click();
    await page.getByRole("status").filter({ hasText: "Automatic billing schedule saved" }).waitFor();
    assert.equal(await page.evaluate(() => window.loads), 3);
    assert.deepEqual(await page.evaluate(() => window.submissions.map(v => [v.notify_sms, v.notify_email])), [[true,false],[false,true]]);
    assert.equal(await page.evaluate(()=>window.submissions[1].expected_revision),"fixture-schedule-1");
    console.log("PASS billing issue date, separate manual and scheduled notifications, one preview refresh per save, schedule revision preserved.");
  } finally { await browser.close(); }
}
run().catch(error => { console.error(error); process.exitCode = 1; });
