#!/usr/bin/env node
// Offline analysis only. No fixture, app, workflow, provider or Git hook is run.
// Invoke with node --experimental-vm-modules from a trusted, dependency-installed checkout.
import fs from 'node:fs';
import path, { posix as posix } from 'node:path';
import vm from 'node:vm';
import * as mod from 'node:module';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const hash = (data, algorithm = 'sha256') => createHash(algorithm).update(data).digest('hex');
const validPath = (p) =>
  typeof p === 'string' &&
  /^[\w@+./-]+$/.test(p) &&
  !p.startsWith('/') &&
  !p.split('/').some((v) => !v || v === '..' || v === '.');
const shaPattern = /^[0-9a-f]{40}$/;
const idPattern = /^[A-Za-z_$][\w$]*$/;
const safe = (s) => (idPattern.test(s) ? s : '(binding)');
function fault(code, file, detail) {
  const err = new Error(code);
  err.finding = { code, file, detail };
  throw err;
}
export function runtimeIssues(version, features) {
  const missing = [];
  if (version.split('.')[0] !== '22') missing.push('Node 22');
  for (const feature of [
    'SourceTextModule',
    'SyntheticModule',
    'stripTypeScriptTypes',
    'registerHooks',
    'nativeTypeScript',
    'DatabaseSync',
    'crypto.subtle',
    'Request',
    'Response',
    'Headers',
    'URLSearchParams',
    'AbortSignal.timeout',
    'fetch',
  ]) {
    if (!features[feature]) missing.push(feature);
  }
  return missing;
}
function capabilities() {
  return {
    nativeTypeScript: process.features?.typescript,
    SourceTextModule: vm.SourceTextModule,
    SyntheticModule: vm.SyntheticModule,
    stripTypeScriptTypes: mod.stripTypeScriptTypes,
    registerHooks: mod.registerHooks,
    DatabaseSync: process.getBuiltinModule?.('node:sqlite')?.DatabaseSync,
    'crypto.subtle': globalThis.crypto?.subtle,
    Request: globalThis.Request,
    Response: globalThis.Response,
    Headers: globalThis.Headers,
    URLSearchParams: globalThis.URLSearchParams,
    'AbortSignal.timeout': globalThis.AbortSignal?.timeout,
    fetch: globalThis.fetch,
  };
}

// Compare the actual bytes inspected with Git objects, without status, checkout or index refresh.
function checkout(root, expected) {
  if (expected && !shaPattern.test(expected))
    fault('PIN_INVALID', 'HEAD', 'Expected a full lowercase commit SHA');
  function git(...args) {
    try {
      return execFileSync('git', ['--no-optional-locks', '--no-replace-objects', ...args], {
        cwd: root,
        env: {
          PATH: process.env.PATH,
          GIT_CONFIG_NOSYSTEM: '1',
          GIT_CONFIG_GLOBAL: '/dev/null',
          GIT_TERMINAL_PROMPT: '0',
          GIT_NO_LAZY_FETCH: '1',
        },
        stdio: ['ignore', 'pipe', 'pipe'],
        encoding: 'utf8',
        maxBuffer: 32 * 1024 * 1024,
      }).trimEnd();
    } catch {
      fault('PIN_UNAVAILABLE', 'HEAD', 'Local Git metadata unavailable');
    }
  }
  const head = fs.existsSync(path.join(root, '.git')) ? git('rev-parse', '--verify', 'HEAD') : null;
  if (expected && expected !== head) fault('PIN_MISMATCH', 'HEAD', 'Checkout differs from requested SHA');
  const tree = new Map();
  if (head && !shaPattern.test(head)) fault('PIN_INVALID', 'HEAD', 'Unsupported Git object format');
  if (head)
    for (const line of git('ls-tree', '-rz', head).split('\0')) {
      const match = /^100(?:644|755) blob ([a-f0-9]{40})\t(.+)$/.exec(line);
      if (match) tree.set(match[2], match[1]);
    }
  const readSet = new Map();
  function exists(p) {
    if (!validPath(p)) return false;
    const f = path.join(root, p);
    return fs.statSync(f, { throwIfNoEntry: false })?.isFile() && fs.realpathSync(f) === f;
  }
  function read(p) {
    if (!exists(p)) fault('FILE_MISSING', validPath(p) ? p : 'input', 'Expected regular file inside checkout');
    const data = fs.readFileSync(path.join(root, p));
    if (head && tree.get(p) !== hash(Buffer.concat([Buffer.from('blob ' + data.length + '\0'), data]), 'sha1'))
      fault('SOURCE_DRIFT', p, 'Inspected bytes differ from HEAD');
    readSet.set(p, hash(data));
    return data.toString('utf8');
  }
  return {
    read,
    exists,
    head,
    finish() {
      if (head && git('rev-parse', '--verify', 'HEAD') !== head)
        fault('PIN_MOVED', 'HEAD', 'Candidate changed during scan');
      for (const [p, digest] of readSet)
        if (hash(fs.readFileSync(path.join(root, p))) !== digest)
          fault('SOURCE_DRIFT', p, 'File changed during scan');
      return { files: readSet.size, sha256: hash(JSON.stringify([...readSet].sort())) };
    },
  };
}

