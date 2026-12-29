#!/usr/bin/env node
/* Real route, SQLite CAS, tenant PKI and mutually signed controller RPC.
 * Only session/navigation and the HTTP transport are local fixture boundaries. */
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const vm = require('node:vm'), crypto = require('node:crypto'), ts = require('typescript');
const {execFileSync} = require('node:child_process'), {DatabaseSync} = require('node:sqlite');
const ROOT = path.resolve(__dirname, '..'), ORIGIN = 'https://erp.renewal.invalid';
const tenant = 'renewal-fixture', day = 86400000, present = Math.floor(Date.now() / 1000) * 1000;
let now = present - 60 * day;
class FixtureDate extends Date {
  constructor(...args) { super(...(args.length ? args : [now])); }
  static now() { return now; }
}
const admin = {staffId: 1, role: 'admin', permissions: ['*'], name: 'Fixture admin', email: 'admin@renewal.invalid'};
let session = admin, menuVisible = true, afterIssue = null, beforeBatch = null;
let bodyMutation = null, envelopeMutation = null, replayReceipt = null, transportFailure = false, afterProof = null;
const requests = [], nonces = new Set(), modules = new Map();
const sha = value => crypto.createHash('sha256').update(value).digest('hex');
const b64 = value => Buffer.from(value).toString('base64url');
const iso = () => new Date(now).toISOString();
let fetchController = () => { throw Error('Unexpected fixture network'); };
function load(file) {
  let full = path.resolve(ROOT, file);
  if(fs.existsSync(path.join(full,"index.ts")))full=path.join(full,"index.ts");
 if(!/\.(?:ts|tsx|mjs|json)$/.test(full)) full += '.ts';
  if (modules.has(full)) return modules.get(full);
  if (full.endsWith('.json')) return JSON.parse(fs.readFileSync(full, 'utf8'));
  if (path.basename(full)==='auth.server.ts') return {
    getStaffSession: async () => session,
    currentStaffPermissions: async (_db, _id, role) => ['admin', 'super_admin'].includes(role) ? ['*'] : [],
    hasPermission: (actor, permission) => actor.permissions.includes('*') || actor.permissions.includes(permission),
    isSameOrigin: request => request.headers.get('Origin') === new URL(request.url).origin,
  };
  if (path.basename(full)==='ui-settings.server.ts') return {
    sidebarPublication: async () => ({revision: 1}),
    staffProjection: async () => ({navigation: {items: menuVisible ? [{key: 'vpn', routeKey: 'network-vpn-nodes', children: []}] : []}}),
  };
  if (path.basename(full)==='vpn-node-source.server.ts') return {vpnNodeSourceArtifacts: async () => { throw Error('Renewal must not issue host source or grants'); }};
  if (path.basename(full)==='vpn-node-ingress.server.ts') return {};
  const exports = {}; modules.set(full, exports);
  const code = ts.transpileModule(fs.readFileSync(full, 'utf8'), {compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true,
  }}).outputText;
  vm.runInNewContext(code, {
    exports, require: name => name.startsWith('.') ? load(path.resolve(path.dirname(full), name)) : require(name),
    crypto: crypto.webcrypto, Date: FixtureDate, TextEncoder, TextDecoder, Uint8Array, ArrayBuffer,
    URL, Response, Request, Headers, ReadableStream, WritableStream, AbortController, AbortSignal,
    Error, atob, btoa, setTimeout, clearTimeout, fetch: (...args) => fetchController(...args), console,
  }, {filename: full});
  return exports;
}
const registry = load('app/lib/vpn-nodes.server.ts'), pki = load('app/lib/vpn-node-pki.server.ts');
const bridge = load('app/lib/router-tunnel-bridge.server.ts'), issue = pki.issueVpnNodeIdentity;
pki.issueVpnNodeIdentity = async (...args) => {
  const result = await issue(...args);
  if (afterIssue) { const change = afterIssue; afterIssue = null; await change(); }
  return result;
};
const api = load('app/routes/api.network.vpn-nodes.ts');
const sql = new DatabaseSync(':memory:'), policySql = new DatabaseSync(':memory:');
function adapter(db) {
  return {
    prepare(query) {
      let values = [];
      const statement = {
        bind(...args) { values = args; return statement; },
        async first(column) { const row = db.prepare(query).get(...values) ?? null; return column ? row?.[column] ?? null : row; },
        async all() { return {success: true, results: db.prepare(query).all(...values)}; },
        execute() { return {success: true, results: [], meta: {changes: Number(db.prepare(query).run(...values).changes)}}; },
        async run() { return statement.execute(); },
      };
      return statement;
    },
    async batch(statements) {
      if (beforeBatch) { const change = beforeBatch; beforeBatch = null; await change(); }
      db.exec('BEGIN');
      try { const result = statements.map(statement => statement.execute()); db.exec('COMMIT'); return result; }
      catch (error) { db.exec('ROLLBACK'); throw error; }
    },
  };
}
sql.exec(`PRAGMA foreign_keys=ON;
  CREATE TABLE staff(id INTEGER PRIMARY KEY,role TEXT,is_active INTEGER,name TEXT,email TEXT);
  INSERT INTO staff VALUES(1,'admin',1,'Fixture admin','admin@renewal.invalid');
  CREATE TABLE enterprise_staff_scopes(staff_id INTEGER);
  CREATE TABLE staff_branch_scopes(staff_id INTEGER);
  CREATE TABLE tenant_installation_state(tenant_id TEXT);
  INSERT INTO tenant_installation_state VALUES('renewal-fixture');
  CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT);
  CREATE TABLE network_workspace_visibility(tenant_id TEXT,role TEXT,disabled_json TEXT,PRIMARY KEY(tenant_id,role));
  CREATE TABLE erp_audit_logs(actor_staff_id INTEGER,action TEXT,module TEXT,entity_type TEXT,entity_id TEXT,after_json TEXT);`);
