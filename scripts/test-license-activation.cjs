// Exercise the actual minified lock document and its CSP. Every navigation and
// fetch, including the provider redirect, terminates in this browser fixture.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const {randomBytes} = require("node:crypto");
const {buildSync} = require("esbuild");
const {chromium} = require("playwright");

const {website} = JSON.parse(fs.readFileSync("app/config/license-authority.json","utf8"));
const official = new URL("/", website).href;
const origin = "https://customer.example.invalid";
const protectedUrl = origin + "/customers?next=https://elsewhere.example.invalid/";
const endpoint = origin + "/api/license/activate";
const message = "Unlicensed Copy — Please activate your license from Jupiter Online Services";
const source = buildSync({
  entryPoints:["app/lib/commercial-license-screen.server.ts"], platform:"node", format:"cjs",
  write:false, bundle:true, minify:true,
}).outputFiles[0].text;
const compiled = {exports:{}};
vm.runInNewContext(source, {module:compiled, exports:compiled.exports, crypto, URL,
  Headers, Request, Response, TextEncoder, TextDecoder, btoa, atob});
const {lockedPage} = compiled.exports;

async function exercise(browser, idle) {
  const context = await browser.newContext({viewport:{width:360,height:740},serviceWorkers:"block"});
  try {
    const errors = [], requests = [], attempts = [];
    const page = await context.newPage();
    page.setDefaultTimeout(6000);
    page.on("pageerror", e => errors.push(e.message));
    page.on("console", line => {
      if (/Content Security Policy|CSP violation/i.test(line.text())) errors.push(line.text());
    });
    await page.clock.install({time:new Date("2030-01-01T00:00:00Z")});
    await page.clock.pauseAt(new Date("2030-01-01T00:01:00Z"));
    let status = 403;
    await context.route("**/*", async route => {
      const request = route.request();
      const url = request.url();
      requests.push({url, method:request.method(), headers:request.headers()});
      if (url === protectedUrl && request.method() === "GET") {
        const response = await lockedPage();
        const headers = Object.fromEntries(response.headers);
        return route.fulfill({headers,status:response.status,body:await response.text()});
      }
      if (url === endpoint && request.method() === "POST") {
        attempts.push(request.postDataJSON());
        return route.fulfill({status,json:{success:status === 200}});
      }
      if ([origin+"/", official].includes(url) && request.method() === "GET") {
        return route.fulfill({status:200,contentType:"text/html",body:"<p>Fixture destination</p>"});
      }
      errors.push("Unexpected request outside the fixture");
      return route.abort();
    });
    const response = await page.goto(protectedUrl);
    assert.equal(response.status(),403);
    assert.equal(response.headers()["x-erp-license"],"locked");
    assert.match(response.headers()["cache-control"], /no-store/);
    const csp=response.headers()["content-security-policy"];
    assert.match(csp,/script-src 'nonce-/);
    assert.match(csp,/frame-ancestors 'none'/);
    assert.match(csp,/form-action 'none'/);
    assert.doesNotMatch(csp,/unsafe-inline|unsafe-eval/);
    assert.equal(response.headers()["referrer-policy"], "no-referrer");
    assert.ok((await page.locator("body").innerText()).replace(/\s+/g," ").includes(message));
    const input = page.getByLabel("Enter License Key",{exact:true});
    const button = page.getByRole("button",{name:"Activate",exact:true});
    assert.equal(await input.isVisible(),true);
    assert.equal(await button.isVisible(),true);
    assert.equal(await input.getAttribute("type"),"password");
    assert.equal(await input.getAttribute("autocomplete"),"off");
    if (idle) {
      await page.clock.runFor(11999);
      assert.equal(page.url(),protectedUrl,"must allow time for key entry");
      await Promise.all([page.waitForURL(official),page.clock.runFor(1)]);
      assert.equal(attempts.length,0);
      assert.equal(requests.at(-1).headers.referer,undefined);
      assert.deepEqual(requests.map(r=>r.url),[protectedUrl,official]);
      console.log("PASS lock message, CSP and exact 12-second provider redirect without referrer");
    } else {
      for (const width of [320,360,390,412,1280]) {
        await page.setViewportSize({width,height:740});
        assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),
          "activation page overflow at "+width);
      }
      await page.setViewportSize({width:360,height:740});
      const licenseKey = "JOS-"+randomBytes(32).toString("base64url");
      await page.keyboard.press("Tab");
      assert.ok(await input.evaluate(el=>el===document.activeElement));
      await input.fill(licenseKey);
      await page.clock.runFor(24000);
      assert.equal(page.url(),protectedUrl,"key entry cancels redirection");
      const stored = () => page.evaluate(()=>[localStorage.length,sessionStorage.length,document.cookie]);
      assert.deepEqual(await stored(),[0,0,""]);
      for (const failure of [403,503]) {
        status=failure;
        await input.fill(licenseKey);
        const received = page.waitForResponse(endpoint);
        await button.click();
        assert.equal((await received).status(),failure);
        const warning = page.getByRole("alert");
        await warning.waitFor();
        assert.match(await warning.innerText(),failure===403 ? /invalid, expired or suspended/i : /unavailable/i);
        assert.ok(await input.evaluate(el=>el===document.activeElement));
        assert.equal(page.url(),protectedUrl);
        assert.deepEqual(await stored(),[0,0,""]);
        assert.equal(await button.isEnabled(),true);
      }
      status = 200;
      await input.fill(licenseKey);
      await Promise.all([page.waitForURL(origin+"/"), input.press("Enter")]);
      assert.deepEqual(await stored(),[0,0,""]);
      assert.deepEqual(attempts,Array.from({length:3},()=>({licenseKey})));
      assert.deepEqual(requests.map(r=>r.url),[protectedUrl,endpoint,endpoint,endpoint,origin+"/"]);
      assert.ok(!JSON.stringify(requests).includes(licenseKey),"key leaked outside request body");
      for (const r of requests.filter(r=>r.url===endpoint)) {
        assert.equal(r.method,"POST");
        assert.equal(r.headers.origin,origin);
        assert.equal(r.headers.referer,undefined);
        assert.match(r.headers["content-type"],/^application\/json/);
      }
      console.log("PASS responsive lock form, cancelled redirect, rejected key and unavailable issuer, secure retry and unlock");
    }
    assert.deepEqual(errors,[]);
  } finally { await context.close(); }
}

(async()=>{
  const browser=await chromium.launch({headless:true,
    executablePath:process.env.BROWSER_BIN||process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH||undefined,
    args:["--disable-background-networking","--disable-dev-shm-usage"]});
  try {
    await exercise(browser,true);
    await exercise(browser,false);
  } finally { await browser.close(); }
})().catch(error=>{console.error(error);process.exitCode=1;});