export function resolveLocal(from, spec, exists, suffixes) {
  if (!/^\.{1,2}\//.test(spec) || /[\\?#]/.test(spec))
    fault('NONLOCAL_IMPORT', from, 'Expected local runtime import');
  const base = posix.join(posix.dirname(from), spec);
  if (!validPath(base)) fault('IMPORT_ESCAPE', from, 'Path escapes source tree');
  const file = suffixes.map((s) => base + s).find((p) => !p.endsWith('.d.ts') && exists(p));
  if (!file || (/\.(?:ts|tsx|mjs|js|json)\.(?:ts|tsx|mjs)$/.test(file) && file !== base))
    fault('UNRESOLVED_IMPORT', from, 'Cannot resolve ' + base + ' with fixture resolver');
  return file;
}

// Link the emitted ES modules, including cycles and re-exports. Never call evaluate().
export async function linkOnly(ts, io, roots, suffixes, mode, mocks = new Map()) {
  const cache = new Map(),
    context = vm.createContext(Object.create(null), { codeGeneration: { strings: false, wasm: false } });
  const get = (file) => {
    if (cache.has(file)) return cache.get(file);
    const options = { context, identifier: file };
    let unit;
    if (mocks.has(file)) unit = new vm.SyntheticModule([...mocks.get(file)], () => {}, options);
    else {
      const source = io.read(file);
      let output;
      if (mode === 'strip') {
        try {
          output = mod.stripTypeScriptTypes(source, { mode: 'strip' });
        } catch {
          fault('STRIP_INCOMPATIBLE', file, 'Strip-only loader cannot parse this TypeScript');
        }
      } else {
        const result = ts.transpileModule(source, {
          fileName: file,
          reportDiagnostics: true,
          compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
        });
        if (result.diagnostics?.length) fault('TRANSPILE_FAILED', file, 'TS' + result.diagnostics[0].code);
        output = result.outputText;
      }
      try {
        unit = new vm.SourceTextModule(output, options);
      } catch {
        fault('VM_SYNTAX', file, 'Emitted code is not valid in this VM');
      }
    }
    cache.set(file, unit);
    return unit;
  };
  for (const file of roots) {
    const main = get(file);
    if (main.status !== 'unlinked') continue;
    try {
      await main.link((spec, owner) =>
        get(resolveLocal(owner.identifier, spec, (p) => mocks.has(p) || io.exists(p), suffixes)),
      );
    } catch (err) {
      if (err.finding) throw err;
      const name = err.message.match(/does not provide an export named ['"]([\w$]+)['"]/);
      fault(
        name ? 'MISSING_EXPORT' : 'VM_LINK',
        file,
        name ? 'Missing runtime export ' + safe(name[1]) : 'Module graph failed to link',
      );
    }
  }
  return cache.size;
}

function walk(ts, n, visit) {
  if (!n) return;
  visit(n);
  ts.forEachChild(n, (c) => {
    walk(ts, c, visit);
  });
}
function collect(ts, root, test) {
  const list = [];
  walk(ts, root, (n) => {
    if (test(n)) list.push(n);
  });
  return list;
}
const nameOf = (n) => n?.name?.text;
const callName = (n) => n?.expression?.name?.text ?? n?.expression?.text;
function init(ts, root, name) {
  return collect(ts, root, (n) => ts.isVariableDeclaration(n) && nameOf(n) === name)[0]?.initializer;
}
function property(obj, key) {
  return obj?.properties?.find((p) => nameOf(p) === key)?.initializer;
}
function unwrap(ts, node) {
  if (!node) return;
  if (ts.isAsExpression(node) || ts.isParenthesizedExpression(node)) return unwrap(ts, node.expression);
  if (ts.isCallExpression(node) && node.expression.getText() === 'Object.freeze')
    return unwrap(ts, node.arguments[0]);
  return node;
}
function keys(ts, node) {
  const obj = unwrap(ts, node);
  return new Set(
    (obj?.properties || [])
      .filter(
        (p) =>
          !ts.isSpreadAssignment(p) &&
          (!p.initializer || !['undefined', 'null', 'void 0'].includes(p.initializer.getText())),
      )
      .map(nameOf)
      .filter(Boolean),
  );
}
export function imports(ts, file) {
  const edges = [];
  for (const n of file.statements) {
    if (!ts.isImportDeclaration(n) || n.importClause?.isTypeOnly) continue;
    const spec = n.moduleSpecifier.text,
      c = n.importClause,
      names = [];
    if (c?.name) names.push('default');
    for (const e of c?.namedBindings?.elements || [])
      if (!e.isTypeOnly) names.push((e.propertyName || e.name).text);
    if (names.length || !c || (c.namedBindings && ts.isNamespaceImport(c.namedBindings)))
      edges.push({ spec, names });
  }
  return edges;
}

// Ask the compiler which host names remain free after type erasure, with no DOM/Node ambient declarations.
export function freeHosts(ts, source) {
  const js = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const sf = ts.createSourceFile('input.js', js, ts.ScriptTarget.Latest, true);
  const opts = { allowJs: true, noLib: true, noResolve: true, types: [], noEmit: true };
  const host = {
    ...ts.createCompilerHost(opts),
    getSourceFile: (p) => (p === 'input.js' ? sf : undefined),
    getCurrentDirectory: () => '',
    fileExists: (p) => p === 'input.js',
    readFile: () => undefined,
    writeFile: () => {
      throw Error('No emit');
    },
  };
  const checker = ts.createProgram(['input.js'], opts, host).getTypeChecker();
  const known = new Set(
    (
      'URL URLSearchParams AbortSignal AbortController fetch crypto Headers Request Response ' +
      'TextEncoder TextDecoder FormData File Blob Buffer btoa atob setTimeout clearTimeout setInterval clearInterval ' +
      'structuredClone queueMicrotask ReadableStream WritableStream TransformStream performance process WebSocket'
    ).split(' '),
  );
  const used = new Set();
  walk(ts, sf, (n) => {
    if (!ts.isIdentifier(n) || !known.has(n.text)) return;
    const p = n.parent;
    if (ts.isPropertyAccessExpression(p) && p.name === n) {
      if (p.expression.getText() === 'globalThis') used.add(n.text);
      return;
    }
    if (ts.isShorthandPropertyAssignment(p)) {
      if (!checker.getShorthandAssignmentValueSymbol(p)) used.add(n.text);
    } else if (p.name !== n && !checker.getSymbolAtLocation(n)) used.add(n.text);
  });
  return used;
}

export function missing(required, provided) {
  return [...required]
    .filter((k) => !provided.has(k))
    .map(safe)
    .sort();
}
export function analyze(ts, io) {
  const findings = [],
    coverage = { entrypoints: 0, directLocalEdges: 0, focusedFixtures: 0, linkedModules: 0 };
  const add = (code, file, detail, severity = 'error') => findings.push({ code, file, detail, severity });
  const guard = async (file, task) => {
    try {
      await task();
    } catch (e) {
      if (!e.finding) throw e;
      const f = e.finding;
      add(f.code, f.file === file ? file : file + ' -> ' + f.file, f.detail);
    }
  };
  const parse = (p) => {
    const sf = ts.createSourceFile(p, io.read(p), ts.ScriptTarget.Latest, true);
    if (sf.parseDiagnostics.length)
      fault(
        'SYNTAX',
        p,
        'TS' +
          sf.parseDiagnostics[0].code +
          ' at line ' +
          (sf.getLineAndCharacterOfPosition(sf.parseDiagnostics[0].start || 0).line + 1),
      );
    return sf;
  };
  const calls = (sf, name) => collect(ts, sf, (n) => ts.isCallExpression(n) && callName(n) === name);
  const required = (p, need, have, code = 'STALE_MOCK', severity = 'error') => {
    const absent = missing(need, have);
    if (absent.length) add(code, p, 'Missing ' + absent.join(', '), severity);
  };
  const focused = new Map();
  function focus(name, fn) {
    focused.set('scripts/test-' + name, fn);
  }
  const from = (sf, spec) => imports(ts, sf).find((e) => e.spec === spec)?.names || [];
  const allExt = ['', '.ts', '.tsx', '.mjs', '/index.ts', '/index.tsx'];
  const smsPath = 'app/lib/sms.ts',
    vaultPath = 'app/lib/sms-vault.server.ts';
  const smsRoute = 'app/routes/api.sms-send.tsx',
    daily = 'app/routes/daily-collection.tsx';

  // ESM staff mock. Module names come from the route, not a second preset catalog.
  focus('staff-api-scope.mjs', async (sf, p) => {
    const table = init(ts, sf, 'mocks'),
      route = parse(smsRoute);
    const mocks = new Map();
    for (const e of imports(ts, route)) {
      const target = resolveLocal(smsRoute, e.spec, io.exists, allExt);
      const ref = property(table, posix.basename(target));
      const obj = ref && ts.isIdentifier(ref) ? init(ts, sf, ref.text) : ref;
      if (!obj && ![smsPath, vaultPath].includes(target)) continue;
      const exported = keys(ts, obj);
      if (
        target === smsPath &&
        obj?.properties?.some((x) => ts.isSpreadAssignment(x) && x.expression.getText() === 'smsContract')
      ) {
        const contract = init(ts, sf, 'smsContract');
        if (
          !contract?.getText().includes('smsShared.namespace') ||
          !init(ts, sf, 'smsShared')?.getText().includes(smsPath)
        )
          add('MOCK_SOURCE', p, 'Shared SMS namespace cannot be verified');
        else for (const k of runtimeExports(ts, parse(smsPath))) exported.add(k);
        required(p, ['sendSms', 'renderSmsTemplate', 'getSmsConfig'], keys(ts, obj), 'IO_STUB_MISSING');
      }
      required(p, e.names, exported);
      mocks.set(target, exported);
    }
    // Inspect actual runtime exports separately. A convenient stub can otherwise hide a removed export.
    for (const [target, spec] of [
      [smsPath, '../lib/sms'],
      [vaultPath, '../lib/sms-vault.server'],
    ])
      required(target, from(route, spec), runtimeExports(ts, parse(target)), 'MISSING_EXPORT');
    coverage.linkedModules += await linkOnly(ts, io, [smsRoute], ['', '.ts', '.tsx'], 'strip', mocks);
  });
  focus('sms-master-switch.mjs', (sf, p) => {
    const loader = sf.statements.find((n) => ts.isFunctionDeclaration(n) && nameOf(n) === 'load');
    const ctx = calls(loader, 'runInNewContext')[0]?.arguments[1];
    if (!ctx) fault('UNKNOWN_CONTEXT', p, 'Cannot locate load() VM context');
    for (const file of [smsPath, vaultPath]) {
      const used = freeHosts(ts, io.read(file));
      const sites = calls(sf, 'load').filter((n) => n.arguments[0]?.text === file);
      if (!sites.length) add('MISSING_COVERAGE', p, 'No VM call for ' + file);
      for (const n of sites) {
        const have = keys(ts, ctx);
        if (ctx.properties?.some((x) => ts.isSpreadAssignment(x) && x.expression.getText() === 'ctx'))
          for (const k of keys(ts, n.arguments[1])) have.add(k);
        required(p + ' -> ' + file, used, have, 'VM_GLOBAL');
      }
    }
  });
  for (const mobile of [true, false])
    focus(mobile ? 'mobile-unified-login-runtime.mjs' : 'dashboard-scope.mjs', async (sf, p) => {
      const loader = sf.statements.find((n) => ts.isFunctionDeclaration(n) && nameOf(n) === 'load');
      const choices = calls(loader, 'find')[0]?.expression.expression;
      const suffixes = [];
      if (choices && ts.isArrayLiteralExpression(choices))
        for (const el of choices.elements) {
          if (ts.isIdentifier(el)) suffixes.push('');
          else if (ts.isBinaryExpression(el) && ts.isStringLiteral(el.right)) suffixes.push(el.right.text);
          else if (ts.isCallExpression(el) && callName(el) === 'join' && ts.isStringLiteral(el.arguments[1]))
            suffixes.push('/' + el.arguments[1].text);
        }
      const needed = mobile ? allExt : ['', '.ts', '.tsx', '/index.ts'];
      if (JSON.stringify(suffixes) !== JSON.stringify(needed) || !calls(loader, 'isFile').length)
        add(
          'RESOLVER_DRIFT',
          p,
          'Check explicit paths, file suffixes and directory indexes in resolution order',
        );
      const sourceFn = sf.statements.find((n) => ts.isFunctionDeclaration(n) && nameOf(n) === 'sourceModule');
      const useCompiler = mobile && calls(sourceFn, 'transpileModule').length > 0;
      if (mobile) {
        const options = calls(sourceFn, 'transpileModule')[0]?.arguments[1];
        const compilerOptions = property(options, 'compilerOptions');
        if (
          !useCompiler ||
          property(options, 'reportDiagnostics')?.kind !== ts.SyntaxKind.TrueKeyword ||
          property(compilerOptions, 'module')?.getText() !== 'ts.ModuleKind.ESNext' ||
          property(compilerOptions, 'target')?.getText() !== 'ts.ScriptTarget.ES2022' ||
          !calls(sourceFn, 'equal').some(
            (call) => call.arguments[0]?.getText().includes('diagnostics') && call.arguments[1]?.text === '0',
          )
        )
          add('TS_LOADER', p, 'Mobile graph requires diagnostic-checked TypeScript transformation');
      }
      const roots = new Set(
        calls(sf, 'load')
          .map((c) => c.arguments[0]?.text)
          .filter((s) => s?.startsWith('app/')),
      );
      const mocks = new Map();
      if (!mobile) {
        for (const n of collect(ts, sf, ts.isArrayLiteralExpression)) {
          if (
            n.elements[0]?.text?.startsWith('app/') &&
            n.elements[1] &&
            ts.isArrayLiteralExpression(n.elements[1])
          ) {
            roots.add(n.elements[0].text);
            required(
              n.elements[0].text,
              n.elements[1].elements.map((e) => e.text),
              runtimeExports(ts, parse(n.elements[0].text)),
              'MISSING_EXPORT',
            );
          }
        }
        for (const expr of collect(ts, loader, ts.isConditionalExpression)) {
          const base = expr.condition.right?.text;
          if (base?.endsWith('.ts')) mocks.set('app/lib/' + base, keys(ts, expr.whenTrue));
        }
      }
      if (!roots.has(mobile ? 'app/routes/api.mobile.unified-login.tsx' : 'app/lib/sidebar-menu.ts'))
        fault('MISSING_COVERAGE', p, 'Expected graph root is absent');
      // Still probe the graph independently if the loader itself is broken.
      coverage.linkedModules += await linkOnly(
        ts,
        io,
        roots,
        suffixes.length ? suffixes : needed,
        useCompiler ? 'emit' : 'strip',
        mocks,
      );
    });

  for (const network of [true, false])
    focus(network ? 'network-inventory-ssr.cjs' : 'route-error-boundary.cjs', (sf, p) => {
      const obj = unwrap(ts, init(ts, sf, 'smsFixture')),
        mock = keys(ts, obj);
      required(
        p,
        [
          'smsGatewayEnabled',
          'setSmsGatewayEnabled',
          'updateSmsGatewayCredentials',
          'isSmsModuleEnabled',
          ...(network ? ['SMS_EVENT_TEMPLATES', 'readSmsEventTemplate'] : []),
        ],
        mock,
      );
      // These CJS pages render only a subset of the route. A dormant binding is a risk, not proof of a failing render.
      const route = parse(network ? 'app/routes/module-placeholder.tsx' : 'app/root.tsx');
      const handler = collect(
        ts,
        sf,
        (n) =>
          ts.isBinaryExpression(n) && n.left.getText() === 'routeRequire' && ts.isFunctionExpression(n.right),
      )[0]?.right;
      const responseFor = (spec) =>
        handler?.body.statements.find(
          (n) =>
            ts.isIfStatement(n) &&
            collect(ts, n.expression, (x) => ts.isStringLiteral(x) && x.text === spec).length &&
            ts.isReturnStatement(n.thenStatement),
        )?.thenStatement.expression;
      for (const e of imports(ts, route)) {
        if (network && (e.spec === 'react-router' || e.spec === '../lib/auth.server'))
          required(p + ' -> ' + e.spec, e.names, keys(ts, responseFor(e.spec)));
        if (/\/sms(?:-vault\.server)?$/.test(e.spec)) {
          if (network && responseFor(e.spec)?.getText() !== 'smsFixture')
            add('UNWIRED_DEPENDENCY', p, 'Missing SMS fixture branch');
          const target = resolveLocal(route.fileName, e.spec, io.exists, allExt);
          required(target, e.names, runtimeExports(ts, parse(target)), 'MISSING_EXPORT');
          required(p + ' -> ' + target, e.names, mock, 'PARTIAL_CJS_MOCK', 'warning');
        }
        if (network && e.spec.endsWith('.css')) {
          const target = resolveLocal(route.fileName, e.spec, io.exists, ['']);
          io.read(target);
          if (!responseFor(e.spec)) add('SIDE_EFFECT_IMPORT', p, 'No explicit stylesheet stub for network SSR');
        }
      }
      const real = keys(ts, init(ts, parse(smsPath), 'SMS_GATEWAY_PRESETS'));
      const fixed = keys(ts, property(obj, 'SMS_GATEWAY_PRESETS'));
      required(p, real, fixed, 'PRESET_DRIFT', 'warning');
    });
  focus('bill-receive-customizer.cjs', async (sf, p) => {
    const roots = ['app/lib/sidebar-menu.ts', 'app/locales/index.ts'];
    for (const file of roots) {
      const compile = calls(sf, 'compile').find((c) => c.arguments[0]?.text === file);
      const deps = keys(ts, compile?.arguments[1]);
      for (const { spec } of imports(ts, parse(file)))
        if (!deps.has(spec))
          add('UNWIRED_DEPENDENCY', p, 'Missing compile dependency ' + spec + ' for ' + file);
    }
    coverage.linkedModules += await linkOnly(ts, io, roots, allExt, 'emit');
  });
  for (const billing of [true, false])
    focus(billing ? 'billing-list-scope.mjs' : 'billing-pay-prefill.mjs', (sf, p) => {
      const file = billing ? 'app/routes/billing-list.tsx' : daily;
      const spec = billing ? '../lib/billing-status' : '../components/NagadSandboxRunner';
      const expected = from(parse(file), spec);
      if (!expected.length) fault('MISSING_COVERAGE', file, 'Target import changed, review fixture');
      const target = resolveLocal(file, spec, io.exists, allExt);
      required(target, expected, runtimeExports(ts, parse(target)), 'MISSING_EXPORT');
      const handlers = collect(ts, sf, (n) => ts.isMethodDeclaration(n) && nameOf(n) === 'require');
      const name = billing ? 'name' : 'id';
      const match = handlers
        .flatMap((h) => h.body.statements.filter(ts.isIfStatement))
        .find((n) => {
          const x = n.expression;
          return (
            (ts.isBinaryExpression(x) && x.left.getText() === name && x.right.text === spec) ||
            (ts.isCallExpression(x) &&
              callName(x) === 'endsWith' &&
              x.arguments[0]?.text === '/' + posix.basename(spec))
          );
        });
      required(p, expected, keys(ts, match?.thenStatement.expression));
      if (
        match &&
        match.parent.statements.some(
          (n) =>
            n.pos < match.pos &&
            ts.isIfStatement(n) &&
            n.expression.getText().includes("startsWith('../lib/')") &&
            billing,
        )
      )
        add('SHADOWED_MOCK', p, 'Generic fallback intercepts billing-status');
    });
  focus('pay-linked-invoice-scope.mjs', (sf, p) => {
    const route = parse(daily);
    const fn = route.statements.find((n) => ts.isFunctionDeclaration(n) && nameOf(n) === 'loader');
    const slice = init(ts, sf, 'routeSlice');
    // Do not evaluate arbitrary candidate regexes. Replay only the audited extractor.
    const pattern = /^const PAGE_SIZES = [^]*?^export async function loader\([^\n]+\{\r?\n[^]*?^}\r?$/m;
    const match = calls(slice, 'match')[0];
    if (
      !match ||
      match.expression.getText() !== 's.match' ||
      match.arguments[0]?.kind !== ts.SyntaxKind.RegularExpressionLiteral ||
      match.arguments[0].text !== pattern.toString() ||
      !ts.isElementAccessExpression(slice) ||
      slice.argumentExpression?.text !== '0'
    )
      fault('LOADER_SLICE', p, 'Review extraction boundary before JSX');
    const m = pattern.exec(route.text);
    if (!m || !fn?.body || m.index + m[0].trimEnd().length !== fn.end)
      fault('LOADER_SLICE', p, 'Extracted source differs from actual loader end');
    try {
      mod.stripTypeScriptTypes(m[0], { mode: 'strip' });
    } catch {
      fault('STRIP_INCOMPATIBLE', p, 'Extracted loader is not erasable TypeScript');
    }
  });

  return (async () => {
    const shell = 'scripts/cloudflare-workers-build.sh';
    const plan = io.read(shell).split(/^\s*npm run build\s*$/m);
    if (plan.length !== 2) fault('PLAN_DRIFT', shell, 'Cannot establish pre-build boundary');
    const entries = new Map();
    const commands = (text) => {
      for (const m of text.matchAll(/(?:^|&&)\s*node\s+((?:--[\w-]+\s+)*)([\w./-]+\.[cm]js)\b/gm))
        entries.set(m[2], m[1].includes('--experimental-vm-modules'));
    };
    commands(plan[0]);
    const scripts = JSON.parse(io.read('package.json')).scripts;
    const seen = new Set();
    function npm(text) {
      for (const m of text.matchAll(/\bnpm run ([\w:-]+)/g)) {
        if (seen.has(m[1])) continue;
        seen.add(m[1]);
        if (!scripts[m[1]]) fault('PLAN_DRIFT', 'package.json', 'Missing npm command');
        commands(scripts[m[1]]);
        npm(scripts[m[1]]);
      }
    }
    npm(plan[0]);
    const wrapper = 'scripts/test-mobile-unified-login.py';
    if (!plan[0].includes('python3 ' + wrapper)) add('PLAN_DRIFT', shell, 'Nested mobile entrypoint missing');
    const nested = io.read(wrapper);
    for (const m of nested.matchAll(
      /subprocess\.run\(\[\s*["']node["']\s*,\s*(["']--experimental-vm-modules["']\s*,\s*)?["']([\w./-]+\.mjs)["']/g,
    ))
      entries.set(m[2], !!m[1]);
    for (const p of focused.keys())
      if (!entries.has(p)) add('PLAN_DRIFT', p, 'Missing from canonical pre-build plan');
    for (const [p, vmFlag] of entries)
      await guard(p, async () => {
        const sf = parse(p);
        coverage.entrypoints++;
        try {
          if (p.endsWith('.mjs')) new vm.SourceTextModule(sf.text, { identifier: p });
          else new vm.Script(mod.default.wrap(sf.text.replace(/^#![^\n]*/, '')), { filename: p });
        } catch {
          add('NODE_SYNTAX', p, 'Entrypoint fails native parser');
        }
        const respawns = (flag) =>
          collect(
            ts,
            sf,
            (n) =>
              ts.isCallExpression(n) &&
              n.arguments[0]?.getText() === 'process.execPath' &&
              n.arguments[1]?.elements?.some((e) => e.text === flag),
          ).length > 0;
        const hook = collect(
          ts,
          sf,
          (n) =>
            ts.isBinaryExpression(n) &&
            n.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
            ts.isElementAccessExpression(n.left) &&
            n.left.expression.getText() === 'require.extensions' &&
            n.left.argumentExpression.text === '.ts' &&
            calls(n.right, 'transpileModule').length,
        )[0];
        if (
          !vmFlag &&
          !respawns('--experimental-vm-modules') &&
          collect(
            ts,
            sf,
            (n) => ts.isNewExpression(n) && ['SourceTextModule', 'SyntheticModule'].includes(callName(n)),
          ).length
        )
          add('VM_FLAG', p, 'Canonical invocation needs --experimental-vm-modules');
        const edges = imports(ts, sf);
        for (const edge of edges) {
          if (edge.spec.startsWith('node:')) {
            const builtin = process.getBuiltinModule(edge.spec);
            if (!builtin) add('RUNTIME_IMPORT', p, 'Unsupported Node builtin');
            else
              required(
                p,
                edge.names,
                new Set(['default', ...Object.getOwnPropertyNames(builtin)]),
                'RUNTIME_IMPORT',
              );
          }
        }
        const nativeNames = (n) => {
          let parent = n.parent;
          while (ts.isAwaitExpression(parent) || ts.isParenthesizedExpression(parent)) parent = parent.parent;
          if (ts.isVariableDeclaration(parent) && ts.isObjectBindingPattern(parent.name))
            return parent.name.elements
              .filter((el) => !el.dotDotDotToken)
              .map((el) => (el.propertyName || el.name).text)
              .filter(Boolean);
          if (ts.isPropertyAccessExpression(parent) && !['then', 'catch', 'finally'].includes(nameOf(parent)))
            return [nameOf(parent)];
          return [];
        };
        for (const n of collect(ts, sf, ts.isCallExpression)) {
          if (
            (n.expression.kind === ts.SyntaxKind.ImportKeyword || n.expression.getText() === 'require') &&
            n.arguments[0] &&
            ts.isStringLiteral(n.arguments[0])
          )
            edges.push({
              spec: n.arguments[0].text,
              names: nativeNames(n),
              pos: n.pos,
              cjs: n.expression.getText() === 'require',
            });
        }
        for (const e of edges)
          if (e.spec.startsWith('.')) {
            const spec = e.spec.split(/[?#]/)[0];
            const target = resolveLocal(p, spec, io.exists, e.cjs ? ['', '.js', '.json', '/index.js'] : ['']);
            coverage.directLocalEdges++;
            const code = io.read(target);
            if (
              /\.ts$/.test(target) &&
              !respawns('--experimental-transform-types') &&
              !(e.cjs && hook && hook.pos < e.pos)
            ) {
              try {
                mod.stripTypeScriptTypes(code, { mode: 'strip' });
              } catch {
                add('STRIP_INCOMPATIBLE', p + ' -> ' + target, 'Native import requires transformation');
              }
            }
            if (e.names.length && /\.(?:ts|mjs)$/.test(target)) {
              const dep = parse(target);
              if (!dep.statements.some((n) => ts.isExportDeclaration(n) && n.moduleSpecifier))
                required(target, e.names, runtimeExports(ts, dep), 'MISSING_EXPORT');
            }
          }
        if (focused.has(p)) {
          coverage.focusedFixtures++;
          await focused.get(p)(sf, p);
        }
      });
    return { coverage, findings };
  })();
}

function runtimeExports(ts, file) {
  const names = new Set();
  for (const n of file.statements) {
    if (ts.isExportAssignment(n)) names.add('default');
    if (ts.isExportDeclaration(n) && !n.isTypeOnly)
      for (const e of n.exportClause?.elements || []) if (!e.isTypeOnly) names.add(e.name.text);
    if (
      !n.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword) ||
      n.modifiers.some((m) => m.kind === ts.SyntaxKind.DeclareKeyword)
    )
      continue;
    if (n.modifiers.some((m) => m.kind === ts.SyntaxKind.DefaultKeyword)) names.add('default');
    else if (ts.isVariableStatement(n)) for (const d of n.declarationList.declarations) names.add(nameOf(d));
    else if ((ts.isFunctionDeclaration(n) && n.body) || ts.isClassDeclaration(n) || ts.isEnumDeclaration(n))
      names.add(nameOf(n));
  }
  return names;
}

async function main(args) {
  // npm invokes prebuild for both GitHub build jobs, including Build-Only.
  // Preserve unpinned developer builds on other local Node versions.
  const automatic = args.includes('--ci-build');
  const actions = process.env.GITHUB_ACTIONS === 'true';
  if (
    automatic &&
    !actions &&
    !process.env.CI &&
    !process.env.VITE_JUPITERBD_RELEASE_SHA &&
    !process.env.WORKERS_CI_COMMIT_SHA &&
    !args.includes('--sha')
  ) {
    console.log('Local build outside CI. Run npm run qa:fixtures with Node 22 for fixture analysis.');
    return;
  }
  const report = {
    schema: 'jupiterbd.qa.fixture-preflight.v1',
    stage: 'fixture-preflight',
    status: 'ERROR',
    candidate: null,
    expected: null,
    node: process.versions.node,
    arch: process.arch,
    platform: process.platform,
    scriptSha256: hash(fs.readFileSync(fileURLToPath(import.meta.url))),
    releaseAuthorized: false,
    fullQA: 'NOT_RUN',
    erpBuild: 'NOT_RUN',
    typecheck: 'NOT_RUN',
    findings: [],
  };
  let exit = 2;
  try {
    let pin;
    for (let i = 0; i < args.length; i++) {
      if (args[i] === '--json' || args[i] === '--ci-build') continue;
      if (args[i] === '--sha' && !pin && shaPattern.test(args[i + 1] || '')) pin = args[++i];
      else fault('USAGE', 'cli', 'Use --json and optionally --sha <40 lowercase hex>');
    }
    const envPin = process.env.VITE_JUPITERBD_RELEASE_SHA;
    if (pin && envPin && envPin !== pin) fault('PIN_CONFLICT', 'HEAD', 'Conflicting candidate pins');
    if (envPin && !shaPattern.test(envPin)) fault('PIN_INVALID', 'HEAD', 'Invalid environment pin');
    // checkout@v4 checks out the PR merge SHA or the Main push SHA.
    const actionPin = automatic && actions ? process.env.GITHUB_SHA : undefined;
    const workerPin = automatic ? process.env.WORKERS_CI_COMMIT_SHA : undefined;
    if (automatic && actions && !actionPin) fault('PIN_REQUIRED', 'HEAD', 'Missing GitHub checkout SHA');
    const pins = [pin, envPin, actionPin, workerPin].filter(Boolean);
    if (pins.some((value) => !shaPattern.test(value)))
      fault('PIN_INVALID', 'HEAD', 'Malformed CI candidate SHA');
    if (new Set(pins).size > 1) fault('PIN_CONFLICT', 'HEAD', 'CI and release pins disagree');
    report.expected = pins[0] || null;
    const missingApis = runtimeIssues(process.versions.node, capabilities());
    if (missingApis.length)
      fault('RUNTIME', 'node', 'Need ' + missingApis.join(', ') + ' on Node 22 with --experimental-vm-modules');
    const root = fs.realpathSync(process.cwd()),
      io = checkout(root, report.expected);
    report.candidate = io.head;
    const lock = JSON.parse(io.read('package-lock.json')).packages?.['node_modules/typescript']?.version;
    const compiler = path.join(root, 'node_modules/typescript/lib/typescript.js');
    if (!fs.existsSync(compiler) || fs.realpathSync(compiler) !== compiler)
      fault('COMPILER', 'typescript', 'Expected local locked TypeScript');
    const ts = mod.createRequire(import.meta.url)(compiler);
    report.typescript = ts.version;
    if (!lock || lock !== ts.version)
      fault('COMPILER', 'typescript', 'TypeScript version differs from lockfile');
    const result = await analyze(ts, io);
    report.inputs = io.finish();
    Object.assign(report, result);
    report.warnings = report.findings.filter((f) => f.severity === 'warning').length;
    report.errors = report.findings.length - report.warnings;
    report.reviewRequired = !!(report.warnings || report.errors || !report.expected);
    report.status = report.errors ? 'FAIL' : 'PASS';
    exit = report.errors ? 1 : 0;
  } catch (err) {
    report.findings.push({
      ...(err.finding || {
        code: 'INTERNAL',
        file: 'preflight',
        detail: 'Cannot complete analysis. Verify dependencies and checkout.',
      }),
      severity: 'error',
    });
    report.reviewRequired = true;
  }
  if (args.includes('--json')) console.log(JSON.stringify(report));
  else {
    console.log(
      'Fixture preflight',
      report.status,
      report.candidate || 'local / no SHA',
      'Node',
      report.node,
      report.arch,
    );
    if (report.coverage) console.log(report.coverage);
    for (const f of report.findings) console.log(f.severity, f.code, f.file, f.detail);
    console.log(
      'Review required:',
      report.reviewRequired,
      '| No release authorization, typecheck, ERP build or full QA.',
    );
  }
  if (automatic && actions) {
    // Only controlled codes and counts go into workflow annotations.
    for (const finding of report.findings) {
      const level = finding.severity === 'warning' ? 'warning' : 'error';
      console.error('::' + level + ' title=Fixture preflight::' + finding.code + ' (see JSON in build log)');
    }
    console.error(
      'Fixture preflight ' +
        report.status +
        ' | ' +
        (report.coverage?.entrypoints ?? 0) +
        ' entrypoints | ' +
        (report.warnings ?? 0) +
        ' warnings',
    );
  }
  process.exitCode = exit;
}
if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url))
  await main(process.argv.slice(2));