for (const file of ['2026-12-03-vpn-node-registry.sql', '2026-12-03-vpn-node-authorities.sql']) {
  sql.exec(fs.readFileSync(path.join(ROOT, 'migrations', file), 'utf8'));
}
policySql.exec(`CREATE TABLE saas_tenants(tenant_id TEXT,state TEXT);INSERT INTO saas_tenants VALUES('renewal-fixture','active');
  CREATE TABLE saas_licenses(tenant_id TEXT,starts_at_ms INTEGER,expires_at_ms INTEGER);INSERT INTO saas_licenses VALUES('renewal-fixture',0,NULL);
  CREATE TABLE saas_enterprise_controls(tenant_id TEXT,control_key TEXT,policy TEXT,PRIMARY KEY(tenant_id,control_key));`);
const env = {DB: adapter(sql), CACHE: {}, NID_ENCRYPTION_KEY: '71'.repeat(32), ERP_INSTALL_ORIGIN: ORIGIN,
  PAYMENT_POLICY_MODE: 'central_managed', PAYMENT_POLICY_DB: adapter(policySql), PAYMENT_POLICY_TENANT_ID: tenant};
const context = {cloudflare: {env}};
const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'vpn-renewal-')); fs.chmodSync(temporary, 0o700);
const draft = {name: 'Renewal fixture', vpnEndpoint: 'vpn.renewal.invalid', publicAddress: '8.8.4.1',
  controlOrigin: 'https://control.renewal.invalid:8443', controlPort: 8443, hostId: 'renewal-fixture-host',
  namespace: 'jrt-renewal', subnetCidr: '10.81.1.0/24', gateway: '10.81.1.1',
  allowedPorts: [{protocol: 'wireguard', transport: 'udp', port: 51820}, {protocol: 'controller', transport: 'tcp', port: 8443}]};
