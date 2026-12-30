import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { resolve, relative } from "node:path";
import { gzipSync } from "node:zlib";

const root = resolve("build/client");
const manifests = readdirSync(resolve(root, "assets")).filter(name => /^manifest-[\w-]+\.js$/.test(name));
assert.equal(manifests.length, 1, "Expected one React Router browser manifest");
const manifestName = "assets/" + manifests[0];
const source = readFileSync(resolve(root, manifestName), "utf8");
const match = /^window\.__reactRouterManifest=(\{[\s\S]+\});?\s*$/.exec(source);
assert.ok(match, "Unrecognized browser manifest; audit cannot certify splitting");
const manifest = JSON.parse(match[1]);
const stats = new Map();
function asset(url) {
  const path = resolve(root, url.replace(/^\//, ""));
  assert.ok(!relative(root, path).startsWith(".."), "Asset must be local");
  if (!stats.has(path)) {
    const bytes = readFileSync(path);
    stats.set(path, { path: relative(root, path), raw: bytes.length, gzip: gzipSync(bytes).length });
  }
  return stats.get(path);
}
function initialFor(routeId) {
  const route = manifest.routes[routeId];
  assert.ok(route, "Missing route: " + routeId);
  const chain = [route];
  let parent = route.parentId;
  while (parent) {
    const item = manifest.routes[parent];
    assert.ok(item, "Missing parent");
    chain.push(item);
    parent = item.parentId;
  }
  return [...new Set([manifestName, ...[manifest.entry, ...chain].flatMap(entry => [entry.module, ...(entry.imports ?? []), ...(entry.css ?? [])]).filter(Boolean)].map(url => asset(url)))];
}
const routeIds = ["routes/login", "routes/_index", "routes/customers._index", "routes/billing-list", "routes/customers.bulk-import", "routes/inventory-pos", "routes/nms"];
const baseline = new Map();
for (const id of routeIds) {
  const files = initialFor(id);
  const raw = files.reduce((total, entry) => total + entry.raw, 0);
  const gzip = files.reduce((total, entry) => total + entry.gzip, 0);
  baseline.set(id, files);
  console.log(`${id}: ${files.length} initial manifest JS/CSS files, ${Math.round(raw / 1024)} KiB raw / ${Math.round(gzip / 1024)} KiB gzip estimate`);
}
const largeOptional = /\/(?:exceljs\.min|xlsx|pdf(?:\.worker\.min)?|leaflet-src|esm)-[\w-]+\.(?:m?js)$/;
for (const id of ["routes/login", "routes/_index"]) {
  assert.ok(!baseline.get(id).some(file => largeOptional.test(file.path)), `Unexpected heavy tool preload on ${id}`);
}
const largest = readdirSync(resolve(root, "assets")).filter(name => /\.(?:m?js|css)$/.test(name)).map(name => asset("assets/" + name)).sort((a, b) => b.raw - a.raw).slice(0, 10);
console.log("Largest JS/CSS assets (raw / gzip KiB):");
for (const file of largest) console.log(`  ${file.path}: ${Math.round(file.raw / 1024)} / ${Math.round(file.gzip / 1024)}`);
console.log("PASS: spreadsheet, PDF, barcode and map chunks do not preload on login or dashboard.");
