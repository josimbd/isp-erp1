#!/usr/bin/env node
// Execute the actual document helper/route against isolated SQLite and private
// R2 fixtures. Auth is stubbed at the session boundary; no live client is read.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { stripTypeScriptTypes } from 'node:module';
import { DatabaseSync } from 'node:sqlite';

let principal = null;
const root = process.cwd();
const context = vm.createContext({ Response, Request, Headers, URL, File, Blob, Uint8Array, console });
const modules = new Map();
const auth = {
  getStaffSession: async () => principal,
  hasPermission: (actor, permission) => actor.permissions.includes('*') || actor.permissions.includes(permission),
};
async function load(filename) {
  const absolute = path.resolve(root, filename);
  if (modules.has(absolute)) return modules.get(absolute);
  if (path.basename(absolute) === 'auth.server.ts') {
    const module = new vm.SyntheticModule(Object.keys(auth), function () {
      for (const [key, value] of Object.entries(auth)) this.setExport(key, value);
    }, { context, identifier: absolute });
    modules.set(absolute, module);
    return module;
  }
  const source = stripTypeScriptTypes(fs.readFileSync(absolute, 'utf8'), { mode: 'strip' });
  const module = new vm.SourceTextModule(source, { context, identifier: absolute });
  modules.set(absolute, module);
  await module.link((specifier, owner) => {
    const base = path.resolve(path.dirname(owner.identifier), specifier);
    const target = [base, base + '.ts'].find(candidate => fs.existsSync(candidate));
    if (!target) throw new Error('Unexpected module: ' + specifier);
    return load(target);
  });
  return module;
}
const helperModule = await load('app/lib/customer-documents.server.ts');
await helperModule.evaluate();
const { getLatestNidBackDocument, validateCustomerImageUploads, nidBackHistoryStatement } = helperModule.namespace;
const routeModule = await load('app/routes/api.customer-documents.$customerId.$kind.ts');
await routeModule.evaluate();
const { loader } = routeModule.namespace;

const sqlite = new DatabaseSync(':memory:');
sqlite.exec(`
  PRAGMA foreign_keys=ON;
  CREATE TABLE staff(id INTEGER PRIMARY KEY);
  CREATE TABLE customers(id INTEGER PRIMARY KEY,package_id INTEGER,mikrotik_router_id INTEGER,archived_at TEXT,customer_photo_key TEXT,nid_photo_key TEXT,registration_form_photo_key TEXT);
  CREATE TABLE packages(id INTEGER PRIMARY KEY,mikrotik_router_id INTEGER);
  CREATE TABLE erp_mikrotik_routers(id INTEGER PRIMARY KEY,branch_id INTEGER,pop_id INTEGER,is_active INTEGER);
  CREATE TABLE staff_branch_scopes(staff_id INTEGER,branch_id INTEGER,pop_id INTEGER);
  ${process.getBuiltinModule('fs').readFileSync('migrations/2026-12-02-direct-pop-scopes.sql','utf8')}
  CREATE TABLE customer_network_devices(customer_id INTEGER,router_id INTEGER,status TEXT);
  CREATE TABLE customer_nid_staff_access_logs(id INTEGER PRIMARY KEY,customer_id INTEGER,staff_id INTEGER,access_type TEXT);
  INSERT INTO staff VALUES(1),(100),(200);
  INSERT INTO erp_mikrotik_routers VALUES(1,10,1,1),(2,10,2,1),(3,20,3,1),(4,10,1,0);
  INSERT INTO packages VALUES(1,1),(2,2),(3,3),(4,4);
  INSERT INTO staff_branch_scopes VALUES(100,10,1),(200,20,3);
  INSERT INTO customers VALUES
    (1,1,1,NULL,'customers/1/photo','customers/1/front','customers/1/registration'),
    (2,2,2,NULL,NULL,'customers/2/front',NULL),
    (3,NULL,NULL,NULL,NULL,'customers/3/front',NULL),
    (4,1,1,'2026-01-01',NULL,'customers/4/front',NULL),
    (5,1,1,NULL,NULL,'customers/5/front',NULL),
    (6,4,4,NULL,NULL,'customers/6/front',NULL),
    (7,1,NULL,NULL,NULL,'customers/7/front',NULL);
  INSERT INTO customer_network_devices VALUES(5,2,'active');
`);
sqlite.exec(fs.readFileSync('migrations/0123_customer_document_history.sql', 'utf8'));
let reads = 0;
let writes = 0;
let auditFailure = '';
function statement(sql, values = []) {
  return {
    bind(...args) { return statement(sql, args); },
    async first() { reads++; return sqlite.prepare(sql).get(...values) ?? null; },
    async all() { reads++; return { results: sqlite.prepare(sql).all(...values) }; },
    async run() {
      if (sql.startsWith('INSERT INTO customer_nid_staff_access_logs') && auditFailure) {
        if (auditFailure === 'throw') throw new Error('Isolated audit unavailable');
        return { success: false };
      }
      const result = sqlite.prepare(sql).run(...values);
      writes++;
      return { success: true, meta: { changes: Number(result.changes), last_row_id: Number(result.lastInsertRowid) } };
    },
  };
}
const db = { prepare: statement };
const keys = [
  'customers/1/00000000-0000-4000-8000-000000000001-nid-back',
  'customers/pending/00000000-0000-4000-8000-000000000002-nid-back',
];
assert.equal(await getLatestNidBackDocument(db, 1), null);
for (const key of keys) await nidBackHistoryStatement(db, 1, key, 100).run();
// A later front history row must never become the current back.
sqlite.prepare("INSERT INTO customer_document_history(customer_id,document_kind,object_key,replaced_by_staff_id) VALUES(1,'nid','customers/1/previous-front',100)").run();
sqlite.prepare("INSERT INTO customer_document_history(customer_id,document_kind,object_key,replaced_by_staff_id) VALUES(2,'nid','customers/2/other-nid-back',100)").run();
assert.equal((await getLatestNidBackDocument(db, 1)).object_key, keys[1]);
assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM customer_document_history WHERE customer_id=1').get().n, 3, 'Prior front/back versions retained');
assert.equal(sqlite.prepare('SELECT nid_photo_key FROM customers WHERE id=1').get().nid_photo_key, 'customers/1/front', 'Back upload cannot overwrite the current front');
await assert.rejects(getLatestNidBackDocument(db, -1), /Invalid customer/);
for (const key of ['customers/2/00000000-0000-4000-8000-000000000001-nid-back', 'customers/1/front', '../customers/1/nid-back', 'https://example.invalid/nid-back']) {
  assert.throws(() => nidBackHistoryStatement(db, 1, key, 100), /Invalid private/);
}
assert.throws(() => nidBackHistoryStatement(db, 1, keys[0], 0), /Invalid customer or staff/);

