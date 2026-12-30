import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

const rule = "/assets/*\n  ! Cache-Control\n  Cache-Control: public, max-age=31536000, immutable";
const fingerprint = /^.+-[A-Za-z0-9_-]{8,}\.(?:m?js|css|wasm|woff2?|ttf|otf|svg|png|jpe?g|webp|gif|avif|ico|bin)$/i;

export function verifyStaticCache(publicDir, clientDir) {
  const parse = path => readFileSync(path, "utf8").split(/\r?\n/).filter(line => line.trim() && !line.trimStart().startsWith("#")).join("\n");
  assert.equal(parse(join(publicDir, "_headers")), rule);
  assert.equal(parse(join(clientDir, "_headers")), rule);
  assert.ok(!existsSync(join(publicDir, "assets")), "Public files must never occupy the immutable bundle namespace");
  const assets = readdirSync(join(clientDir, "assets"), { withFileTypes: true });
  assert.ok(assets.length, "No generated client assets found");
  for (const asset of assets) {
    assert.ok(asset.isFile() && fingerprint.test(asset.name), `Unexpected unversioned file in immutable bundle namespace: ${asset.name}`);
  }
  return assets.length;
}
