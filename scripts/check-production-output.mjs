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

function files(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const path = join(dir, entry.name);
    return entry.isDirectory() ? files(path) : [path];
  });
}
const outputs = [...files("build/client"), ...files("build/server")];
assert.ok(outputs.some(path => path.startsWith("build/client/assets/") && path.endsWith(".js")));
assert.ok(outputs.some(path => path.startsWith("build/server/assets/") && path.endsWith(".js")));
for (const path of outputs) {
  assert.ok(!/\.map(?:\.gz)?$/i.test(path), `Unexpected source map: ${path}`);
  if (!/\.(?:js|mjs|css)$/i.test(path)) continue;
  const source = readFileSync(path, "utf8");
  assert.ok(!/(?:\/\/[#@]\s*sourceMappingURL\s*=|\/\*[#@]\s*sourceMappingURL\s*=)/.test(source), `Unexpected source map directive: ${path}`);
}
const worker = JSON.parse(readFileSync("build/server/wrangler.json", "utf8"));
assert.notEqual(worker.upload_source_maps, true);
assert.equal(worker.no_bundle, true);
const cached = verifyStaticCache("public", "build/client");
console.log(`PASS immutable static cache policy: ${cached} fingerprinted assets; rule confined to the static asset namespace`);
console.log(`PASS production output: ${outputs.length} files, minification, source maps, selective logging, error/warn and argument effects preserved`);
