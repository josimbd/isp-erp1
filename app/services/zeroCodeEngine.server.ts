import { readShellItems, writeShellItems } from "../lib/shell-item-cache.server";
import {archiveGuard,assertEmpty,dependencies} from "../lib/studio-dependencies.server";
import {
  appearanceKey,
  validAppearance,
  DEFAULT_APPEARANCE_CONFIG,
  emptyAppearance,
  storeConnectionAppearance,
  hydrateConnectionAppearance,
  type Appearance,
} from "../lib/erp-appearance";
import { defaultMenu, destinations } from "../lib/ui-catalog";
import { branchSuiteMenu, networkMenu, menuNodes } from "../lib/sidebar-menu";
import { sidebarTenant } from "../lib/sidebar-store.server";
import type { PaymentPolicyEnv } from "../lib/payment-tenant-policy.server";
import type { UiNavItem, UiLabel } from "../lib/ui-types";

export type Kind = "menu" | "card" | "field" | "theme" | "text";
export type Entity = "customer" | "billing" | "network" | "inventory";
export type Spec = {
  route?: string;
  icon?: string;
  original?: boolean;
  type?: string;
  source?: string;
  width?: string;
  required?: boolean;
  options?: string[];
  primary?: string;
  secondary?: string;
  sidebar?: string;
  font?: string;
  radius?: string;
  compact?: boolean;
};
export type Item = UiLabel & {
  kind: Kind;
  id: string;
  scope: string;
  sort_order: number;
  enabled: number;
  archived: number;
  revision: number;
  spec: Spec;
};
type Row = Omit<Item, "spec"> & { spec: string };
export type Store = { db: D1Database; tenant: string };
const columns = "kind,id,scope,sort_order,enabled,archived,en,bn,spec,revision";
const decode = (row: Row): Item => ({ ...row, spec: JSON.parse(row.spec) });
const selectItems = `SELECT ${columns} FROM studio_item WHERE tenant_id=?`;
export class StudioError extends Error {
  readonly key: "invalid" | "conflict";
  readonly status: number;
  constructor(key: "invalid" | "conflict", status = 400) {
    super("studio." + key);
    this.key = key;
    this.status = status;
  }
}
function invalid(): never {
  throw new StudioError("invalid");
}
function conflict(): never {
  throw new StudioError("conflict", 409);
}
const entities = ["customer", "billing", "network", "inventory"];
function integer(value: string, min = 0) {
  if (
    !/^-?\d+$/.test(value) ||
    !Number.isSafeInteger(Number(value)) ||
    Number(value) < min
  )
    invalid();
  return Number(value);
}
function flatten(items: UiNavItem[], scope = ""): object[] {
  return items.flatMap((n, i) => [
    {
      id: n.key,
      scope,
      en: n.label.en,
      bn: n.label.bn,
      sort: i,
      enabled: Number(n.visible),
      spec: { route: n.routeKey || "", icon: n.icon, original: true },
    },
    ...flatten(n.children, n.key),
  ]);
}
export async function openStudio(env: PaymentPolicyEnv): Promise<Store> {
  const db = env.DB,
    tenant = await sidebarTenant(env);
  if (
    !(await db
      .prepare("SELECT 1 FROM studio_tenant WHERE tenant_id=?")
      .bind(tenant)
      .first())
  ) {
    const { published } = await import("../lib/ui-settings.server");
    const { config } = await published(db, undefined, tenant);
    const saved = await db
      .prepare("SELECT value FROM settings WHERE key=?")
      .bind(appearanceKey)
      .first<string>("value");
    let inherited: Spec = {};
    if (saved) {
      const value: unknown = JSON.parse(saved);
      if (validAppearance(value) && value.studio)
        inherited = {
          primary: value.studio.primary,
          secondary: value.studio.accent,
          font: value.studio.text,
        };
    }
    const defaults = defaultMenu();
    const menus = networkMenu(
      branchSuiteMenu(config.navigation.items.length ? config.navigation.items : defaults, defaults),
      defaults,
    );
    // Seed and claim together. Only the first initializer may install the templates.
    const insertMenus =
      db.prepare(`INSERT OR IGNORE INTO studio_item(tenant_id,kind,id,scope,en,bn,sort_order,enabled,spec)
      SELECT ?,'menu',v->>'id',v->>'scope',v->>'en',v->>'bn',v->>'sort',v->>'enabled',v->'spec'
      FROM (SELECT value v FROM json_each(?)) WHERE changes()>0`);
    await db.batch([
      db
        .prepare("INSERT OR IGNORE INTO studio_tenant(tenant_id) VALUES(?)")
        .bind(tenant),
      insertMenus.bind(tenant, JSON.stringify(flatten(menus))),
      db
        .prepare(
          `INSERT OR IGNORE INTO studio_item(tenant_id,kind,id,en,bn,spec,sort_order)
        SELECT ?,kind,id,en,bn,CASE WHEN kind='theme' THEN json_patch(spec,?) ELSE spec END,sort_order FROM studio_default WHERE changes()>0 AND kind IN ('menu','card','field','theme','text')`,
        )
        .bind(tenant, JSON.stringify(inherited)),
    ]);
  }
  return { db, tenant };
}
export async function studioState(
  { db, tenant }: Store,
  includeArchived = false,
  view: "all" | "presentation" = "all",
  knownAppearance?: Appearance | null,
  cacheOrigin?: string,
) {
  const readAppearance = view !== "presentation" || knownAppearance === undefined;
  const revisionRead = () => db
    .prepare("SELECT revision FROM studio_tenant WHERE tenant_id=?")
    .bind(tenant);
  // Page loads only: the editor always reads the database.
  const origin = view === "presentation" && includeArchived && !readAppearance ? cacheOrigin : undefined;
  if (origin) {
    const [stored, live] = await Promise.all([
      readShellItems(origin, tenant),
      revisionRead().first<{ revision: number }>(),
    ]);
    if (stored && live && stored.revision === Number(live.revision))
      return presentState(stored.revision, stored.rows as Row[], knownAppearance);
  }
  const [r, items, appearance] = await db.batch([
    revisionRead(),
    db
      .prepare(
        selectItems +
          (view === "presentation" ? " AND kind IN ('menu','card','theme','text')" : "") +
          (includeArchived ? "" : " AND archived=0") +
          " ORDER BY kind,scope,sort_order,id",
      )
      .bind(tenant),
    ...(readAppearance ? [db.prepare("SELECT value FROM settings WHERE key=?").bind(appearanceKey)] : []),
  ]);
  const entry = appearance?.results[0] as { value: string } | undefined;
  const canonical = readAppearance ? (entry ? JSON.parse(entry.value) : null) : knownAppearance;
  const revision = Number((r.results[0] as { revision: number }).revision);
  // Both values come from one batch, so the rows belong to this revision.
  if (origin) await writeShellItems(origin, tenant, { revision, rows: items.results });
  return presentState(revision, items.results as Row[], canonical);
}
function presentState(revision: number, stored: Row[], canonical: any) {
  const rows = stored.map(decode);
  const theme = rows.find((i) => i.kind === "theme");
  if (theme && canonical && validAppearance(canonical) && canonical.studio) {
    theme.spec = {
      ...theme.spec,
      primary: canonical.studio.primary,
      secondary: canonical.studio.accent,
      font: canonical.studio.text,
    };
  }
  return {
    revision,
    items: rows,
    appearanceRevision: String(canonical?.revision ?? ""),
  };
}
export function dictionary(items: Item[]): Record<string, UiLabel> {
  return Object.fromEntries(
    items
      .filter((row) => row.kind === "text")
      .map((row) => [row.id, { en: row.en, bn: row.bn }]),
  );
}

