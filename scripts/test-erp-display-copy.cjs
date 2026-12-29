const assert = require("node:assert/strict");
const fs = require("node:fs");
const { build, buildSync } = require("esbuild");
const vm = require("node:vm");
const compiled = buildSync({
  entryPoints: ["app/lib/display-format.ts"],
  bundle: true,
  platform: "node",
  format: "cjs",
  write: false,
}).outputFiles[0].text;
const mod = { exports: {} };
vm.runInNewContext(compiled, {
  module: mod,
  exports: mod.exports,
  Intl,
  Number,
  Date,
});
const { displayBdt, displayCalendarDate, displayMobile } = mod.exports;
assert.equal(displayBdt(1000), "৳ 1,000");
assert.equal(
  displayBdt(123456.5, { minimumFractionDigits: 2, maximumFractionDigits: 2 }),
  "৳ 123,456.50",
);
assert.equal(displayBdt(null), "—");
assert.equal(displayBdt("private trace"), "—");
assert.equal(displayBdt(0), "৳ 0");
assert.equal(displayCalendarDate("2026-12-27"), "27-12-2026");
assert.equal(
  displayCalendarDate("2024-02-29T23:58:12Z", true),
  "29-02-2024 23:58:12",
);
assert.equal(displayCalendarDate("2026-02-29"), "—");
assert.equal(displayCalendarDate("not-date"), "—");
assert.equal(displayMobile("017" + "0".repeat(8)), "01700-000000");
assert.equal(displayMobile("০১৭" + "০".repeat(8)), "01700-000000");
assert.equal(displayMobile("+88017" + "0".repeat(8)), "+880 1700-000000");
assert.equal(displayMobile("017****5678"), "017****5678");
assert.equal(displayMobile("private trace"), "—");
assert.equal(displayMobile(null), "—");
console.log(
  "PASS shared display-only format cases: BDT grouping/spacing, no fabricated unknown values, calendar preservation/leap dates, safe local/mobile and preserved masking",
);
(async () => {
  const { chromium } = require(process.env.PLAYWRIGHT_MODULE || "playwright");
  const js = (
    await build({
      stdin: {
        resolveDir: process.cwd(),
        loader: "tsx",
        contents: `import React from 'react';import {createRoot} from 'react-dom/client';import {createMemoryRouter,RouterProvider} from 'react-router';import {UiLanguageContext} from './app/lib/ui-language-context';import {StaffLedgerProvider,StaffLedgerCells} from './app/components/StaffLedgerCells';import {displayBdt} from './app/lib/display-format';import PaymentApprovalsPage from './app/routes/payments-approvals';const params=new URL(location.href).searchParams;const language=params.get('lang')==='bn'?'bn':'en';const row={id:1,client_code:'FIXTURE-1',username:'fixture-1',name:'Synthetic client',mobile_number:'017'+'0'.repeat(8),expire_date:'2026-12-27',last_payment:'2026-12-27T12:30:00Z',monthly_bill:1000,received:0,due:1000};const masked={...row,id:2,name:'Synthetic masked client',mobile_number:'017****5678'};const hidden={...row,id:3,name:'Synthetic hidden mobile',mobile_number:'019'+'0'.repeat(8)};const Page=()=> <UiLanguageContext.Provider value={language}>{params.has('approval')?<PaymentApprovalsPage/>:<div data-staff-list-root='clients' className='display-fixture'><p data-fixture-amount>{displayBdt(1000)}</p><StaffLedgerProvider list='clients'><div className='table-wrap'><table data-flat-ledger='true' className='staff-ledger-table'><thead><tr><StaffLedgerCells list='clients'/></tr></thead><tbody><tr data-fixture='visible'><StaffLedgerCells list='clients' row={row}/></tr><tr data-fixture='masked'><StaffLedgerCells list='clients' row={masked}/></tr></tbody></table></div></StaffLedgerProvider><StaffLedgerProvider list='clients' fields={{phone:false}}><div className='table-wrap'><table data-flat-ledger='true' className='staff-ledger-table'><tbody><tr data-fixture='hidden'><StaffLedgerCells list='clients' row={hidden} fields={{phone:false}}/></tr></tbody></table></div></StaffLedgerProvider></div>}</UiLanguageContext.Provider>;const router=createMemoryRouter([{path:'*',element:<Page/>}]);createRoot(document.getElementById('app')).render(<RouterProvider router={router}/>);`,
      },
      bundle: true,
      write: false,
      platform: "browser",
      jsx: "automatic",
      loader: { ".css": "empty" },
      define: { "process.env.NODE_ENV": '"production"' },
    })
  ).outputFiles[0].text;
  const css = [
    "theme-tokens",
    "jupiter-brand",
    "client-roster",
    "shared-staff-lists",
  ]
    .map((n) => fs.readFileSync("app/styles/" + n + ".css", "utf8"))
    .join("\n");
  const browser = await chromium.launch(
    process.env.CHROMIUM_EXECUTABLE_PATH
      ? {
          executablePath: process.env.CHROMIUM_EXECUTABLE_PATH,
          args: ["--no-sandbox"],
        }
      : { args: ["--no-sandbox"] },
  );
  for (const [width, mode, lang] of [
    [1440, "light", "en"],
    [1440, "dark", "bn"],
    [390, "light", "bn"],
    [390, "dark", "en"],
  ]) {
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    const requests = [];
    await page.route("**/*", (route) => {
      const url = new URL(route.request().url());
      requests.push(url.pathname);
      if (
        url.pathname === "/api/payments/approvals" ||
        url.pathname === "/api/payment-transfers/approvals"
      )
        return route.fulfill({
          status: 500,
          json: { success: false, error: "SYNTHETIC_PRIVATE_DATABASE_TRACE" },
        });
      if (
        url.pathname.startsWith("/fonts/appearance/") &&
        url.pathname.endsWith(".woff2")
      )
        return route.fulfill({
          contentType: "font/woff2",
          body: fs.readFileSync("public" + url.pathname),
        });
      return route.fulfill({
        contentType: "text/html; charset=utf-8",
        body: `<meta charset='utf-8'><meta name='viewport' content='width=device-width,initial-scale=1'><div class='j-shell appearance-shell' data-jupiter-brand='true' data-theme='${mode}'><main class='j-content'><div id='app'></div></main></div>`,
      });
    });
    await page.goto("https://fixture.invalid/?lang=" + lang);
    await page.evaluate(
      (l) => localStorage.setItem("jupiter-ui-language", l),
      lang,
    );
    await page.addStyleTag({
      content:
        css +
        "\nbody{margin:0}.j-shell{padding:10px;min-height:100vh;background:var(--jos-canvas);color:var(--jos-ink);font-family:var(--font-family-base)}.table-wrap{overflow-x:auto;max-width:100%}.display-fixture{display:grid;gap:10px;min-width:0}.staff-ledger-table td,.staff-ledger-table th{padding:5px;white-space:nowrap}",
    });
    await page.addScriptTag({ content: js });
    await page
      .locator("[data-fixture=visible] [data-ledger-key=phone]")
      .waitFor({ state: "attached" });
    if (width >= 1000)
      assert.ok(
        await page
          .locator("[data-fixture=visible] [data-ledger-key=phone]")
          .isVisible(),
      );
    assert.equal(
      await page
        .locator("[data-fixture=visible] [data-ledger-key=phone]")
        .textContent(),
      "01700-000000",
    );
    assert.equal(
      await page
        .locator("[data-fixture=visible] [data-ledger-key=paymentDate]")
        .textContent(),
      "27-12-2026",
    );
    assert.equal(
      await page
        .locator("[data-fixture=visible] [data-ledger-key=expire]")
        .textContent(),
      "27",
    );
    assert.equal(
      await page
        .locator("[data-fixture=masked] [data-ledger-key=phone]")
        .textContent(),
      "017****5678",
    );
    assert.equal(
      await page
        .locator("[data-fixture=hidden] [data-ledger-key=phone]")
        .count(),
      0,
    );
    assert.ok(
      !(await page
        .locator("[data-fixture=hidden]")
        .innerText()
        .then((s) => s.includes("019" + "0".repeat(8)))),
    );
    assert.equal(
      await page.locator("[data-fixture-amount]").textContent(),
      "৳ 1,000",
    );
    assert.ok(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth + 1,
      ),
    );
    assert.ok(!requests.some((r) => r.startsWith("/api/")));
    await page.goto("https://fixture.invalid/?lang=" + lang + "&approval=1");
    await page.evaluate(
      (l) => localStorage.setItem("jupiter-ui-language", l),
      lang,
    );
    await page.addStyleTag({ content: css });
    await page.addScriptTag({ content: js });
    await page.getByRole("alert").waitFor();
    const safeError = await page.getByRole("alert").textContent();
    assert.ok(!safeError.includes("SYNTHETIC_PRIVATE_DATABASE_TRACE"));
    assert.match(
      safeError,
      lang === "bn" ? /অনুমোদনের তালিকা লোড/ : /Unable to load approvals/,
    );
    assert.ok(requests.some((r) => r === "/api/payments/approvals"));
    await page.close();
    console.log(
      `PASS actual StaffLedgerCells ${width}/${mode}/${lang}: formatting, preserved compact expiry, authorized/masked/OFF phone, rendered value and horizontal scroll containment (compact ledger hidden by design on small screens), localized sanitized Payment Approvals failure`,
    );
  }
  await browser.close();
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
