#!/usr/bin/env node
// In-memory fixtures and source overlays. Run with --experimental-vm-modules from ERP root.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import {
  analyze,
  freeHosts,
  imports,
  linkOnly,
  missing,
  resolveLocal,
  runtimeIssues,
} from './qa-fixture-preflight.mjs';

const ts = createRequire(path.resolve('package.json'))('typescript');
const suffixes = ['', '.ts', '.tsx', '.mjs', '/index.ts', '/index.tsx'];
const mem = (files) => ({
  read: (p) => {
    assert.ok(Object.hasOwn(files, p), p);
    return files[p];
  },
  exists: (p) => Object.hasOwn(files, p),
});
const link = (files, mode = 'emit', mocks) => linkOnly(ts, mem(files), ['app/a.ts'], suffixes, mode, mocks);
const isCode = (code) => (e) => e.finding?.code === code;
const entry = (file) => 'scripts/test-' + file;

test('relative resolution honors exact files, indexes, suffix order and explicit TypeScript', () => {
  for (const [spec, target] of [
    ['./m.ts', 'app/m.ts'],
    ['./m', 'app/m.tsx'],
    ['./m', 'app/m.mjs'],
    ['./m', 'app/m/index.ts'],
    ['./m', 'app/m/index.tsx'],
    ['./m', 'app/m.ts'],
  ]) {
    assert.equal(
      resolveLocal('app/a.ts', spec, (f) => f === target, suffixes),
      target,
    );
  }
  assert.equal(
    resolveLocal('app/a.ts', './m', () => true, suffixes),
    'app/m',
  );
  assert.equal(
    resolveLocal('app/a.ts', './m', (p) => p !== 'app/m', suffixes),
    'app/m.ts',
  );
});
test('no external, parent escape, declarations or implicit .ts.ts rewrite', () => {
  for (const [s, c] of [
    ['node:fs', 'NONLOCAL_IMPORT'],
    ['../../outside', 'IMPORT_ESCAPE'],
    ['./x.d.ts', 'UNRESOLVED_IMPORT'],
    ['./x.ts', 'UNRESOLVED_IMPORT'],
  ])
    assert.throws(() => resolveLocal('app/a.ts', s, (p) => p === 'app/x.d.ts', suffixes), isCode(c));
});
test('type-only and comments are ignored, aliases check the exported name', () => {
  const sf = ts.createSourceFile(
    'x.ts',
    "/* import {fake} from './bad' */ import type {A} from './a'; import d,{b as renamed,type X} from './b'; import './x.css';",
    99,
    true,
  );
  assert.deepEqual(imports(ts, sf), [
    { spec: './b', names: ['default', 'b'] },
    { spec: './x.css', names: [] },
  ]);
});
test('cyclic re-export links once and throwing top-level code is never evaluated', async () => {
  assert.equal(
    await link({
      'app/a.ts': "import {item as alias} from './b'; export const a=alias; throw Error('must not execute');",
      'app/b/index.ts': "export {x as item} from '../c.ts';",
      'app/c.ts': "import {a} from './a'; export const x=()=>a;",
    }),
    3,
  );
});
test('runtime missing export is distinct from a TypeScript interface', async () => {
  await assert.rejects(
    link({
      'app/a.ts': "import {foo} from './b'; export const x=foo;",
      'app/b.ts': 'export interface foo {value:number}',
    }),
    isCode('MISSING_EXPORT'),
  );
});
test('stale synthetic module fails even when real implementation exists', async () => {
  const files = {
    'app/a.ts': "import {fresh} from './b'; export const x=fresh;",
    'app/b.ts': 'export const fresh=1;',
  };
  await assert.rejects(link(files, 'emit', new Map([['app/b.ts', ['old']]])), isCode('MISSING_EXPORT'));
  assert.equal(await link(files, 'emit', new Map([['app/b.ts', ['fresh']]])), 2);
});
test('type-only import can be absent while named re-export must exist', async () => {
  assert.equal(await link({ 'app/a.ts': "import type {Absent} from './gone'; export const value=42;" }), 1);
  await assert.rejects(link({ 'app/a.ts': "export {x} from './gone';" }), isCode('UNRESOLVED_IMPORT'));
});
test('parameter properties require a transform beyond type stripping', async () => {
  const files = {
    'app/a.ts': "export {C} from './p.ts';",
    'app/p.ts': 'export class C {constructor(public readonly id:number){}}',
  };
  await assert.rejects(link(files, 'strip'), isCode('STRIP_INCOMPATIBLE'));
  assert.equal(await link(files), 2);
});
test('diagnostics and external imports cannot be bypassed by a synthetic graph', async () => {
  await assert.rejects(link({ 'app/a.ts': 'export const broken = ;' }), isCode('TRANSPILE_FAILED'));
  await assert.rejects(link({ 'app/a.ts': "import 'not-local';" }), isCode('NONLOCAL_IMPORT'));
});
test('host use is scope aware and respects globalThis and object keys', () => {
  const globals = freeHosts(
    ts,
    'function f(URL:string){return {URL, Headers:1}} // fetch\n' +
      'const u=new URLSearchParams(); const k=globalThis.crypto; const z=thing.Request; type M=AbortController;',
  );
  assert.deepEqual([...globals].sort(), ['URLSearchParams', 'crypto']);
  assert.deepEqual(missing(globals, new Set(['crypto'])), ['URLSearchParams']);
});
test('runtime check rejects unsupported major and absent capabilities', () => {
  assert.deepEqual(runtimeIssues('22.24.0', new Proxy({}, { get: () => true })), []);
  const issues = runtimeIssues('24.0.0', {});
  for (const k of [
    'Node 22',
    'DatabaseSync',
    'SourceTextModule',
    'registerHooks',
    'nativeTypeScript',
    'AbortSignal.timeout',
  ])
    assert.ok(issues.includes(k), k);
});