// Project onto the existing authorized tree. A shortcut may only target a route
// that survived the original branch, role, feature and ancestor checks.
export function studioMenu(
  rows: Item[],
  authorized: UiNavItem[],
  includeCustom = true,
): UiNavItem[] {
  const original = new Map(menuNodes(authorized).map((n) => [n.key, n]));

  const groups = new Map<string, Item[]>();
  const known = new Set<string>();
  for (const row of rows.filter((r) => r.kind === "menu")) {
    known.add(row.id);
    const group = groups.get(row.scope) ?? [];
    group.push(row);
    groups.set(row.scope, group);
  }
  function visit(scope: string): UiNavItem[] {
    const children = (groups.get(scope) ?? []).flatMap((row) => {
      const old = original.get(row.id);
      if (
        row.archived ||
        (row.revision === 0 && old ? !old.visible : !row.enabled) ||
        (row.spec.original ? !old : !includeCustom)
      )
        return [];
      const route = row.spec.original ? old!.routeKey : row.spec.route || null;
      const routeKey = route;
      const children = visit(row.id);
      return routeKey || children.length
        ? [
            {
              key: row.id,
              label:
                row.revision === 0 && old
                  ? old.label
                  : { en: row.en, bn: row.bn },
              icon: old?.icon || "menu",
              routeKey,
              visible: true,
              children,
            },
          ]
        : [];
    });
    // Retain destinations published after adoption, under their original parent.
    const newer = (scope ? original.get(scope)?.children : authorized) ?? [];
    return [...children, ...newer.filter((n) => !known.has(n.key))];
  }
  return visit("");
}
export async function mutateStudio(
  store: Store,
  actor: number,
  form: FormData,
) {
  const { db, tenant } = store;
  const value = (name: string) => {
    const s = form.get(name);
    return typeof s === "string" ? s.trim() : "";
  };
  const base = integer(value("revision"));
  if (value("kind") === "column")
    return setPageColumn(
      store,
      actor,
      base,
      value("page"),
      value("id"),
      value("op"),
      value("enabled"),
    );
  const kind = value("kind") as Kind,
    op = value("op");
  if (
    !["menu", "card", "field", "theme", "text"].includes(kind) ||
    !["save", "toggle", "up", "down", "archive", "check", "reset"].includes(op)
  )
    invalid();
  if(op==="reset"&&kind!=="theme"){
    if(!["menu","card","field"].includes(kind)||value("id")||
      (kind==="field"&&!entities.includes(value("scope"))))invalid();
    const scope=kind==="field"?value("scope"):"";
    const templates=kind==="menu"?JSON.stringify(flatten(defaultMenu())):"[]";
    // Never delete definitions or values. Keep the parent, destination and
    // account bindings. Hide local additions until explicitly shown again.
    const reset=db.prepare(`WITH template AS MATERIALIZED (
      SELECT id,en,bn,sort_order,1 AS enabled,spec FROM studio_default WHERE kind=? AND kind<>'menu'
      UNION ALL SELECT value->>'id',value->>'en',value->>'bn',value->>'sort',value->>'enabled',NULL FROM json_each(?)
     )
     UPDATE studio_item AS i SET
       enabled=coalesce((SELECT enabled FROM template WHERE id=i.id),0),
       en=coalesce((SELECT en FROM template WHERE id=i.id),en),
       bn=coalesce((SELECT bn FROM template WHERE id=i.id),bn),
       sort_order=coalesce((SELECT sort_order FROM template WHERE id=i.id),sort_order),
       spec=CASE WHEN kind='card' THEN coalesce((SELECT spec FROM template WHERE id=i.id),spec) ELSE spec END,
       revision=? WHERE tenant_id=? AND archived=0 AND kind=? AND (kind<>'field' OR scope=?)`)
      .bind(kind,templates,base+1,tenant,kind,scope);
    try{
      await db.batch([db.prepare("INSERT INTO studio_change(tenant_id,revision,actor_id,operation,item_kind,item_id) VALUES(?,?,?,'reset',?,?)")
       .bind(tenant,base+1,actor,kind,scope||kind),reset]);
    }catch(error){if(String(error).includes("studio_conflict"))conflict();throw error;}
    return;
  }
  const id = value("id") || crypto.randomUUID();
  const oldRow = await db
    .prepare(selectItems + " AND kind=? AND id=? AND archived=0")
    .bind(tenant, kind, id)
    .first<Row>();
  const old = oldRow ? decode(oldRow) : null;
  if (value("id") && !old) conflict();
  if (!old && (op !== "save" || !["menu", "card", "field"].includes(kind)))
    invalid();
  if (
    ["text", "theme"].includes(kind) &&
    op !== "save" &&
    !(op === "reset" && kind === "theme")
  )
    invalid();
  let guard:Awaited<ReturnType<typeof dependencies>>|undefined;
  const statements = [
    db
      .prepare(
        "INSERT INTO studio_change(tenant_id,revision,actor_id,operation,item_kind,item_id) VALUES(?,?,?,?,?,?)",
      )
      .bind(tenant, base + 1, actor, op, kind, id),
  ];
  const where = " WHERE tenant_id=? AND kind=? AND id=? AND archived=0";
  const update = (clause: string, ...args: (number | string)[]) =>
    db
      .prepare("UPDATE studio_item SET " + clause + ",revision=?" + where)
      .bind(...args, base + 1, tenant, kind, id);
  if (op === "up" || op === "down") {
    if (!old || (kind === "field" && old.scope === "")) invalid();
    const step = op === "up" ? "<" : ">",
      order = op === "up" ? "DESC" : "ASC";
    const neighbor = await db
      .prepare(
        `SELECT id,sort_order FROM studio_item WHERE tenant_id=? AND kind=? AND scope=? AND archived=0
      AND (sort_order,id) ${step} (?,?) ORDER BY sort_order ${order},id ${order} LIMIT 1`,
      )
      .bind(tenant, kind, old.scope, old.sort_order, id)
      .first<{ id: string; sort_order: number }>();
    if (!neighbor) conflict();
    if (neighbor.sort_order !== old.sort_order) {
      statements.push(
        db
          .prepare(
            `UPDATE studio_item SET sort_order=CASE id WHEN ? THEN ? ELSE ? END, revision=?
        WHERE tenant_id=? AND kind=? AND scope=? AND id IN (?,?)`,
          )
          .bind(
            id,
            neighbor.sort_order,
            old.sort_order,
            base + 1,
            tenant,
            kind,
            old.scope,
            id,
            neighbor.id,
          ),
      );
    } else {
      // Normalize a tied field order inside the same guarded transaction.
      statements.push(
        db
          .prepare(
            `WITH ranks AS MATERIALIZED (SELECT id,row_number() OVER(ORDER BY sort_order,id) AS pos
      FROM studio_item WHERE tenant_id=? AND kind=? AND scope=? AND archived=0)
      UPDATE studio_item SET sort_order=(SELECT pos FROM ranks WHERE ranks.id=CASE studio_item.id WHEN ? THEN ? WHEN ? THEN ? ELSE studio_item.id END),
      revision=? WHERE tenant_id=? AND kind=? AND scope=? AND archived=0`,
          )
          .bind(
            tenant,
            kind,
            old.scope,
            id,
            neighbor.id,
            neighbor.id,
            id,
            base + 1,
            tenant,
            kind,
            old.scope,
          ),
      );
    }
  } else if (op === "toggle") statements.push(update("enabled=1-enabled"));
  else if (op === "archive" || op === "check") {
    if(!old)conflict();
    guard=await dependencies(store,old);
    await assertEmpty(store,guard,kind==="field");
    if(op==="check")return;
    statements[0]=archiveGuard(store,guard,old,actor,base+1);
    statements.push(update("archived=1,enabled=0"));
  } else if (op === "reset") {
    statements.push(
      update(
        "spec=(SELECT spec FROM studio_default WHERE kind='theme' AND id=?)",
        id,
      ),
    );
  } else if (kind === "theme") {
    const spec: Spec = {};
    for (const key of ["primary", "secondary", "sidebar", "font"] as const) {
      const color = value(key);
      if (!/^#[\da-f]{6}$/i.test(color)) invalid();
      spec[key] = color;
    }
    spec.radius = value("radius");
    if (!["sharp", "rounded", "pill"].includes(spec.radius)) invalid();
    spec.compact = value("compact") === "on";
    statements.push(update("spec=?", JSON.stringify(spec)));
  } else {
    const en = value("en"),
      bn = value("bn");
    if (
      !en ||
      !bn ||
      Math.max(en.length, bn.length) > (kind === "text" ? 4000 : 160)
    )
      invalid();
    let scope = old?.scope ?? "",
      spec: Spec = { ...old?.spec };
    if (kind === "menu" && !old) {
      scope = value("scope");
      if (
        scope &&
        !(await db
          .prepare(selectItems + " AND kind='menu' AND id=? AND archived=0")
          .bind(tenant, scope)
          .first())
      )
        invalid();
      const route = value("route");
      if (route && !Object.hasOwn(destinations, route)) invalid();
      spec = { route, original: false };
    }
    if (kind === "card") {
      const width = value("width");
      if (
        !["one", "two", "full"].includes(width) &&
        !(width === "native" && old?.spec.type === "builtin")
      )
        invalid();
      if (old?.spec.type !== "builtin") {
        const type = value("type"),
          source = value("source");
        if (
          !["kpi", "graph"].includes(type) ||
          !(
            type === "graph"
              ? ["collections", "dues"]
              : ["active", "collections", "dues"]
          ).includes(source)
        )
          invalid();
        spec = { type, source };
      }
      spec.width = width;
    }
    if (kind === "field") {
      scope = old?.scope || value("scope");
      if (!entities.includes(scope)) invalid();
      const type = old?.spec.type || value("type");
      if (!["shortText", "number", "dropdown", "date", "photo"].includes(type))
        invalid();
      const options =
        type === "dropdown"
          ? [
              ...new Set(
                value("options")
                  .split(/\r?\n/)
                  .map((s) => s.trim())
                  .filter(Boolean),
              ),
            ]
          : [];
      if (
        type === "dropdown" &&
        (!options.length ||
          options.length > 100 ||
          options.some((s) => s.length > 120))
      )
        invalid();
      spec = { type, required: value("required") === "on", options };
    }
    // A save that removes a binding has the same race window as archive.
    if(old&&((kind==="card"&&old.spec.source!==spec.source)||
       (kind==="field"&&old.spec.type==="dropdown"&&old.spec.options?.some(o=>!spec.options?.includes(o))))){
      guard=await dependencies(store,old,spec.options);
      await assertEmpty(store,guard,false);
      statements[0]=archiveGuard(store,guard,old,actor,base+1,"save");
    }
    let sort = old?.sort_order;
    if (kind === "field") sort = integer(value("order"), -1000000000);
    if (old)
      statements.push(
        update(
          "en=?,bn=?,spec=?,sort_order=?",
          en,
          bn,
          JSON.stringify(spec),
          sort ?? 0,
        ),
      );
    else
      statements.push(
        db
          .prepare(
            `INSERT INTO studio_item(tenant_id,kind,id,scope,en,bn,spec,sort_order,revision)
      SELECT ?,?,?,?,?,?,?,COALESCE(?,MAX(sort_order)+1,0),? FROM studio_item WHERE tenant_id=? AND kind=? AND scope=?`,
          )
          .bind(
            tenant,
            kind,
            id,
            scope,
            en,
            bn,
            JSON.stringify(spec),
            sort ?? null,
            base + 1,
            tenant,
            kind,
            scope,
          ),
      );
  }
  if (kind === "theme") {
    const current = await db
      .prepare("SELECT value FROM settings WHERE key=?")
      .bind(appearanceKey)
      .first<string>("value");
    const canonical = current ? JSON.parse(current) : emptyAppearance;
    if (
      !validAppearance(canonical) ||
      canonical.revision !== value("appearanceRevision")
    )
      conflict();
    const saved = hydrateConnectionAppearance(canonical);
    const colors =
      op === "reset"
        ? DEFAULT_APPEARANCE_CONFIG
        : {
            primary: value("primary"),
            accent: value("secondary"),
            text: value("font"),
          };
    const appearance = storeConnectionAppearance({
      ...saved,
      revision: crypto.randomUUID(),
      studio: {
        ...(saved.studio ?? DEFAULT_APPEARANCE_CONFIG),
        primary: colors.primary,
        accent: colors.accent,
        text: colors.text,
      },
    });
    // If the existing Appearance Studio published concurrently, reject the entire batch.
    statements[0] = db
      .prepare(
        `INSERT INTO studio_change(tenant_id,revision,actor_id,operation,item_kind,item_id)
      VALUES(?,CASE WHEN (SELECT value FROM settings WHERE key=?) IS ? THEN ? ELSE -1 END,?,?,?,?)`,
      )
      .bind(tenant, appearanceKey, current, base + 1, actor, op, kind, id);
    statements.push(
      db
        .prepare(
          "INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
        )
        .bind(appearanceKey, JSON.stringify(appearance)),
    );
  }
  try {
    await db.batch(statements);
  } catch (error) {
    if (String(error).includes("studio_conflict")) {
      if(guard)await assertEmpty(store,guard,op==="archive"&&kind==="field");
      conflict();
    }
    throw error;
  }
}

export type FieldView = {
  fields: Item[];
  values: Record<string, string | number>;
  version: number;
  schema: number;
};
export async function readFields(
  { db, tenant }: Store,
  entity: Entity,
  record?: number,
): Promise<FieldView> {
  const [defs, meta] = await db.batch([
    db
      .prepare(
        selectItems + " AND kind='field' AND scope=? ORDER BY sort_order,id",
      )
      .bind(tenant, entity),
    db
      .prepare(
        "SELECT metadata,version FROM studio_metadata WHERE tenant_id=? AND entity=? AND record_id=?",
      )
      .bind(tenant, entity, record ?? 0),
  ]);
  const rows = (defs.results as Row[]).map(decode),
    fields = rows.filter((r) => r.enabled && !r.archived);
  const raw = meta.results[0] as
      { metadata: string; version: number } | undefined,
    saved = raw ? JSON.parse(String(raw.metadata)) : {};
  return {
    fields,
    values: Object.fromEntries(
      fields
        .filter((f) => Object.hasOwn(saved, f.id))
        .map((f) => [f.id, saved[f.id]]),
    ),
    schema: rows.reduce((max, r) => Math.max(max, r.revision), 0),
    version: Number(raw?.version ?? 0),
  };
}
export function studioFormData(data: FormData) {
  const result: Record<string, string> = Object.create(null);
  for (const [key, v] of data)
    if (key.startsWith("studio.")) {
      if (typeof v !== "string" || Object.hasOwn(result, key.slice(7)))
        invalid();
      result[key.slice(7)] = v;
    }
  return result;
}
function photoValue(s: string) {
  if (s.length > 131120) invalid();
  const match =
    /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/]+={0,2})$/.exec(s);
  if (!match) invalid();
  let bytes: string;
  try {
    bytes = atob(match[2]);
  } catch {
    invalid();
  }
  if (
    bytes.length > 98304 ||
    !(match[1] === "png"
      ? bytes.startsWith("\x89PNG\r\n\x1a\n")
      : match[1] === "jpeg"
        ? bytes.startsWith("\xff\xd8\xff")
        : bytes.startsWith("RIFF") && bytes.slice(8, 12) === "WEBP")
  )
    invalid();
  return s;
}
// Call after the ordinary route has authorized the owner record. SQL for owner
// selection is supplied by the integration, never accepted from HTTP.
export async function metadataWrite(
  store: Store,
  entity: Entity,
  actor: number,
  input: unknown,
  owner: { sql: string; args: (string | number)[] },
  record?: number,
) {
  const view = await readFields(store, entity, record);
  const data = input ?? {};
  if (typeof data !== "object" || Array.isArray(data)) invalid();
  const values = data as Record<string, unknown>;
  const keys = new Set([
    "_schema",
    "_version",
    ...view.fields.map((f) => f.id),
  ]);
  if (Object.keys(values).some((key) => !keys.has(key))) conflict();
  if (!view.fields.length && !Object.keys(values).length) return [];
  if (
    String(view.schema) !== String(values._schema ?? view.schema) ||
    String(view.version) !== String(values._version ?? view.version)
  )
    conflict();
  if (record && view.fields.length && values._version === undefined) conflict();
  const patch: Record<string, string | number | null> = Object.create(null);
  for (const f of view.fields) {
    if (!Object.hasOwn(values, f.id)) {
      if (f.spec.required && !Object.hasOwn(view.values, f.id)) invalid();
      continue;
    }
    const raw = values[f.id];
    if (typeof raw !== "string") invalid();
    const v = raw.trim();
    if (!v) {
      if (f.spec.required) invalid();
      patch[f.id] = null;
      continue;
    }
    if (f.spec.type === "photo") {
      patch[f.id] = photoValue(v);
      continue;
    }
    if (v.length > 4000) invalid();
    if (
      f.spec.type === "date" &&
      (!/^\d{4}-\d{2}-\d{2}$/.test(v) ||
        !Number.isFinite(Date.parse(v)) ||
        new Date(v).toISOString().slice(0, 10) !== v)
    )
      invalid();
    if (
      f.spec.type === "dropdown" &&
      !f.spec.options?.includes(v) &&
      view.values[f.id] !== v
    )
      invalid();
    if (
      f.spec.type === "number" &&
      (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(v) ||
        !Number.isFinite(Number(v)))
    )
      invalid();
    patch[f.id] = f.spec.type === "number" ? Number(v) : v;
  }
  const json = JSON.stringify(patch);
  if (new TextEncoder().encode(json).length > 786432) invalid();
  return [
    store.db
      .prepare(
        `WITH owner(id) AS MATERIALIZED (${owner.sql})
    INSERT INTO studio_metadata(tenant_id,entity,record_id,metadata,schema_revision,version,actor_id)
    SELECT ?,?,id,json_patch('{}',?),?,?,? FROM owner WHERE id IS NOT NULL
    ON CONFLICT(tenant_id,entity,record_id) DO UPDATE SET metadata=json_patch(studio_metadata.metadata,?),
    schema_revision=excluded.schema_revision,version=excluded.version,actor_id=excluded.actor_id`,
      )
      .bind(
        ...owner.args,
        store.tenant,
        entity,
        json,
        view.schema,
        view.version + 1,
        actor,
        json,
      ),
  ];
}

