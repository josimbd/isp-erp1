import assert from "node:assert/strict";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { verifyStaticCache } from "./static-cache-policy.mjs";

const dir = mkdtempSync(join(tmpdir(), "erp-static-cache-test-"));
try {
  const pub = join(dir, "public"), client = join(dir, "build");
  mkdirSync(pub);
  mkdirSync(join(client, "assets"), { recursive: true });
  cpSync("public/_headers", join(pub, "_headers"));
  cpSync("public/_headers", join(client, "_headers"));
  writeFileSync(join(client, "assets", "entry.client-Ad_3ftSa.js"), "");
  writeFileSync(join(client, "assets", "manifest-Tr3-id9_.js"), "");
  writeFileSync(join(client, "assets", "style-DcY9aSR3.css"), "");
  writeFileSync(join(client, "jupiter-logo.svg"), "");
  writeFileSync(join(client, "index.html"), "");
  assert.equal(verifyStaticCache(pub, client), 3);
  writeFileSync(join(client, "assets", "settings.json"), "");
  assert.throws(() => verifyStaticCache(pub, client), /Unexpected unversioned/);
  rmSync(join(client, "assets", "settings.json"));
  mkdirSync(join(pub, "assets"));
  assert.throws(() => verifyStaticCache(pub, client), /Public files/);
  rmSync(join(pub, "assets"), { recursive: true });
  writeFileSync(join(client, "_headers"), "/*\n  Cache-Control: public, max-age=3600\n");
  assert.throws(() => verifyStaticCache(pub, client));
  console.log("PASS: immutable bundle policy, unversioned-file rejection, public namespace rejection, broad cache rejection");
} finally {
  rmSync(dir, { recursive: true, force: true });
}