const cleanEnv = { PATH: process.env.PATH };
function cli(options = [], flags = ['--experimental-vm-modules'], env = cleanEnv) {
  const script = fileURLToPath(new URL('./qa-fixture-preflight.mjs', import.meta.url));
  const child = spawnSync(process.execPath, [...flags, script, '--json', ...options], {
    env,
    encoding: 'utf8',
  });
  assert.ifError(child.error);
  const report = JSON.parse(child.stdout);
  assert.equal(report.releaseAuthorized, false);
  for (const key of ['typecheck', 'erpBuild', 'fullQA']) assert.equal(report[key], 'NOT_RUN');
  return { status: child.status, report };
}
test('CLI reports unsupported VM setup without pretending to have run checks', () => {
  const { status, report } = cli([], []);
  assert.equal(status, 2);
  assert.equal(report.status, 'ERROR');
  assert.equal(report.findings[0].code, 'RUNTIME');
});
test('CLI rejects malformed arguments and unverified candidate identities', () => {
  for (const args of [['--sha', 'main'], ['--skip'], ['--sha', '0'.repeat(40)]]) {
    const { status, report } = cli(args);
    assert.equal(status, 2);
    assert.ok(['USAGE', 'PIN_MISMATCH'].includes(report.findings[0].code));
  }
});