type PageColumn = UiLabel & { id: string; word?: string };
type GridColumn = import("../components/StudioTable").GridColumn;
async function gridColumns({ db }: Store, page: string): Promise<GridColumn[]> {
  const spec = await db
    .prepare(
      "SELECT spec FROM studio_default WHERE kind='inspector_grid' AND id=?",
    )
    .bind(page)
    .first<string>("spec");
  return spec ? JSON.parse(spec).columns : [];
}
export async function pageGrid(store: Store, page: string) {
  const columns = await gridColumns(store, page);
  return columns.length
    ? { columns, hidden: await pageColumns(store, page) }
    : null;
}
/** Every registered page grid, so the shell can switch pages without another read. */
export async function pageGrids({ db, tenant }: Store) {
  const [specs, columns] = await db.batch([
    db.prepare(
      "SELECT id,spec FROM studio_default WHERE kind='inspector_grid' ORDER BY id",
    ),
    db
      .prepare(
        "SELECT page_key,column_key FROM erp_page_table_columns WHERE tenant_id=? AND enabled=0",
      )
      .bind(tenant),
  ]);
  const hidden = columns.results as { page_key: string; column_key: string }[];
  const grids: Record<
    string,
    import("../components/StudioTable").PageGrid
  > = {};
  for (const row of specs.results as { id: string; spec: string }[]) {
    const registered: GridColumn[] = JSON.parse(row.spec).columns;
    if (registered.length)
      grids[row.id] = {
        columns: registered,
        hidden: hidden
          .filter((entry) => entry.page_key === row.id)
          .map((entry) => entry.column_key),
      };
  }
  return grids;
}
type PageSpec = {
  entity: Entity | null;
  columns: PageColumn[];
  words: string[];
};
export async function pageColumns({ db, tenant }: Store, page: string) {
  const result = await db
    .prepare(
      "SELECT column_key FROM erp_page_table_columns WHERE tenant_id=? AND page_key=? AND enabled=0",
    )
    .bind(tenant, page)
    .all<{ column_key: string }>();
  return result.results.map((row) => row.column_key);
}
export async function inspectorPage(store: Store, page: string) {
  const { db, tenant } = store;
  const [catalog, selected, extra] = await db.batch([
    db.prepare(
      "SELECT id,en,bn FROM studio_default WHERE kind='inspector_page' ORDER BY en,id",
    ),
    db
      .prepare(
        "SELECT spec FROM studio_default WHERE kind='inspector_page' AND id=?",
      )
      .bind(page),
    db
      .prepare(
        `SELECT 1 FROM studio_default WHERE kind='text'
      AND NOT EXISTS(SELECT 1 FROM studio_item i WHERE i.tenant_id=? AND i.kind='text' AND i.id=studio_default.id) LIMIT 1`,
      )
      .bind(tenant),
  ]);
  if (extra.results.length) {
    // Safe adoption on a tenant initialized before the Inspector migration.
    await db
      .prepare(
        `INSERT OR IGNORE INTO studio_item(tenant_id,kind,id,en,bn)
      SELECT ?,'text',id,en,bn FROM studio_default WHERE kind='text' AND NOT EXISTS (SELECT 1 FROM studio_item i WHERE i.kind='text' AND i.id=studio_default.id AND i.tenant_id=?)`,
      )
      .bind(tenant, tenant)
      .run();
  }
  if (!catalog.results.length)
    return {
      catalog: [] as (UiLabel & { id: string })[],
      config: { entity: null, columns: [], words: [] } as PageSpec,
      page,
      hidden: [] as string[],
    };
  if (!selected.results.length) throw new Response(null, { status: 404 });
  const config = JSON.parse(
    (selected.results[0] as { spec: string }).spec,
  ) as PageSpec;
  const registeredWords = await db
    .prepare(
      "SELECT spec FROM studio_default WHERE kind='inspector_words' AND id=?",
    )
    .bind(page)
    .first<string>("spec");
  if (registeredWords)
    config.words = [
      ...new Set([
        ...config.words,
        ...(JSON.parse(registeredWords) as string[]),
      ]),
    ];
  const grid = await pageGrid(store, page);
  if (grid) {
    config.columns.push(...grid.columns);
    config.words = [
      ...new Set([...config.words, ...grid.columns.map((c) => c.word)]),
    ];
  }
  return {
    catalog: catalog.results as (UiLabel & { id: string })[],
    config,
    page,
    hidden: grid?.hidden ?? (await pageColumns(store, page)),
  };
}
async function setPageColumn(
  store: Store,
  actor: number,
  base: number,
  page: string,
  id: string,
  op: string,
  enabled: string,
) {
  if (op !== "visibility" || !["0", "1"].includes(enabled)) invalid();
  const { db, tenant } = store;
  const allowed = await db
    .prepare(
      `SELECT 1 FROM studio_default d,json_each(d.spec,'$.columns') c
    WHERE d.kind IN ('inspector_page','inspector_grid') AND d.id=? AND json_extract(c.value,'$.id')=?`,
    )
    .bind(page, id)
    .first();
  if (!allowed) invalid();
  try {
    await db.batch([
      db
        .prepare(
          "INSERT INTO studio_change(tenant_id,revision,actor_id,operation,item_kind,item_id) VALUES(?,?,?,'visibility','column',?)",
        )
        .bind(tenant, base + 1, actor, page + "#" + id),
      db
        .prepare(
          `INSERT INTO erp_page_table_columns(tenant_id,page_key,column_key,enabled) VALUES(?,?,?,?)
        ON CONFLICT(tenant_id,page_key,column_key) DO UPDATE SET enabled=excluded.enabled`,
        )
        .bind(tenant, page, id, Number(enabled)),
    ]);
  } catch (error) {
    if (String(error).includes("studio_conflict")) conflict();
    throw error;
  }
}