let node, host, lastReceipt, expectations = 0;
const row = () => sql.prepare('SELECT * FROM vpn_nodes WHERE tenant_id=? AND id=?').get(tenant, node.id);
const hidden = (keys, role = 'admin') => sql.prepare('INSERT INTO network_workspace_visibility VALUES(?,?,?) ON CONFLICT(tenant_id,role) DO UPDATE SET disabled_json=excluded.disabled_json').run(tenant, role, JSON.stringify(keys));
const feature = value => sql.prepare('INSERT INTO settings VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run('enterprise.' + tenant + '.network_device_workspace', value);
async function call(extra = {}, headers = {}) {
  const request = new Request(ORIGIN + '/api/network/vpn-nodes', {method: 'POST',
    headers: {Origin: ORIGIN, 'Content-Type': 'application/json', ...headers},
    body: JSON.stringify({operation: 'renew_identity', id: node.id, revision: row().revision, ...extra})});
  const response = await api.action({request, context});
  assert.match(response.headers.get('Cache-Control'), /^private, no-store/);
  return {status: response.status, data: await response.json()};
}
async function denied(status, extra = {}, headers = {}) {
  const before = row(), audits = sql.prepare("SELECT COUNT(*) n FROM erp_audit_logs WHERE action='vpn.node.identity.renew'").get().n;
  const result = await call(extra, headers); assert.equal(result.status, status, JSON.stringify(result.data));
  assert.equal(row().enrollment_json, before.enrollment_json, 'A rejected renewal cannot replace the public identity');
  assert.equal(row().secrets_ciphertext, before.secrets_ciphertext, 'A rejected renewal cannot replace keys');
  assert.equal(sql.prepare("SELECT COUNT(*) n FROM erp_audit_logs WHERE action='vpn.node.identity.renew'").get().n, audits);
  expectations++;
}
function unchanged(before, after) {
  for (const field of ['tenant_id', 'id', 'config_json', 'host_id', 'public_address', 'lifecycle', 'configuration_revision',
    'configuration_sha256', 'health_json', 'secrets_ciphertext', 'created_at_ms']) assert.equal(after[field], before[field], field);
  const old = JSON.parse(before.enrollment_json), renewed = JSON.parse(after.enrollment_json);
  for (const field of Object.keys(old).filter(key => !['certificatePem', 'certificateSha256', 'certificateExpiresAt'].includes(key))) {
    assert.equal(renewed[field], old[field], 'Existing enrollment field: ' + field);
  }
}
async function main() {
  node = await registry.saveVpnNode(env, admin, draft);
  const grant = await registry.issueVpnNodeEnrollmentGrant(env, admin, node.id, node.revision); node = grant.node;
  execFileSync('openssl', ['req', '-new', '-newkey', 'rsa:3072', '-nodes', '-sha256', '-subj', '/CN=renewal fixture',
    '-addext', 'subjectAltName=DNS:control.renewal.invalid', '-keyout', 'controller.key', '-out', 'controller.csr'],
  {cwd: temporary, stdio: ['ignore', 'pipe', 'pipe']});
  const material = await pki.issueVpnNodeIdentity(env, node, fs.readFileSync(path.join(temporary, 'controller.csr'), 'utf8'));
  const requestKey = await pki.createVpnNodeRequestKey();
  const responseKeys = await crypto.webcrypto.subtle.generateKey({name: 'Ed25519'}, true, ['sign', 'verify']);
  const responseKeyId = 'response-fixture', responsePublicKey = b64(await crypto.webcrypto.subtle.exportKey('raw', responseKeys.publicKey));
  const enrollment = {...material, enrolledAt: iso(), requestKeyId: requestKey.requestKeyId, requestPublicKey: requestKey.requestPublicKey,
    responseKeyId, responsePublicKey, wireguardPublicKey: crypto.randomBytes(32).toString('base64')};
  const secrets = {requestPrivateKeyPkcs8: requestKey.requestPrivateKeyPkcs8, requestKeyId: requestKey.requestKeyId,
    responseKeyId, responsePublicKey, controlCaCertificatePem: material.caPem};
  node = await registry.completeVpnNodeEnrollment(env, node.id, grant.token, node.revision, enrollment, secrets);
  node = await registry.recordVpnNodeHealth(env, admin, node.id, node.revision, {checkedAt: iso(),
    configurationRevision: node.configurationRevision, configurationSha256: node.configurationSha256, hostId: node.hostId,
    version: 'router-tunnel-host-v1', signatureVerified: true, tlsVerified: true, hostReady: true,
    externalIngressVerified: false, ingressEvidenceSha256: null});
  node = await registry.activateVpnNode(env, admin, node.id, node.revision);
  host = {requestPublicKey: await crypto.webcrypto.subtle.importKey('raw', Buffer.from(requestKey.requestPublicKey, 'base64url'), 'Ed25519', false, ['verify']),
    responseKeys, responseKeyId, assignment: {tenantId: tenant, nodeId: node.id, configurationSha256: node.configurationSha256}};
  const assignmentSnapshot = JSON.stringify(host.assignment);
  sql.prepare('INSERT INTO settings VALUES(?,?)').run('fixture-existing-router-profile', JSON.stringify({nodeId: node.id,
    nodeConfigurationSha256: node.configurationSha256, address: '10.81.1.2', generation: 'preserved-fixture-generation'}));
  const claims = JSON.stringify({ports: sql.prepare('SELECT * FROM vpn_node_port_claims').all(), networks: sql.prepare('SELECT * FROM vpn_node_network_claims').all()});
  const settings = JSON.stringify(sql.prepare('SELECT * FROM settings').all());
  const grants = JSON.stringify(sql.prepare('SELECT * FROM vpn_node_enrollment_grants').all());
  const authority = JSON.stringify(sql.prepare('SELECT * FROM vpn_node_authorities').all());
  now = present;
  fetchController = async (url, options) => {
    if (transportFailure) throw Error('Synthetic HTTPS certificate verification failure');
    assert.equal(url, node.controlOrigin + '/v1/router-tunnels/node-health'); assert.equal(options.redirect, 'error');
    const wire = JSON.parse(options.body), {signature, ...unsigned} = wire;
    assert(await crypto.webcrypto.subtle.verify('Ed25519', host.requestPublicKey, Buffer.from(signature, 'base64url'), Buffer.from(bridge.canonicalTunnelJson(unsigned))));
    assert.equal(wire.hostId, node.hostId); assert.equal(wire.keyId, enrollment.requestKeyId);
    assert.equal(wire.body.tenantId, host.assignment.tenantId); assert.equal(wire.body.nodeId, host.assignment.nodeId);
    assert.equal(wire.body.configurationSha256, host.assignment.configurationSha256);
    assert.equal(Object.keys(wire.body).sort().join(','), 'challenge,configurationSha256,nodeId,schemaVersion,tenantId');
    assert(!nonces.has(wire.nonce)); nonces.add(wire.nonce); requests.push(wire);
    // A service outage must not prevent authenticated identity maintenance or
    // accidentally promote readiness when only identity renewal was requested.
    const body = {...wire.body, hostId: node.hostId, checkedAt: iso(), version: 'router-tunnel-host-v1', ready: false,
      protocols: [{protocol: 'wireguard', ready: false, code: 'native_setup_incomplete', listeners: [{transport: 'udp', port: 51820}],
        sessions: {active: null, observed: false, basis: 'recent-handshake-180s'}}]};
    if (bodyMutation) bodyMutation(body);
    const reply = {schemaVersion: 1, hostId: node.hostId, keyId: host.responseKeyId, timestamp: iso(), nonce: wire.nonce,
      operation: wire.operation, path: wire.path, requestHash: sha(bridge.canonicalTunnelJson(unsigned)), status: 200, body};
    if (envelopeMutation) envelopeMutation(reply);
    lastReceipt = {...reply, signature: b64(await crypto.webcrypto.subtle.sign('Ed25519', host.responseKeys.privateKey, Buffer.from(bridge.canonicalTunnelJson(reply))))};
    if (afterProof) { const change = afterProof; afterProof = null; await change(); }
    return Response.json(replayReceipt || lastReceipt);
  };
  const before = row(), oldNode = node;
  const success = await call(); assert.equal(success.status, 200, JSON.stringify(success.data)); expectations++;
  node = success.data.node; unchanged(before, row()); assert.equal(node.revision, oldNode.revision + 1);
  assert.equal(success.data.identityRenewal.hostSnapshotUpdated, false);
  assert.equal(success.data.identityRenewal.controllerVerifiedAt, iso());
  assert.equal(Date.parse(node.enrollment.certificateExpiresAt), present + 90 * day);
  assert(Date.parse(node.enrollment.certificateExpiresAt) > Date.parse(enrollment.certificateExpiresAt) + 50 * day);
  const certificate = new crypto.X509Certificate(node.enrollment.certificatePem), ca = new crypto.X509Certificate(node.enrollment.caPem);
  assert(certificate.verify(ca.publicKey)); assert.equal(certificate.checkHost('control.renewal.invalid'), 'control.renewal.invalid');
  assert.equal(certificate.fingerprint256.replaceAll(':', '').toLowerCase(), node.enrollment.certificateSha256);
  assert.equal(Date.parse(certificate.validTo), Date.parse(node.enrollment.certificateExpiresAt));
  assert(certificate.publicKey.export({type: 'spki', format: 'der'}).equals(
    crypto.createPublicKey(fs.readFileSync(path.join(temporary, 'controller.key'))).export({type: 'spki', format: 'der'})));
  assert.match(certificate.subjectAltName, new RegExp('urn:erp:vpn:' + tenant + ':' + node.id + ':' + node.configurationSha256));
  assert.equal(JSON.stringify(host.assignment), assignmentSnapshot);
  assert.equal(JSON.stringify({ports: sql.prepare('SELECT * FROM vpn_node_port_claims').all(), networks: sql.prepare('SELECT * FROM vpn_node_network_claims').all()}), claims);
  assert.equal(JSON.stringify(sql.prepare('SELECT * FROM settings').all()), settings); assert.equal(JSON.stringify(sql.prepare('SELECT * FROM vpn_node_enrollment_grants').all()), grants);
  assert.equal(JSON.stringify(sql.prepare('SELECT * FROM vpn_node_authorities').all()), authority);
  const audit = JSON.parse(sql.prepare("SELECT after_json FROM erp_audit_logs WHERE action='vpn.node.identity.renew'").get().after_json);
  assert.equal(audit.hostSnapshotUpdated, false); assert.equal(audit.previousCertificateSha256, enrollment.certificateSha256);
  assert(!JSON.stringify(success.data).includes(secrets.requestPrivateKeyPkcs8));
  const proofCount = requests.length;
  await denied(409, {revision: oldNode.revision}); assert.equal(requests.length, proofCount, 'Revision replay is rejected before network access');
  for (const field of ['health', 'csrPem', 'requestPublicKey', 'responsePublicKey', 'certificatePem', 'configurationSha256']) await denied(400, {[field]: 'browser supplied'});
  await denied(400, {tenantId: 'foreign'}); await denied(403, {}, {Origin: 'https://foreign.invalid'});
  session = null; await denied(401); session = {...admin, permissions: []}; await denied(403); session = admin;
  for (const key of ['vpn.workspace', 'vpn.section.enrollment', 'vpn.section.identity_renewal', 'vpn.action.renew_identity', 'vpn.action.edit', 'action.edit']) {
    hidden([key]); await denied(key === 'vpn.workspace' ? 404 : 403); hidden([]);
  }
  const foreign = crypto.randomUUID();
  sql.prepare('INSERT INTO vpn_nodes SELECT ?,?,config_json,host_id,public_address,lifecycle,revision,configuration_revision,configuration_sha256,enrollment_json,health_json,secrets_ciphertext,change_id,created_at_ms,updated_at_ms,updated_by FROM vpn_nodes WHERE id=?').run('foreign-tenant', foreign, node.id);
  await denied(404, {id: foreign});
  for (const mutate of [b => b.challenge = 'different-challenge', b => b.nodeId = foreign, b => b.tenantId = 'foreign-tenant',
    b => b.configurationSha256 = '0'.repeat(64), b => b.hostId = 'foreign-host', b => b.checkedAt = new Date(now - 70000).toISOString()]) {
    bodyMutation = mutate; await denied(409); bodyMutation = null;
  }
  for (const mutate of [r => r.requestHash = '0'.repeat(64), r => r.keyId = 'foreign-key', r => r.nonce = 'another-nonce',
    r => r.timestamp = new Date(now - 70000).toISOString()]) { envelopeMutation = mutate; await denied(409); envelopeMutation = null; }
  transportFailure = true; await denied(409); transportFailure = false;
  replayReceipt = lastReceipt; await denied(409); replayReceipt = null;
  // Revalidate policy after real signature verification and certificate issuance.
  afterProof = () => hidden(['vpn.action.renew_identity']); await denied(403); hidden([]);
  afterIssue = () => hidden(['vpn.section.identity_renewal']); await denied(403); hidden([]);
  afterIssue = () => { menuVisible = false; }; await denied(404); menuVisible = true;
  afterIssue = () => policySql.prepare('INSERT INTO saas_enterprise_controls VALUES(?,?,?)').run(tenant, 'vpn.action.renew_identity', 'locked');
  await denied(403); policySql.exec('DELETE FROM saas_enterprise_controls');
  // Local OFF and account/scope revocation at the final SQL write cannot race CAS.
  for (const mutation of ["UPDATE staff SET role='staff' WHERE id=1", 'UPDATE staff SET is_active=0 WHERE id=1',
    'INSERT INTO enterprise_staff_scopes VALUES(1)', 'INSERT INTO staff_branch_scopes VALUES(1)']) {
    beforeBatch = () => sql.exec(mutation); await denied(409);
    sql.exec("UPDATE staff SET role='admin',is_active=1 WHERE id=1;DELETE FROM enterprise_staff_scopes;DELETE FROM staff_branch_scopes");
  }
  for (const key of ['vpn.workspace', 'vpn.section.enrollment', 'vpn.section.identity_renewal', 'vpn.action.renew_identity', 'action.edit']) {
    beforeBatch = () => hidden([key]); await denied(409); hidden([]);
  }
  beforeBatch = () => feature('off'); await denied(409); feature('on');
  afterIssue = () => sql.prepare('UPDATE vpn_nodes SET revision=revision+1 WHERE id=?').run(node.id); await denied(409);
  for (const state of ['disabled', 'expired']) {
    const saved = row();
    if (state === 'disabled') sql.prepare("UPDATE vpn_nodes SET lifecycle='disabled' WHERE id=?").run(node.id);
    else sql.prepare('UPDATE vpn_nodes SET enrollment_json=? WHERE id=?').run(JSON.stringify({...JSON.parse(saved.enrollment_json), certificateExpiresAt: new Date(now - 1000).toISOString()}), node.id);
    const prior = requests.length; await denied(409); assert.equal(requests.length, prior);
    sql.prepare('UPDATE vpn_nodes SET lifecycle=?,enrollment_json=? WHERE id=?').run(saved.lifecycle, saved.enrollment_json, node.id);
  }
  // Concurrent successful proofs mint public candidates, but only one identical
  // revision can commit. The loser cannot replace keys, identity or assignments.
  const concurrentBefore = row(), races = await Promise.all([call(), call()]);
  assert.equal(races.filter(result => result.status === 200).length, 1, JSON.stringify(races.map(result => result.data)));
  assert.equal(races.filter(result => result.status === 409).length, 1); expectations += 2;
  unchanged(concurrentBefore, row()); assert.equal(row().revision, concurrentBefore.revision + 1);
  assert.equal(JSON.stringify(host.assignment), assignmentSnapshot);
  assert(requests.every(request => request.path === '/v1/router-tunnels/node-health'), 'Renewal never invokes host mutation RPC');
  console.log(`PASS VPN identity renewal: ${expectations} actual-handler boundaries; real CSR/tenant PKI and Ed25519 proof, 90-day leaf renewal, unchanged ciphertext/keys/configuration/assignment/health, policy and SQL role/scope/OFF races, nonce replay/foreign/expired/disabled refusal, single CAS winner and honest host snapshot state.`);
}
main().catch(error => {console.error(error); process.exitCode = 1;}).finally(() => {
  sql.close(); policySql.close(); fs.rmSync(temporary, {recursive: true, force: true});
});