const jpeg = new Uint8Array([255, 216, 255, 224, 70, 82, 79, 78, 84]);
const png = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 66, 65, 67, 75]);
const webp = new Uint8Array([82, 73, 70, 70, 4, 0, 0, 0, 87, 69, 66, 80]);
const file = (bytes, type, name = 'fixture') => new File([bytes], name, { type });
await validateCustomerImageUploads([null, '', undefined, new File([], ''), file(jpeg, 'image/jpeg'), file(png, 'image/png'), file(webp, 'image/webp')]);
await assert.rejects(validateCustomerImageUploads([file(png, 'image/jpeg')]), /contents do not match/);
await assert.rejects(validateCustomerImageUploads([file('not-an-image', 'image/webp')]), /contents do not match/);
await assert.rejects(validateCustomerImageUploads([file('<svg/>', 'image/svg+xml')]), /Only JPG/);
await assert.rejects(validateCustomerImageUploads([file('%PDF-1.0', 'application/pdf')]), /Only JPG/);
const maxImage = new Uint8Array(5 * 1024 * 1024);
maxImage.set(jpeg);
await validateCustomerImageUploads([file(maxImage, 'image/jpeg')]);
await assert.rejects(validateCustomerImageUploads([new File([maxImage, 'x'], 'too-large.jpg', { type: 'image/jpeg' })]), /5 MB or smaller/);
let putCount = 0;
async function validateThenUpload(files) { await validateCustomerImageUploads(files); putCount += files.length; }
await assert.rejects(validateThenUpload([file(jpeg, 'image/jpeg'), file('bad back', 'image/png')]), /contents do not match/);
assert.equal(putCount, 0, 'Complete selection must validate before a first upload');

