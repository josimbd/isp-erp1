// Native route, permission and read-adapter contracts; no credentials or production writes.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import vm from 'node:vm';
const require = createRequire(import.meta.url);
const ts = require('typescript');
const read = path => readFileSync(path, 'utf8');
function loadTs(path, imports = {}, globals = {}) {
  const js = ts.transpileModule(read(path), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX } }).outputText;
  const exports = {};
  vm.runInNewContext(js, { exports, require: id => {
    if (Object.hasOwn(imports, id)) return imports[id];
    throw new Error(`Unexpected runtime dependency: ${id}`);
  }, Response, Request, URL, URLSearchParams, console, setTimeout, clearTimeout, ...globals });
  return exports;
}
const source = read('apps/mobile/src/app/index.tsx');
assert.match(source, /login\(\{identifier:\s*identifier\.trim\(\),password\}\)/);
assert.doesNotMatch(source, /setKind\(|setActorKind\(/);
assert.match(source, /canOpenStaffModule\(identity,item\)/);
assert.match(source, /router\.push\('\/attendance'\)/);
const openModule = source.split('const openModule=')[1].split('const openPasswordRecovery')[0];
assert.match(openModule, /pathname:'\/operations'/);
assert.doesNotMatch(openModule, /Linking|ERP_ORIGIN|window|openURL/);
assert.match(source, /'BTRC Reports':'বিটিআরসি রিপোর্ট'/);
assert.match(source, /'Open module →':'মডিউল খুলুন →'/);
assert.match(source, /onPress=\{openPasswordRecovery\}/);
const labels=JSON.parse(read('apps/mobile/src/lib/staff-module-labels.json'));
const modules = loadTs('apps/mobile/src/lib/staff-modules.ts',{'./staff-module-labels.json':{default:labels}});
const staff = (permissions, role = 'staff') => ({ kind: 'staff', role, permissions, staffId: 10, name: 'Fixture' });
const customer = { kind: 'client', role: 'client', permissions: ['*'], name: 'Fixture' };
const admin = staff(['*'], 'admin');
const find = modules.findStaffModule;
assert.equal(find('https://example.invalid'), undefined);
assert.equal(modules.canOpenStaffModule(customer, find('customers')), false);
assert.equal(modules.canOpenStaffModule(staff([]), find('customers')), false);
assert.equal(modules.canOpenStaffModule(staff(['customers.view']), find('customers')), true);
assert.equal(modules.canOpenStaffModule(staff(['customers.view']), find('support')), true);
assert.equal(modules.canOpenStaffModule(staff(['network.view']), find('network')), false);
assert.equal(modules.canOpenStaffModule(staff(['network.nms.view']), find('network')), true);
assert.equal(modules.canOpenStaffModule(staff(['hrm.view']), find('hrm')), false);
assert.equal(modules.canOpenStaffModule(staff(['hrm.attendance.self']), find('hrm')), true);
assert.equal(modules.canOpenStaffModule(staff(['audit.view']), find('reports')), false);
assert.equal(modules.canOpenStaffModule(staff(['billing.view']), find('reports')), true);
assert.equal(modules.canOpenStaffModule(staff(['*']), find('paymentSettings')), false, 'Organization-wide settings stay administrator-only');
for (const module of modules.STAFF_MODULES) assert.equal(modules.canOpenStaffModule(admin, module), true);
const query = { page: 2, query: ' A&B ', tab: 'payments', month: '', from: '', to: '' };
assert.match(modules.staffDataPath('customers', query), /^\/api\/customers\?/);
assert.equal(new URL(modules.staffDataPath('customers', query), 'https://example.invalid').searchParams.get('q'), 'A&B');
assert.match(modules.staffDataPath('billing', query), /^\/api\/payments\?/);
assert.equal(modules.staffDataPath('network', query), '/api/nms');
assert.equal(modules.staffDataPath('olt', query), '/api/nms');
assert.equal(new URL(modules.staffDataPath('reports', { ...query, tab: 'invalid' }), 'https://example.invalid').searchParams.get('report'), 'customers');
assert.equal(new URL(modules.staffDataPath('accounting', { ...query, tab: 'invalid' }), 'https://example.invalid').searchParams.get('view'), 'sessions');
for (const key of ['branches', 'btrc', 'paymentSettings']) assert.match(modules.staffDataPath(key, query), /^\/api\/mobile\/staff\?/);

let actor = null;
let called = [];
const bridge = loadTs('app/routes/api.mobile.staff.tsx', {
  '../lib/auth.server': { getStaffSession: async () => actor, hasPermission: (s, p) => s.permissions.includes('*') || s.permissions.includes(p) },
  './branches': { loader: async () => { called.push('branches'); return { branches: [{ id: 1, name: 'Branch', staff_secret: 'never-export' }], pops: [], staff: [{ email: 'private' }], scopes: [] }; } },
  './btrc-dis-report': { loader: async ({ request }) => { called.push('btrc'); assert.equal(new URL(request.url).searchParams.has('format'), false); return { month: '2026-10', months: [], rows: Array.from({ length: 28 }, (_, i) => ({ Sl: i + 1 })), headers: ['Sl'], sessionCount: 42, generatedAt: '2026-11-01' }; } },
  './settings-payments': { loader: async () => { called.push('payments'); return Response.json({ modes: [{ gateway: 'cash', settlement_mode: 'manual', api_key: 'never-export' }], merchants: [{ id: 1, provider: 'fixture', api_secret: 'never-export', encrypted_credentials: 'never-export' }], scopes: [], branches: [], pops: [], secret: 'never-export' }); } },
});
const invoke = query => bridge.loader({ request: new Request('https://erp.example/api/mobile/staff?' + query), context: { cloudflare: { env: {} } }, params: {} });
assert.equal((await invoke('module=branches')).status, 401);
actor = staff(['*']);
assert.equal((await invoke('module=branches')).status, 403);
assert.deepEqual(called, []);
actor = admin;
let response = await invoke('module=branches');
let body = await response.json();
assert.equal(body.branches[0].name, 'Branch');
assert.equal(body.staff, undefined);
assert.equal(body.branches[0].staff_secret, undefined);
response = await invoke('module=paymentSettings');
assert.doesNotMatch(await response.text(), /never-export|api_secret|encrypted_credentials|api_key/);
response = await invoke('module=btrc&page=2&month=2026-10&format=csv');
body = await response.json();
assert.equal(body.rows.length, 3);
assert.equal(body.rows[0].Sl, 26);
assert.equal(body.total, 28);
assert.equal(body.pages, 2);
assert.equal((await invoke('module=btrc&page=-1')).status, 400);
assert.equal((await invoke('module=invalid')).status, 400);
assert.equal(response.headers.get('Cache-Control'), 'no-store');
assert.match(read('app/routes.ts'), /route\("api\/mobile\/staff", "routes\/api.mobile.staff.tsx"\)/);
assert.doesNotMatch(read('apps/mobile/src/app/operations.tsx'), /WebView|Linking|openURL/);
assert.match(source, /if\(identity\?\.kind==='client'\)router\.replace\('\/client'\)/);
assert.match(read('apps/mobile/src/app/client.tsx'), /logout\(\)\.finally\(\(\)=>router\.replace\('\/'\)\)/);
const operations = loadTs('apps/mobile/src/app/operations.tsx', {
  'react/jsx-runtime': {}, 'expo-router': {}, react: {},
  'react-native': { StyleSheet: { create: value => value } },
  'react-native-safe-area-context': {}, '@/auth/auth-context': {},
  '@/lib/api': { apiRequest: () => { throw new Error('Unexpected live request'); } },
  '@/lib/mobile-presentation': {useMobilePresentation:()=>({name:'Fixture',visible:()=>true})},
  '@/lib/staff-modules': modules,
});
const createInput = { kind: 'create', customerId: 7, subject: ' Test issue ', description: ' Test details ', priority: 'high' };
const writes = [];
const submitSupport = operations.createSupportSubmitter(async (path, init) => {
  writes.push({ path, method: init.method, body: JSON.parse(init.body) });
  return Response.json({ success: true, message: 'saved' });
});
await assert.rejects(submitSupport(staff(['*']), createInput), error => error.status === 403);
await assert.rejects(submitSupport(customer, createInput), error => error.status === 403);
assert.equal(writes.length, 0, 'Non-admin attempts must not send a request');
await assert.rejects(submitSupport(admin, { ...createInput, customerId: 0 }), error => error.status === 400);
await assert.rejects(submitSupport(admin, { ...createInput, subject: ' ' }), error => error.status === 400);
await assert.rejects(submitSupport(admin, { ...createInput, priority: 'unknown' }), error => error.status === 400);
assert.equal(writes.length, 0);
await submitSupport(admin, createInput);
assert.deepEqual(writes[0], { path: '/api/tickets-new', method: 'POST', body: { customer_id: 7, subject: 'Test issue', description: 'Test details', priority: 'high' } });
await submitSupport(admin, { kind: 'status', ticketId: 12, status: 'resolved', assigned_to: 999 });
assert.deepEqual(writes[1], { path: '/api/tickets-update', method: 'POST', body: { ticket_id: 12, status: 'resolved' } });
await assert.rejects(submitSupport(admin, { kind: 'status', ticketId: 12, status: 'deleted' }), error => error.status === 400);
let complete;
let concurrentWrites = 0;
const locked = operations.createSupportSubmitter(() => { concurrentWrites++; return new Promise(resolve => { complete = resolve; }); });
const saving = locked(admin, createInput);
await assert.rejects(locked(admin, createInput), error => error.status === 409);
assert.equal(concurrentWrites, 1, 'Double tap must make one request');
complete(Response.json({ success: true }));
await saving;
const expired = operations.createSupportSubmitter(async () => Response.json({ success: false, message: 'Session expired' }, { status: 401 }));
await assert.rejects(expired(admin, createInput), error => error.status === 401 && error.uncertain === false);
const offline = operations.createSupportSubmitter(async () => { throw new Error('Connection lost'); });
await assert.rejects(offline(admin, createInput), error => error.uncertain === true);
const malformed = operations.createSupportSubmitter(async () => new Response('invalid response', { status: 200 }));
await assert.rejects(malformed(admin, createInput), error => error.uncertain === true);
const operationsSource = read('apps/mobile/src/app/operations.tsx');
assert.match(operationsSource, /const canManageSupport = module.key === 'support' && isStaffAdministrator\(identity\)/);
assert.match(operationsSource, /if \(saveInFlight.current \|\| busy \|\| uncertain \|\| expired \|\| !review\) return/);
assert.match(operationsSource, /canManageSupport \? ticket =>/);
// The native customer dashboard must not publish stale refresh responses or duplicate tickets.
const clientSource = read('apps/mobile/src/app/client.tsx');
assert.match(clientSource, /const requestSequence=useRef\(0\)/);
assert.match(clientSource, /const requestId=\+\+requestSequence\.current/);
for (const setter of ['setData', 'setError', 'setLoading']) {
  assert.match(clientSource, new RegExp('if\\(requestId===requestSequence\\.current\\)' + setter + '\\('));
}
assert.match(clientSource, /clearTimeout\(timer\);requestSequence\.current\+\+/);
assert.match(clientSource, /const submittingTicket=useRef\(false\)/);
assert.match(clientSource, /if\(submittingTicket\.current\)return/);
assert.match(clientSource, /submittingTicket\.current=true;setSending\(true\)/);
assert.match(clientSource, /finally\{submittingTicket\.current=false;setSending\(false\);\}/);
console.log('Native customer refresh ordering, unmount cancellation and ticket double-tap lock passed');
console.log('Native Support create/status validation, review gate, role policy, double-tap lock and expired/uncertain handling passed');
console.log('Native modules, role navigation, read adapter authorization and credential allowlists passed');

const presentation=loadTs('app/lib/mobile-presentation.server.ts',{
  './installation-identity.server':{installationTenant:async env=>env.installation},
  './ui-settings.server':{published:async()=>({revision:0})},
  '../../apps/mobile/src/lib/staff-module-labels.json':{default:labels},
  './expired-portal':loadTs('app/lib/expired-portal.ts',{'./expiry-design':loadTs('app/lib/expiry-design.ts')}),
});
const baseline={...presentation.mobileDefaults};
assert.throws(()=>presentation.normalizeMobile({...baseline,logo:'javascript:alert(1)'}));
assert.throws(()=>presentation.normalizeMobile({...baseline,hidden:['unknown']}));
assert.throws(()=>presentation.normalizeMobile({...baseline,minimum:'2.0.0',release:'1.99.99',android:'https://example.test/a',ios:'https://example.test/i'}));
assert.equal(presentation.normalizeMobile({...baseline,minimum:'1.10.0',release:'2.0.0',android:'https://example.test/a',ios:'https://example.test/i'}).release,'2.0.0');
assert.equal(presentation.normalizeMobile({...baseline,minimum:'1.10.0',release:'2.0.0',android:'https://example.test/a'}).ios,'','Android-only releases need no invented iOS URL');
assert.throws(()=>presentation.normalizeMobile({...baseline,minimum:'1.10.0',release:'2.0.0'}),'Version enforcement requires at least one platform update link');
const records=new Map([['mobile.presentation.a', JSON.stringify({...baseline,name:'One',hidden:['staff.hrm','client.history']})]]);
const db={prepare(sql){return {bind(key){return {first:async()=>records.has(key)?{value:records.get(key)}:null}},first:async()=>({value:'Two'})}}};
assert.deepEqual(Array.from((await presentation.readMobileProfile({installation:'a',DB:db})).profile.hidden),['staff.hrm','client.history']);
assert.equal((await presentation.readMobileProfile({installation:'b',DB:db})).profile.name,'Two');
assert.match(operationsSource,/!brand.visible\("staff."\+module.key\)/);
assert.match(clientSource,/filter\(\(\[key\]\)=>brand.visible\('client.'\+key\)\)/);
console.log('Mobile profile scope, release constraints, safe URLs and menu guards passed');
{
 const records=new Map(), requests=[];
 const secure={getItemAsync:async key=>records.get(key),setItemAsync:async(k,v)=>records.set(k,v),deleteItemAsync:async k=>records.delete(k)};
 const mobile=origin=>loadTs('apps/mobile/src/lib/api.ts',{'expo-secure-store':secure,'react-native':{Platform:{OS:'android'}}},
   {Headers,FormData,process:{env:{EXPO_PUBLIC_ERP_ORIGIN:origin}},fetch:async(url,init)=>{requests.push({url,init});return new Response();}});
 const a=mobile('https://first.example.invalid'),b=mobile('https://second.example.invalid');
 await a.saveMobileSession('staff','a'.repeat(64));await a.apiRequest('/api/mobile/session');
 assert.equal(requests[0].init.headers.get('Authorization'),'Bearer '+'a'.repeat(64));
 await b.apiRequest('/api/mobile/session');
 assert.equal(requests[1].init.headers.get('Authorization'),null);
 assert.equal(requests[1].init.redirect,'error');assert.equal(requests[1].init.credentials,'omit');
 await assert.rejects(mobile('http://insecure.example.invalid').apiRequest('/api/mobile/session'));
 assert.equal(requests.length,2);
 console.log('Native session confinement, origin change and HTTPS policy passed');
}