// Only local, registered destinations can host native configuration. The target
// route still runs its original Worker middleware, loader and mutation guards.
export async function nativeTools(db: D1Database, href?: string) {
  const query = db.prepare(
    "SELECT id,en,bn,spec FROM studio_default WHERE kind='inspector_tool'"+
      (href === undefined ? "" : " AND json_extract(spec,'$.href')=?")+
      " ORDER BY en,id",
  );
  const rows = await (href === undefined ? query : query.bind(href))
    .all<{ id: string; en: string; bn: string; spec: string }>();
  return rows.results
    .map(({ spec, ...row }) => ({ ...row, ...JSON.parse(spec) }))
    .filter(
      (tool) =>
        typeof tool.href === "string" &&
        /^\/(?!\/)[a-zA-Z0-9_/-]*$/.test(tool.href),
    ) as import("../components/StudioWorkspace").NativeTool[];
}
export async function toolsForPage(store: Store, page: string) {
  const [all, areas] = await Promise.all([
    nativeTools(store.db),
    store.db
      .prepare("SELECT id,spec FROM studio_default WHERE kind='inspector_area'")
      .all<{ id: string; spec: string }>(),
  ]);
  const groups = new Set(
    areas.results
      .filter((r) =>
        (JSON.parse(r.spec).prefix as string[]).some((prefix) =>
          page.startsWith(prefix),
        ),
      )
      .map((r) => r.id),
  );
  return all.filter(
    (tool) =>
      tool.href === page ||
      (tool.preview &&
        page === "/customers/:customerId/edit" &&
        tool.href === "/customers/new") ||
      tool.groups.some((group) => group === "all" || groups.has(group)),
  );
}