let gets = 0;
const objects = new Map([
  ['customers/1/front', { body: jpeg, httpMetadata: { contentType: 'image/jpeg' } }],
  ['customers/1/photo', { body: jpeg, httpMetadata: { contentType: 'image/jpeg' } }],
  ['customers/1/registration', { body: jpeg, httpMetadata: { contentType: 'image/jpeg' } }],
  [keys[0], { body: jpeg, httpMetadata: { contentType: 'image/jpeg' } }],
  [keys[1], { body: png, httpMetadata: { contentType: 'image/png' } }],
]);
for (const id of [2, 3, 4, 5, 6, 7]) objects.set(`customers/${id}/front`, { body: jpeg, httpMetadata: { contentType: 'image/jpeg' } });
const bucket = { async get(key) { gets++; return objects.get(key) ?? null; } };
const actor = (staffId = 100, role = 'manager', permissions = ['customers.view', 'customers.nid.view']) => ({ staffId, role, permissions });
const args = (id = 1, kind = 'nid-back', method = 'GET', storage = bucket) => ({
  request: new Request(`https://erp.example.invalid/api/customer-documents/${id}/${kind}`, { method }),
  params: { customerId: String(id), kind },
  context: { cloudflare: { env: { DB: db, CUSTOMER_DOCUMENTS: storage } } },
});
async function denied(input, status) {
  const before = { gets, writes };
  await assert.rejects(loader(input), error => error instanceof Response && error.status === status);
  assert.equal(gets, before.gets, 'Denied request must not read private bytes');
  assert.equal(writes, before.writes, 'Denied request must not write access audit');
}
principal = null;
const readsBefore = reads;
await denied(args(), 401);
assert.equal(reads, readsBefore, 'Unauthenticated request must not query documents');
principal = actor(100, 'manager', ['customers.nid.view']);
await denied(args(), 403);
principal = actor(100, 'manager', ['customers.view']);
for (const kind of ['nid', 'nid-back', 'registration']) await denied(args(1, kind), 403);
assert.equal((await loader(args(1, 'photo'))).status, 200, 'Customer photo retains ordinary view permission');
principal = actor();
for (const id of [2, 3, 4, 5, 6]) {
  await denied(args(id, 'nid'), 404);
  await denied(args(id, 'nid-back'), 404);
  await denied(args(id, 'photo'), 404);
}
await denied(args(999), 404);
await denied(args(-1), 404);
await denied(args(1, 'unknown'), 404);
await denied(args(1, 'nid-back', 'POST'), 405);
await denied(args(1, 'nid-back', 'GET', null), 503);
assert.equal((await loader(args(7, 'nid'))).status, 200, 'Package router fallback remains scoped');
for (const mode of ['throw', 'false']) {
  auditFailure = mode;
  await denied(args(), 503);
}
auditFailure = '';
const front = await loader(args(1, 'nid'));
const back = await loader(args());
assert.deepEqual(new Uint8Array(await front.arrayBuffer()), jpeg);
assert.deepEqual(new Uint8Array(await back.arrayBuffer()), png, 'Back returns the latest back bytes, never the front');
assert.equal(back.headers.get('Content-Type'), 'image/png');
assert.equal(back.headers.get('Cache-Control'), 'private, no-store');
assert.equal(back.headers.get('X-Content-Type-Options'), 'nosniff');
assert.equal(back.headers.get('Referrer-Policy'), 'no-referrer');
assert.ok(back.headers.get('Content-Disposition').includes('nid-back-photo'));
assert.equal((await loader(args(1, 'nid-back', 'HEAD'))).body, null);
principal = actor(100, 'manager', ['*']);
await denied(args(2, 'nid'), 404, 'Wildcard permissions cannot bypass Branch/POP scope');
principal = actor(1, 'admin', ['*']);
for (const id of [2, 3, 4, 5, 6]) assert.equal((await loader(args(id, 'nid'))).status, 200, 'Administrator document access preserved');
// An assignment may be committed after the session was verified as head office.
sqlite.exec("INSERT INTO staff_branch_scopes VALUES(1,10,1)");
await denied(args(2,'nid'),404);
await denied(args(1,'photo'),404);
sqlite.exec("DELETE FROM staff_branch_scopes WHERE staff_id=1");
assert.equal((await loader(args(1,'photo'))).status,200);

principal = actor();
sqlite.exec('DELETE FROM staff_branch_scopes WHERE staff_id=100');
await denied(args(), 404, 'Revoked scopes take effect immediately');
principal = actor(1, 'super_admin', ['*']);
sqlite.exec('DROP TABLE customer_document_history');
await denied(args(), 503, 'Unavailable back history fails closed');
assert.equal((await loader(args(1, 'nid'))).status, 200, 'Legacy front remains usable without back history');
sqlite.close();
console.log('PASS: NID front/back use distinct private bytes; append-only back history, complete image validation, Branch/POP permissions and fail-closed access audit verified');