// Mixed negative controls on the real, read-only checkout. No rewriting and no snapshot of app data.
test('all ten fixture contracts fail independently in a simultaneous mutation pass', async () => {
  const changes = new Map();
  const edit = (p, from, to) => {
    const before = fs.readFileSync(p, 'utf8');
    const after = before.replace(from, to);
    assert.ok(after !== before, 'Mutation target changed in ' + p);
    changes.set(p, after);
  };
  edit(entry('bill-receive-customizer.cjs'), "'../locales':locales", "'../wrong':locales");
  edit(
    entry('billing-list-scope.mjs'),
    'return {directoryStatusFilters,directoryStatusOptions}',
    'return {directoryStatusFilters}',
  );
  edit(entry('billing-pay-prefill.mjs'), 'SandboxCollectionHistory:()', 'OtherHistory:()');
  edit(entry('dashboard-scope.mjs'), "path.join(base,'index.ts')", "path.join(base,'missing.ts')");
  edit(entry('network-inventory-ssr.cjs'), 'readSmsEventTemplate: unexpected', 'other: unexpected');
  edit(entry('route-error-boundary.cjs'), 'smsGatewayEnabled: async', 'oldGatewayEnabled: async');
  edit(entry('pay-linked-invoice-scope.mjs'), 'routeSlice=s.match', 'routeSlice=s.slice');
  edit(entry('mobile-unified-login-runtime.mjs'), 'reportDiagnostics: true', 'reportDiagnostics: false');
  edit(entry('sms-master-switch.mjs'), 'URL,URLSearchParams,AbortSignal', 'URL,AbortSignal');
  edit(entry('staff-api-scope.mjs'), 'refreshSmsGatewayBalance:async', 'retiredGatewayBalance:async');
  const result = await analyze(ts, {
    read: (p) => changes.get(p) ?? fs.readFileSync(p, 'utf8'),
    exists: (p) => fs.statSync(p, { throwIfNoEntry: false })?.isFile(),
  });
  const expected = [
    'UNWIRED_DEPENDENCY',
    'STALE_MOCK',
    'STALE_MOCK',
    'RESOLVER_DRIFT',
    'STALE_MOCK',
    'STALE_MOCK',
    'LOADER_SLICE',
    'TS_LOADER',
    'VM_GLOBAL',
    'STALE_MOCK',
  ];
  assert.equal(result.coverage.focusedFixtures, expected.length);
  [...changes.keys()].forEach((file, i) =>
    assert.ok(
      result.findings.some((f) => f.severity === 'error' && f.file.startsWith(file) && f.code === expected[i]),
      file + ' should fail with ' + expected[i],
    ),
  );
  assert.ok(result.findings.some((f) => f.code === 'VM_GLOBAL' && f.detail.includes('URLSearchParams')));
});
test('installed checkout completes all focused checks and emits a source digest', () => {
  const { status, report } = cli();
  assert.equal(status, 0, JSON.stringify(report.findings));
  assert.equal(report.status, 'PASS');
  assert.equal(report.coverage.focusedFixtures, 10);
  assert.ok(report.coverage.entrypoints >= 10 && report.coverage.linkedModules > 0);
  assert.match(report.inputs.sha256, /^[0-9a-f]{64}$/);
  assert.equal(report.reviewRequired, true, 'No expected SHA was supplied');
});

test('a missing Node export, VM flag and masked CSS or router branch are all surfaced', async () => {
  const changes = new Map([
    [
      'scripts/cloudflare-workers-build.sh',
      (s) =>
        s.replace(
          '--experimental-vm-modules scripts/test-dashboard-scope.mjs',
          'scripts/test-dashboard-scope.mjs',
        ),
    ],
    [
      entry('network-inventory-ssr.cjs'),
      (s) =>
        s
          .replace('Form: unexpected', 'RetiredForm: unexpected')
          .replace('../styles/settings-workspace.css', '../styles/retired.css'),
    ],
    [entry('billing-list-scope.mjs'), (s) => "import {syntheticMissingAPI} from 'node:module';\n" + s],
  ]);
  const result = await analyze(ts, {
    read: (p) => {
      const s = fs.readFileSync(p, 'utf8');
      return changes.has(p) ? changes.get(p)(s) : s;
    },
    exists: (p) => fs.statSync(p, { throwIfNoEntry: false })?.isFile(),
  });
  for (const [code, detail] of [
    ['RUNTIME_IMPORT', 'syntheticMissingAPI'],
    ['VM_FLAG', '--experimental-vm-modules'],
    ['STALE_MOCK', 'Form'],
    ['SIDE_EFFECT_IMPORT', 'stylesheet'],
  ])
    assert.ok(
      result.findings.some((f) => f.severity === 'error' && f.code === code && f.detail.includes(detail)),
      code,
    );
});

