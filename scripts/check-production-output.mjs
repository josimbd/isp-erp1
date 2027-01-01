import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import { loadConfigFromFile, transformWithEsbuild } from "vite";
import { verifyStaticCache } from "./static-cache-policy.mjs";

const prod = (await loadConfigFromFile({ command: "build", mode: "production" })).config;
const dev = (await loadConfigFromFile({ command: "serve", mode: "development" })).config;
for (const build of [prod.build, prod.environments.ssr.build]) {
  assert.equal(build.sourcemap, false);
  assert.equal(build.minify, "esbuild");
}
assert.deepEqual(prod.esbuild.pure, ["console.log", "console.debug"]);
assert.equal(dev.esbuild, undefined);

const sample = `console.log(effect('log')); console.debug(effect('debug'));
console.warn(effect('warn')); console.error(effect('error'));`;
async function observe(options) {
  const { code, map } = await transformWithEsbuild(sample, "fixture.js", options);
  const effects = [], messages = [];
  runInNewContext(code, {
    effect: value => { effects.push(value); return value; },
    console: Object.fromEntries(["log", "debug", "warn", "error"].map(method => [method, value => messages.push([method, value])])),
  });
  return { effects, messages, map };
}
const result = await observe({ ...prod.esbuild, minify: true, sourcemap: false });
assert.deepEqual(result.effects, ["log", "debug", "warn", "error"]);
assert.deepEqual(result.messages, [["warn", "warn"], ["error", "error"]]);
assert.equal(result.map?.mappings ?? result.map, "");
assert.equal((await observe({ minify: false, sourcemap: false })).messages.length, 4);
const { transform } = prod.plugins.flat(9).find(plugin => plugin?.name === "inline-style-comments");
const styled = 'const css=`/* note ${1} */.a{color:red/* note */}`,sql="SELECT 1 /* scope */",plain="/* text */";';
assert.equal(transform(styled, "/work/app/routes/a.tsx").code, 'const css=`.a{color:red}`,sql="SELECT 1 /* scope */",plain="/* text */";');
assert.equal(transform(styled, "/work/node_modules/a.js"), null);

function files(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const path = join(dir, entry.name);
    return entry.isDirectory() ? files(path) : [path];
  });
}
// Our own notes and server code must not reach a public file. Third-party licence notices must stay.
const squash = text => text.replace(/\\[nrt]|\s+/g, " ").replace(/ +/g, " ").trim();
const blockComments = source => (source.match(/\/\*[\s\S]*?\*\//g) ?? []).map(squash);
const notes = new Set(["app", "src", "workers"].flatMap(files).filter(path => /\.(?:[cm]?[jt]sx?|css)$/.test(path))
  .flatMap(path => blockComments(readFileSync(path, "utf8"))));
assert.ok(notes.size > 100);
const serverOnly = /LICENSE_(?:SIGNING_SECRET|STORAGE_SECRET|VERIFY_PUBLIC_KEY)|JOS-ERP(?:-LICENSE)?\/v1|commercial_license|-----BEGIN (?:[A-Z]+ )*PRIVATE KEY-----|\bAKIA[0-9A-Z]{16}\b|\bAIza[\w-]{35}\b|\bsk-[\w-]{32,}\b/;

const outputs = [...files("build/client"), ...files("build/server")];
assert.ok(outputs.some(path => path.startsWith("build/client/assets/") && path.endsWith(".js")));
assert.ok(outputs.some(path => path.startsWith("build/server/assets/") && path.endsWith(".js")));
for (const path of outputs) {
  assert.ok(!/\.map(?:\.gz)?$/i.test(path), `Unexpected source map: ${path}`);
  if (/\.[cm]?tsx?$/i.test(path)) assert.fail(`Unexpected source file: ${path}`);
  if (!/\.(?:js|mjs|css|html|json)$/i.test(path)) continue;
  const source = readFileSync(path, "utf8");
  if (path.startsWith("build/client/")) {
    assert.deepEqual(blockComments(source).filter(note => notes.has(note)), [], `Source notes in a public file: ${path}`);
    assert.doesNotMatch(source, serverOnly, `Server-only code or a secret in a public file: ${path}`);
  }
  assert.ok(!/(?:\/\/[#@]\s*sourceMappingURL\s*=|\/\*[#@]\s*sourceMappingURL\s*=)/.test(source), `Unexpected source map directive: ${path}`);
}
const worker = JSON.parse(readFileSync("build/server/wrangler.json", "utf8"));
assert.notEqual(worker.upload_source_maps, true);
assert.equal(worker.no_bundle, true);
const cached = verifyStaticCache("public", "build/client");
console.log(`PASS immutable static cache policy: ${cached} fingerprinted assets; rule confined to the static asset namespace`);
console.log(`PASS production output: ${outputs.length} files, minification, source maps, selective logging, error/warn and argument effects preserved`);
console.log(`PASS public files carry no source file, ${notes.size} source notes checked, licence code and secrets stay in the Worker`);
