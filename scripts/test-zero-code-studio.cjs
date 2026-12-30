const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const ts = require("typescript");
const { Miniflare, convertV4MiniflareOptions } = require("miniflare");

// Exercise the production engine against the local Workers D1 binding.
require.extensions[".tsx"] = require.extensions[".ts"] = (mod, filename) => {
  const code = ts.transpileModule(fs.readFileSync(filename, "utf8"), {
    compilerOptions: {
      jsx: ts.JsxEmit.ReactJSX,
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      esModuleInterop: true,
    },
  }).outputText;
  mod._compile(code, filename);
};
const root = path.resolve(__dirname, "..");
const engine = require("../app/services/zeroCodeEngine.server.ts");
const form = (fields) => {
  const f = new FormData();
  for (const [k, v] of Object.entries(fields)) f.set(k, String(v));
  return f;
};
async function run() {
  const mf = new Miniflare(
    convertV4MiniflareOptions({
      name: "studio-test",
      modules: true,
      compatibilityDate: "2025-09-01",
      script: "export default {fetch(){return new Response()}}",
      d1Databases: ["DB"],
    }),
  );
  try {
    const db = await mf.getD1Database("DB");
    const migration = fs.readFileSync(
      path.join(root, "migrations/0102_zero_code_master_studio.sql"),
      "utf8",
    );
    const statements = migration
      .split(/;\r?\n(?=(?:\s*(?:--[^\n]+\n\s*)*(?:CREATE|INSERT)\b)|\s*$)/)
      .filter((s) => s.trim())
      .map((s) => db.prepare(s));
    for (let n = 0; n < 2; n++)
      for (let i = 0; i < statements.length; i += 12)
        await db.batch(statements.slice(i, i + 12));
    await db.exec("CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT);");
    const env = { DB: db, PAYMENT_POLICY_MODE: "owner_standalone" };
    const [a] = await Promise.all([
      engine.openStudio(env),
      engine.openStudio(env),
    ]);
    const state = await engine.studioState(a);
    assert.ok(state.items.filter((i) => i.kind === "text").length > 4000);
    assert.ok(
      state.items.some((i) => i.spec.route === "settings-nocode-studio"),
    );
    const change = (store, revision, values) =>
      engine.mutateStudio(store, 7, form({ revision, ...values }));
    const groups = state.items.filter(
      (i) => i.kind === "menu" && i.scope === "",
    );
    await change(a, 0, { kind: "menu", op: "down", id: groups[0].id });
    const after = (await engine.studioState(a)).items;
    assert.equal(
      after.find((i) => i.id === groups[0].id).sort_order,
      groups[1].sort_order,
    );
    assert.equal(
      after.find((i) => i.id === groups[1].id).sort_order,
      groups[0].sort_order,
    );
    await assert.rejects(
      change(a, 0, { kind: "menu", op: "up", id: groups[0].id }),
      (e) => e.status === 409,
    );
    await change(a, 1, {
      kind: "menu",
      op: "save",
      scope: groups[0].id,
      route: "",
      en: "Options",
      bn: "অপশন",
    });
    const option = (await engine.studioState(a)).items.find(
      (i) => i.en === "Options",
    );
    await change(a, 2, {
      kind: "menu",
      op: "save",
      scope: option.id,
      route: "dashboard",
      en: "Summary",
      bn: "সারাংশ",
    });
    await change(a, 3, { kind: "menu", op: "toggle", id: option.id });
    const tree = require("../app/lib/ui-catalog.ts").defaultMenu();
    const projected = engine.studioMenu(
      (await engine.studioState(a, true)).items,
      tree,
    );
    assert.ok(!JSON.stringify(projected).includes(option.id));
    await change(a, 4, {
      kind: "field",
      op: "save",
      en: "Road",
      bn: "সড়ক",
      type: "number",
      scope: "customer",
      order: "3",
      required: "on",
    });
    const allState=await engine.studioState(a,true), presentation=await engine.studioState(a,true,"presentation");
    assert.ok(allState.items.some(i=>i.kind==="field"&&i.en==="Road"));
    assert.deepEqual(presentation.items,allState.items.filter(i=>i.kind!=="field"));
    assert.equal(presentation.revision,allState.revision);
    assert.equal(presentation.appearanceRevision,allState.appearanceRevision);
    assert.deepEqual(engine.dictionary(presentation.items),engine.dictionary(allState.items));
    assert.deepEqual(engine.studioMenu(presentation.items,tree),engine.studioMenu(allState.items,tree));
    const appearance=require("../app/lib/erp-appearance.ts");
    const palette={...appearance.emptyAppearance,revision:"fixture-presentation",studio:{...appearance.DEFAULT_APPEARANCE_CONFIG,primary:"#004466",accent:"#883388"}};
    await db.prepare("INSERT INTO settings(key,value) VALUES(?,?)").bind(appearance.appearanceKey,JSON.stringify(palette)).run();
    const batchSizes=[];
    const measured={...a,db:{prepare:q=>db.prepare(q),batch:rows=>{batchSizes.push(rows.length);return db.batch(rows)}}};
    const standard=await engine.studioState(measured,true,"presentation");
    const reused=await engine.studioState(measured,true,"presentation",palette);
    assert.deepEqual(batchSizes,[3,2],"One redundant appearance statement removed");
    assert.deepEqual(reused,standard,"Exact validated request-local appearance preserves theme and revision");
    const full=await engine.studioState(measured,true,"all",null);
    assert.equal(batchSizes.at(-1),3,"Explicit full Studio always reads authoritative current setting");
    assert.equal(full.appearanceRevision,palette.revision);
    await db.prepare("DELETE FROM settings WHERE key=?").bind(appearance.appearanceKey).run();
    console.log("PASS Studio presentation snapshot: 3→2 D1 statements, same theme/revision, full editor reads current state");

    let view = await engine.readFields(a, "customer");
    const field = view.fields[0].id,
      owner = { sql: "SELECT ?", args: [11] };
    await assert.rejects(engine.metadataWrite(a, "customer", 7, {}, owner));
    await assert.rejects(
      engine.metadataWrite(a, "customer", 7, { [field]: "NaN" }, owner),
    );
    await db.batch(
      await engine.metadataWrite(a, "customer", 7, { [field]: "42" }, owner),
    );
    view = await engine.readFields(a, "customer", 11);
    assert.equal(view.values[field], 42);
    const patch = {
      _schema: view.schema,
      _version: view.version,
      [field]: "43",
    };
    const writes = await engine.metadataWrite(
      a,
      "customer",
      7,
      patch,
      owner,
      11,
    );
    await db.batch(writes);
    await assert.rejects(db.batch(writes), /studio_conflict/);
    await change(a, 5, { kind: "field", op: "toggle", id: field });
    const off = await engine.readFields(a, "customer", 11);
    assert.deepEqual(off.fields, []);
    assert.deepEqual(off.values, {});
    await assert.rejects(
      engine.metadataWrite(a, "customer", 7, patch, owner, 11),
    );
    await change(a, 6, { kind: "field", op: "toggle", id: field });
    assert.equal(
      (await engine.readFields(a, "customer", 11)).values[field],
      43,
    );
    await db
      .prepare("INSERT INTO studio_tenant(tenant_id) VALUES(?)")
      .bind("second")
      .run();
    const b = { db, tenant: "second" };
    assert.deepEqual((await engine.readFields(b, "customer", 11)).values, {});
    await assert.rejects(
      change(b, 0, { kind: "field", op: "toggle", id: field }),
    );
    await change(a, 7, {
      kind: "card",
      op: "save",
      type: "graph",
      source: "dues",
      width: "full",
      en: "Dues",
      bn: "বকেয়া",
    });
    await change(a, 8, {
      kind: "theme",
      id: "appearance",
      op: "save",
      primary: "#001122",
      secondary: "#223344",
      font: "#102030",
      sidebar: "#405060",
      radius: "pill",
      compact: "on",
    });
    const appearanceRevision = (await engine.studioState(a)).appearanceRevision;
    await assert.rejects(
      change(a, 9, {
        kind: "theme",
        id: "appearance",
        op: "reset",
        appearanceRevision: "stale",
      }),
    );
    await change(a, 9, {
      kind: "theme",
      id: "appearance",
      op: "reset",
      appearanceRevision,
    });
    await change(a, 10, {
      kind: "text",
      id: "studio.save",
      op: "save",
      en: "Publish",
      bn: "প্রকাশ",
    });
    const final = await engine.studioState(a);
    assert.equal(final.revision, 11);
    assert.equal(engine.dictionary(final.items)["studio.save"].en, "Publish");
    assert.equal(
      final.items.find((i) => i.kind === "theme").spec.primary,
      "#0088CC",
    );
    assert.ok(
      final.items.some(
        (i) =>
          i.kind === "card" &&
          i.spec.type === "graph" &&
          i.spec.width === "full",
      ),
    );
    assert.equal(
      await db
        .prepare("SELECT count(*) n FROM studio_change WHERE tenant_id=?")
        .bind(a.tenant)
        .first("n"),
      11,
    );
    const inspectorSql = fs.readFileSync(
      path.join(root, "migrations/2026-12-13-zero-code-page-inspector.sql"),
      "utf8",
    );
    const inspectorStatements = inspectorSql
      .split(/;\r?\n(?=(?:\s*(?:--[^\n]+\n\s*)*(?:CREATE|INSERT)\b)|\s*$)/)
      .filter((s) => s.trim())
      .map((s) => db.prepare(s));
    for (let j = 0; j < 2; j++)
      for (let i = 0; i < inspectorStatements.length; i += 10)
        await db.batch(inspectorStatements.slice(i, i + 10));
    const allTools=await engine.nativeTools(db), pageTools=await engine.nativeTools(db,"/billing/list");
    assert.ok(pageTools.length>0);
    assert.deepEqual(pageTools,allTools.filter(tool=>tool.href==="/billing/list"));
    assert.deepEqual(await engine.nativeTools(db,"/not-a-known-tool"),[]);
    const inspectorPageRows=(await db.prepare("SELECT id,en,bn FROM studio_default WHERE kind='inspector_page' ORDER BY en,id").all()).results;
    const oldRootBytes=Buffer.byteLength(JSON.stringify({studioPages:inspectorPageRows,studioTools:allTools}));
    const newRootBytes=Buffer.byteLength(JSON.stringify({studioAvailable:true,studioTools:[]}));
    console.log("PASS actual isolated D1 presentation/custom field separation; "+allState.items.length+"→"+presentation.items.length+" rows, editor catalog payload "+oldRootBytes+"→"+newRootBytes+" bytes (fixture; not live latency), "+inspectorPageRows.length+" pages / "+allTools.length+" tools.");
    const inspected = await engine.inspectorPage(a, "/billing");
    assert.equal(inspected.config.entity, "billing");
    assert.ok(
      inspected.catalog.some((p) => p.id === "/customers/:customerId/edit"),
    );
    await change(a, 11, {
      kind: "column",
      op: "visibility",
      page: "/billing",
      id: "amount",
      enabled: "0",
    });
    assert.deepEqual(await engine.pageColumns(a, "/billing"), ["amount"]);
    assert.deepEqual(await engine.pageColumns(b, "/billing"), []);
    assert.deepEqual(await engine.pageColumns(a, "/customers"), []);
    assert.equal(
      (await engine.readFields(a, "customer", 11)).values[field],
      43,
    );
    await assert.rejects(
      change(a, 12, {
        kind: "column",
        op: "visibility",
        page: "/billing",
        id: "invalid",
        enabled: "0",
      }),
    );
    await change(a, 12, {
      kind: "column",
      op: "visibility",
      page: "/billing",
      id: "amount",
      enabled: "1",
    });
    assert.deepEqual(await engine.pageColumns(a, "/billing"), []);
    const {
      StudioTable,
      StudioGridContext,
    } = require("../app/components/StudioTable.tsx");
    const { UiLanguageContext } = require("../app/lib/ui-language-context.ts");
    const { createElement: h } = require("react"),
      { renderToStaticMarkup } = require("react-dom/server");
    let revision = 13;
    for (const page of [
      "/network/devices",
      "/modules/reports",
      "/pop/list",
      "/modules/hrm-attendance-history",
    ]) {
      const grid = await engine.pageGrid(a, page);
      assert.ok(grid?.columns.length, page);
      const chosen = grid.columns[0];
      await change(a, revision++, {
        kind: "column",
        op: "visibility",
        page,
        id: chosen.id,
        enabled: "0",
      });
      const fresh = await engine.pageGrid(a, page);
      const sameTable = fresh.columns.filter((c) => c.table === chosen.table);
      const keys = sameTable.slice(0, 2).map((c) => c.key);
      const render = (model) =>
        renderToStaticMarkup(
          h(
            UiLanguageContext.Provider,
            { value: "en" },
            h(
              StudioGridContext.Provider,
              { value: model },
              h(
                StudioTable,
                { tableId: chosen.table, columnKeys: keys },
                h(
                  "thead",
                  {},
                  h("tr", {}, ...keys.map((k) => h("th", { key: k }, k))),
                ),
                h(
                  "tbody",
                  {},
                  h(
                    "tr",
                    {},
                    h("td", {}, "hidden-row-value"),
                    h("td", {}, "visible-row-value"),
                  ),
                  h("tr", {}, h("td", { colSpan: 2 }, "empty-state")),
                ),
              ),
            ),
          ),
        );
      const html = render(fresh);
      assert.ok(!html.includes("hidden-row-value"), page);
      assert.ok(
        html.includes("visible-row-value") && html.includes('colSpan="1"'),
        page,
      );
      assert.equal((html.match(/<th>/g) || []).length, 1);
      assert.ok(
        render(await engine.pageGrid(b, page)).includes("hidden-row-value"),
      );
      await change(a, revision++, {
        kind: "column",
        op: "visibility",
        page,
        id: chosen.id,
        enabled: "1",
      });
      assert.ok(
        render(await engine.pageGrid(a, page)).includes("hidden-row-value"),
      );
    }
    console.log(
      "PASS SSR column headings, values, empty row spans, tenant isolation and re-enabling across network, POP, reports and HR.",
    );
    console.log(
      "PASS Inspector adoption on existing tenant, page catalog, page/tenant column isolation, stale editor guard and record preservation.",
    );
    console.log(
      "PASS local D1: repeatable migration, concurrent seed, bilingual menus, nested OFF, adjacent swap, conflicting publication, numeric/required validation, hidden metadata retention, stale record guard, tenant isolation, graph width, reset, dictionary and audit.",
    );
  } finally {
    await mf.dispose();
  }
}
run().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