test('automatic build checks pins and preserves the existing prebuild chain', () => {
  const scripts = JSON.parse(fs.readFileSync('package.json', 'utf8')).scripts;
  assert.equal(scripts.preflight, 'node scripts/preflight.js');
  assert.equal(scripts.prebuild, 'node scripts/preflight.js && node scripts/copy-ocr-assets.mjs && npm run test:payment-logo');
  assert.equal(scripts['qa:fixtures'], 'node --experimental-vm-modules scripts/qa-fixture-preflight.mjs');
  for (const [vars, code] of [
    [{}, 'PIN_REQUIRED'],
    [{ GITHUB_SHA: 'bad' }, 'PIN_INVALID'],
    [{ GITHUB_SHA: '0'.repeat(40) }, 'PIN_MISMATCH'],
    [{ GITHUB_SHA: 'a'.repeat(40), VITE_JUPITERBD_RELEASE_SHA: 'b'.repeat(40) }, 'PIN_CONFLICT'],
  ]) {
    const { status, report } = cli(['--ci-build'], undefined, { ...cleanEnv, GITHUB_ACTIONS: 'true', ...vars });
    assert.equal(status, 2);
    assert.equal(report.findings[0].code, code);
  }
});

const oracleBuildSelector = "runs-on: [self-hosted, Linux, ARM64, oracle-dnsb-log]";
const approvedQAPoolSelector = "runs-on: ${{ fromJSON(vars.ERP_QA_POOL_ENABLED == 'true' && '[\"self-hosted\",\"Linux\",\"erp-qa\",\"qa-heavy-slot\"]' || '[\"self-hosted\",\"Linux\",\"ARM64\",\"oracle-dnsb-log\"]') }}";

test('both build jobs run a blocking fixture step after npm ci and before build', () => {
  for (const file of ['validate.yml', 'fast-erp-checks.yml']) {
    const job = fs
      .readFileSync('.github/workflows/' + file, 'utf8')
      .replaceAll('\r', '')
      .split(/\n  [\w-]+:\n    (?:#|if:|runs-on:)/)
      .find((x) => x.includes('name: Fixture preflight'));
    assert.ok(job, file);
    const cmd = 'run: npm run --silent qa:fixtures -- --ci-build --json';
    const pos = job.indexOf(cmd);
    assert.ok(job.includes(file === 'validate.yml' ? approvedQAPoolSelector : oracleBuildSelector), file);
    assert.ok(
      job.indexOf('run: npm ci ') >= 0 &&
        job.indexOf('run: npm ci ') < pos &&
        pos < job.indexOf('run: npm run build'),
      file,
    );
    assert.equal(job.split(cmd).length, 2);
    assert.ok(job.includes('      - name: Fixture preflight\n        ' + cmd + '\n      - name:'), file);
  }
});

test('QA pool is opt-in and confined to five QA / PR build jobs plus manual smoke', () => {
  const expected = [
    'fast-erp-checks.yml:client-roster-browser',
    'fast-erp-checks.yml:dashboard-and-billing-regressions',
    'fast-erp-checks.yml:network-and-mobile',
    'fast-erp-checks.yml:security-and-billing',
    'validate.yml:build',
  ];
  const actual = [];
  let smokeCount = 0;
  for (const file of fs.readdirSync('.github/workflows').filter((x) => /\.ya?ml$/.test(x))) {
    const lines = fs.readFileSync('.github/workflows/' + file, 'utf8').replaceAll('\r', '').split('\n');
    let inJobs = false;
    let job = '';
    for (const line of lines) {
      if (/^jobs:\s*$/.test(line)) { inJobs = true; continue; }
      if (inJobs && /^\S/.test(line)) { inJobs = false; }
      if (!inJobs) continue;
      const header = /^  ([\w-]+):\s*$/.exec(line);
      if (header) job = header[1];
      if (!/^    runs-on:/.test(line)) continue;
      if (file === 'fast-erp-checks.yml' && job === 'erp-build-only') {
        assert.equal(line.trim(), oracleBuildSelector);
      }
      if (!line.includes('erp-qa') && !line.includes('ERP_QA_POOL_ENABLED')) continue;
      if (file === 'qa-runner-pool-smoke.yml' && job === 'synthetic') {
        assert.equal(line.trim(), 'runs-on: [self-hosted, Linux, erp-qa, qa-heavy-slot]');
        smokeCount++;
        continue;
      }
      assert.equal(line.trim(), approvedQAPoolSelector, file + ':' + job);
      actual.push(file + ':' + job);
    }
  }
  assert.deepEqual(actual.sort(), expected.sort());
  assert.equal(smokeCount, 1);
  const smoke = fs.readFileSync('.github/workflows/qa-runner-pool-smoke.yml', 'utf8');
  assert.ok(smoke.includes("github.event_name == 'workflow_dispatch' && github.ref == 'refs/heads/main' && inputs.confirmation == 'VERIFY-QA-POOL' && vars.ERP_QA_POOL_ENABLED != 'true'"));
  assert.ok(smoke.includes('permissions: {}'));
  assert.ok(!smoke.includes('actions/checkout') && !smoke.includes('secrets.'));
  assert.ok(smoke.includes('max-parallel: 2') && smoke.includes("server.bind(('127.0.0.1', 0))"));
  assert.ok(smoke.includes('NoNewPrivs:') && smoke.includes('test -O "$RUNNER_TEMP"'));
  assert.ok(smoke.includes('test ! -w /etc') && smoke.includes('test ! -r "$sock" && test ! -w "$sock"'));
  assert.ok(smoke.includes('/run/docker.sock /run/podman/podman.sock') && smoke.includes('JOB_BOUNDARY_PASS'));
  for (const file of ['validate.yml', 'fast-erp-checks.yml']) {
    const yaml = fs.readFileSync('.github/workflows/' + file, 'utf8').replaceAll('\r', '');
    const targets = file === 'validate.yml' ? ['build'] : ['client-roster-browser', 'security-and-billing', 'network-and-mobile', 'dashboard-and-billing-regressions'];
    for (const name of targets) {
      const body = yaml.split('\n  ' + name + ':\n')[1]?.split(/\n  [\w-]+:\n/)[0];
      assert.ok(body, file + ':' + name);
      assert.ok(body.includes("github.event_name != 'pull_request' || github.event.pull_request.head.repo.full_name == github.repository"), file + ':' + name);
      assert.ok(body.includes('persist-credentials: false'), file + ':' + name);
      assert.ok(body.includes('name: Verify QA runner boundary and isolate job scratch'), file + ':' + name);
    }
  }
});

test('CI root installs preserve the lockfile; only isolated Playwright may use npm install', () => {
  for (const file of [
    '.github/workflows/validate.yml',
    '.github/workflows/fast-erp-checks.yml',
    '.github/workflows/preflight-check.yml',
    '.github/workflows/github-ubuntu-deploy.yml',
    '.github/workflows/deploy.yml',
    'scripts/cloudflare-workers-build.sh',
  ]) {
    const src = fs.readFileSync(file, 'utf8');
    assert.match(src, /\bnpm ci\b/, file);
    for (const line of src.split(/\r?\n/)) {
      if (/\bnpm install\b/.test(line) && !line.trim().startsWith('#')) {
        assert.match(line, /\bnpm install --prefix "\$[a-z_]+" --no-save --ignore-scripts --no-audit --no-fund playwright@1\.62\.1\s*$/, file + ': ' + line);
      }
    }
  }
  assert.match(fs.readFileSync('scripts/cloudflare-workers-build.sh', 'utf8'), /git diff --exit-code HEAD -- package\.json package-lock\.json/);
});

