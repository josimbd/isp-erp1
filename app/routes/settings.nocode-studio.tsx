import { useRouteLoaderData } from "react-router";
import { menuNodes } from "../lib/sidebar-menu";
import type { UiNavItem } from "../lib/ui-types";
import { nativeToolLink } from "../components/StudioWorkspace";
import { getStaffSession } from "../lib/auth.server";
import { useState, type FormEvent, type ReactNode } from "react";
import {
  Form,
  Link,
  useFetcher,
  useLoaderData,
  useSearchParams,
  type ActionFunctionArgs,
  type LoaderFunctionArgs,
} from "react-router";
import { requireUi, type UiEnv } from "../lib/ui-settings.server";
import { hasPermission } from "../lib/auth.server";
import { destinations } from "../lib/ui-catalog";
import {
  dictionary,
  inspectorPage,
  toolsForPage,
  mutateStudio,
  openStudio,
  StudioError,
  studioState,
  type Item,
  type Kind,
} from "../services/zeroCodeEngine.server";
import { useUiLanguage } from "../lib/use-ui-language";

const tabs: Kind[] = ["menu", "card", "field", "theme", "text"];
const entities = ["customer", "billing", "network", "inventory"];
const fields = ["shortText", "number", "dropdown", "date", "photo"];
const privacyHeaders = { "Cache-Control": "private, no-store" };
async function access(args: ActionFunctionArgs | LoaderFunctionArgs) {
  const env = args.context.cloudflare.env as UiEnv;
  const actor = await requireUi(env, args.request, "ui.customize");
  if (
    !["admin", "super_admin"].includes(actor.role) ||
    !hasPermission(actor, "ui.publish")
  )
    throw new Response(null, { status: 403, headers: privacyHeaders });
  return { env, actor };
}
async function adminData(
  args: LoaderFunctionArgs,
  env: UiEnv,
  actor: NonNullable<Awaited<ReturnType<typeof getStaffSession>>>,
) {
  const store = await openStudio(env);
  const requested = new URL(args.request.url);
  const inspector = await inspectorPage(
    store,
    requested.searchParams.get("surface") || "/",
  );
  const inspect =
    !!inspector.catalog.length &&
    !tabs.includes(requested.searchParams.get("tab") as Kind);
  const pageWords = new Set(inspector.config.words);
  const { revision, appearanceRevision, items: all } = await studioState(store);
  const items = all.filter((i) => !i.archived);
  const url = new URL(args.request.url),
    q = (url.searchParams.get("q") ?? "").slice(0, 160).trim().toLowerCase();
  const words = items.filter(
    (i) =>
      i.kind === "text" &&
      (!inspect || pageWords.has(i.id)) &&
      [i.en, i.bn, i.id].some((v) => v.toLowerCase().includes(q)),
  );
  const pages = Math.max(1, Math.ceil(words.length / 30));
  const page = Math.min(
    pages,
    Math.max(1, Number.parseInt(url.searchParams.get("page") || "1", 10) || 1),
  );
  const labels = dictionary(
    items.filter((i) => i.id.startsWith("studio.") || pageWords.has(i.id)),
  );
  const destItems = items.filter(
    (i) =>
      i.kind === "menu" &&
      i.spec.route &&
      Object.hasOwn(destinations, i.spec.route),
  );
  const choices = [
    ...new Map(
      destItems.map((i) => [
        i.spec.route!,
        { key: i.spec.route!, en: i.en, bn: i.bn },
      ]),
    ).values(),
  ];
  return {
    tools: (await toolsForPage(store, inspector.page)).filter(
      (tool) => !tool.permission || hasPermission(actor, tool.permission),
    ),
    revision,
    appearanceRevision,
    inspector,
    mayLists: hasPermission(actor, "settings.list_layout.manage"),
    items: items.filter((i) => i.kind !== "text"),
    words: words.slice((page - 1) * 30, page * 30),
    labels,
    choices,
    page,
    pages,
    q,
    mayTheme: hasPermission(actor, "settings.appearance.manage"),
    mayReset: hasPermission(actor, "ui.reset"),
  };
}
export async function loader(args: LoaderFunctionArgs) {
  const env = args.context.cloudflare.env as UiEnv;
  const actor = await getStaffSession(env, args.request, false, {
    throwOnError: true,
  });
  if (!actor)
    throw new Response(null, { status: 401, headers: privacyHeaders });
  if (
    !["admin", "super_admin"].includes(actor.role) ||
    !hasPermission(actor, "ui.customize") ||
    !hasPermission(actor, "ui.publish")
  ) {
    const store = await openStudio(env);
    const candidates = await toolsForPage(
      store,
      new URL(args.request.url).searchParams.get("surface") || "/",
    );
    const permission = (
      args.context as {
        routePermission?: (path: string, method: string) => string | null;
      }
    ).routePermission;
    const tools = candidates.filter((tool) => {
      const right = permission?.(tool.href, "GET");
      return (
        !!right &&
        hasPermission(actor, right) &&
        (!tool.permission || hasPermission(actor, tool.permission))
      );
    });
    return { personal: true as const, tools };
  }
  return adminData(args, env, actor);
}
export const headers = () => ({ "Cache-Control": "private, no-store" });
export async function action(args: ActionFunctionArgs) {
  if (args.request.method !== "POST")
    return Response.json(
      { key: "invalid" },
      { status: 405, headers: privacyHeaders },
    );
  const { env, actor } = await access(args);
  const form = await args.request.formData();
  if (
    form.get("kind") === "column" &&
    ["/customers", "/billing/list"].includes(String(form.get("page"))) &&
    !hasPermission(actor, "settings.list_layout.manage")
  )
    throw new Response(null, { status: 403, headers: privacyHeaders });
  if (
    (form.get("kind") === "theme" &&
      !hasPermission(actor, "settings.appearance.manage")) ||
    (form.get("op") === "reset" && !hasPermission(actor, "ui.reset"))
  )
    throw new Response(null, { status: 403, headers: privacyHeaders });
  try {
    await mutateStudio(await openStudio(env), actor.staffId, form);
    return Response.json({ key: "saved" }, { headers: privacyHeaders });
  } catch (e) {
    if (e instanceof StudioError)
      return Response.json(
        { key: e.key },
        { status: e.status, headers: privacyHeaders },
      );
    throw e;
  }
}
type Data = Awaited<ReturnType<typeof adminData>>;
type Tr = (key: string) => string;
function Picker({
  name,
  title,
  options,
  initial,
  change,
}: {
  name: string;
  title: string;
  options: [string, string][];
  initial?: string;
  change?: (val: string) => void;
}) {
  return (
    <label>
      {title}
      <select
        name={name}
        defaultValue={initial}
        onChange={(e) => change?.(e.target.value)}
      >
        {options.map(([v, l]) => (
          <option key={v} value={v}>
            {l}
          </option>
        ))}
      </select>
    </label>
  );
}
function Check({
  name,
  title,
  initial,
}: {
  name: string;
  title: string;
  initial?: boolean;
}) {
  return (
    <label className="studio-check">
      <input name={name} type="checkbox" defaultChecked={initial} /> {title}
    </label>
  );
}
function Editor({
  kind,
  row,
  data,
  t,
  lang,
  entity,
  parent,
}: {
  kind: Kind;
  row?: Item;
  data: Data;
  t: Tr;
  lang: "bn" | "en";
  entity: string;
  parent?: string;
}) {
  const fetcher = useFetcher<{ key: string }>(),
    [type, setType] = useState(
      row?.spec.type || (kind === "field" ? "shortText" : "kpi"),
    );
  const [preview, setPreview] = useState<[string, string][]>([]);
  const spec = row?.spec || {};
  const local = (keys: string[]): [string, string][] =>
    keys.map((k) => [k, t(k)]);
  const busy = fetcher.state !== "idle";
  const submit = (e: FormEvent<HTMLFormElement>) => {
    const submitter = (e.nativeEvent as SubmitEvent)
      .submitter as HTMLButtonElement | null;
    if (submitter?.value === "review") {
      e.preventDefault();
      setPreview(
        Array.from(new FormData(e.currentTarget))
          .filter(([k]) => !["id", "kind", "revision"].includes(k))
          .map(([k, v]) => [k, String(v)]),
      );
    }
  };
  const labels: Record<string, string> = {
    scope: kind === "menu" ? "parent" : "entity",
    route: "route",
    type: "kind",
  };
  return (
    <fetcher.Form
      method="post"
      onSubmit={submit}
      onChange={() => setPreview([])}
      className="studio-form"
    >
      <input type="hidden" name="kind" value={kind} />
      <input type="hidden" name="revision" value={data.revision} />
      {kind === "theme" && (
        <input
          type="hidden"
          name="appearanceRevision"
          value={data.appearanceRevision}
        />
      )}
      {row && <input type="hidden" name="id" value={row.id} />}
      {kind !== "theme" &&
        (["en", "bn"] as const).map((key) => (
          <label key={key}>
            {t(key)}
            <input
              name={key}
              lang={key}
              defaultValue={row?.[key]}
              required
              maxLength={kind === "text" ? 4000 : 160}
            />
          </label>
        ))}
      {kind === "menu" && !row && (
        <>
          <Picker
            name="scope"
            title={t("parent")}
            initial={parent}
            options={[
              ["", t("root")],
              ...data.items
                .filter((i) => i.kind === "menu")
                .map((i): [string, string] => [i.id, i[lang]]),
            ]}
          />
          <Picker
            name="route"
            title={t("route")}
            options={[
              ["", t("folder")],
              ...data.choices.map((i): [string, string] => [i.key, i[lang]]),
            ]}
          />
        </>
      )}
      {kind === "card" && (
        <>
          {spec.type !== "builtin" && (
            <>
              <Picker
                name="type"
                title={t("kind")}
                options={local(["kpi", "graph"])}
                initial={type}
                change={setType}
              />
              <Picker
                key={type}
                name="source"
                title={t("source")}
                options={local(
                  type === "graph"
                    ? ["collections", "dues"]
                    : ["active", "collections", "dues"],
                )}
                initial={spec.source}
              />
            </>
          )}
          <Picker
            name="width"
            title={t("width")}
            options={local(
              spec.width === "native"
                ? ["native", "one", "two", "full"]
                : ["one", "two", "full"],
            )}
            initial={spec.width}
          />
        </>
      )}
      {kind === "field" && (
        <>
          {!row && (
            <Picker
              name="scope"
              title={t("entity")}
              options={local(entities)}
              initial={entity}
            />
          )}
          {!row && (
            <Picker
              name="type"
              title={t("kind")}
              options={local(fields)}
              initial={type}
              change={setType}
            />
          )}
          {row && (
            <span>
              {t(row.scope)} · {t(type)}
            </span>
          )}
          {type === "dropdown" && (
            <label>
              {t("options")}
              <textarea
                required
                name="options"
                rows={4}
                defaultValue={spec.options?.join("\n")}
              />
            </label>
          )}
          <label>
            {t("order")}
            <input
              type="number"
              step="1"
              name="order"
              required
              defaultValue={
                row?.sort_order ??
                Math.max(
                  0,
                  ...data.items
                    .filter((i) => i.kind === "field" && i.scope === entity)
                    .map((i) => i.sort_order),
                ) + 1
              }
            />
          </label>
          <Check
            name="required"
            title={t("required")}
            initial={spec.required}
          />
        </>
      )}
      {kind === "theme" && (
        <>
          {(["primary", "secondary", "sidebar", "font"] as const).map((k) => (
            <label key={k}>
              {t(k)}
              <input type="color" name={k} defaultValue={spec[k]} />
            </label>
          ))}
          <Picker
            name="radius"
            title={t("radius")}
            options={local(["sharp", "rounded", "pill"])}
            initial={spec.radius}
          />
          <Check name="compact" title={t("compact")} initial={spec.compact} />
        </>
      )}
      {!!preview.length && (
        <div className="studio-preview">
          <strong>{t("preview")}</strong>
          {preview.map(([k, v]) => (
            <div key={k}>
              {t(labels[k] || k)} ·{" "}
              {["primary", "secondary", "sidebar", "font"].includes(k) && (
                <i style={{ backgroundColor: v }} />
              )}
              {["compact", "required"].includes(k) ? t("on") : v}
            </div>
          ))}
        </div>
      )}
      <button
        type="submit"
        disabled={busy}
        name="op"
        value={preview.length ? "save" : "review"}
      >
        {t(preview.length ? "save" : "review")}
      </button>
      {fetcher.data && (
        <output aria-live="polite">{t(fetcher.data.key)}</output>
      )}
    </fetcher.Form>
  );
}
function Controls({
  row,
  revision,
  t,
  first,
  last,
  archive,
  reset,
  appearanceRevision,
}: {
  appearanceRevision?: string;
  row: Item;
  revision: number;
  t: Tr;
  first: boolean;
  last: boolean;
  archive: boolean;
  reset?: boolean;
}) {
  const f = useFetcher<{ key: string }>();
  const button = (op: string, label: string, disabled = false) => (
    <button
      type="submit"
      name="op"
      value={op}
      disabled={disabled || f.state !== "idle"}
    >
      {label}
    </button>
  );
  return (
    <f.Form method="post" className="studio-controls">
      <input type="hidden" name="kind" value={row.kind} />
      <input type="hidden" name="id" value={row.id} />
      <input type="hidden" name="revision" value={revision} />
      {row.kind === "theme" && (
        <input
          type="hidden"
          name="appearanceRevision"
          value={appearanceRevision}
        />
      )}
      {row.kind === "theme" ? (
        reset && button("reset", t("reset"))
      ) : (
        <>
          {button("up", t("up"), first)}
          {button("down", t("down"), last)}
          <button
            type="submit"
            name="op"
            value="toggle"
            aria-pressed={Boolean(row.enabled)}
            disabled={f.state !== "idle"}
          >
            {t(row.enabled ? "on" : "off")}
          </button>
          {archive && button("archive", t("archive"))}
        </>
      )}
      {f.data && <output aria-live="polite">{t(f.data.key)}</output>}
    </f.Form>
  );
}
export default function NoCodeStudio() {
  const data = useLoaderData<typeof loader>();
  const { language, t } = useUiLanguage();
  const [personalParams] = useSearchParams();
  const root = useRouteLoaderData("root") as
    { contextualMenu?: UiNavItem[]; hiddenMenuPaths?: string[] } | undefined;
  const visibleTools = data.tools.filter(tool => !root?.hiddenMenuPaths?.includes(tool.href));
  if ("personal" in data)
    return (
      <section>
        <h1>{t("studio.inspect.return")}</h1>
        <ul>
          {(root?.contextualMenu ? menuNodes(root.contextualMenu) : [])
            .filter((n) => n.routeKey && destinations[n.routeKey] && !root?.hiddenMenuPaths?.includes(destinations[n.routeKey].path))
            .map((n) => (
              <li key={n.key}>
                <Link
                  to={
                    "?tab=inspect&surface=" +
                    encodeURIComponent(destinations[n.routeKey!].path)
                  }
                >
                  {n.label[language]}
                </Link>
              </li>
            ))}
        </ul>
        <ul>
          {visibleTools.map((tool) => (
            <li key={tool.id}>
              <Link
                to={nativeToolLink(
                  tool,
                  personalParams.get("surface") || tool.href,
                )}
              >
                {tool[language]}
              </Link>
            </li>
          ))}
        </ul>
      </section>
    );
  return <MasterStudio data={{...data, tools:visibleTools}} />;
}
function MasterStudio({ data }: { data: Data }) {
  const { language: lang } = useUiLanguage();
  const [params, setParams] = useSearchParams(),
    tabParam = params.get("tab") as Kind;
  const available = tabs.filter((k) => k !== "theme" || data.mayTheme);
  const tab = available.includes(tabParam)
    ? tabParam
    : data.inspector.catalog.length
      ? "inspect"
      : "menu";
  const [entity, setEntity] = useState("customer");
  const t = (key: string) => data.labels["studio." + key]?.[lang] ?? "";
  const theme = data.items.find((i) => i.kind === "theme");
  const edit = (kind: Kind, row?: Item) => (
    <Editor
      key={(row?.id || "new") + "-" + data.revision + "-" + entity}
      {...{ data, t, lang, kind, row, entity }}
    />
  );
  const groups = new Map<string, Item[]>();
  for (const row of data.items.filter(
    (r) => r.kind === tab && (tab !== "field" || r.scope === entity),
  )) {
    const group = groups.get(row.scope) || [];
    group.push(row);
    groups.set(row.scope, group);
  }
  function list(scope = ""): ReactNode {
    return (groups.get(scope) || []).map((row, i, items) => (
      <article className="studio-item" key={row.id}>
        <details>
          <summary>{row[lang]}</summary>
          {edit(row.kind, row)}
        </details>
        <Controls
          row={row}
          revision={data.revision}
          t={t}
          first={i === 0}
          last={i === items.length - 1}
          archive={!groups.has(row.id)}
        />
        {tab === "menu" && groups.has(row.id) && (
          <div className="studio-children">{list(row.id)}</div>
        )}
      </article>
    ));
  }
  return (
    <section className="master-studio" data-erp-style="nocode-studio">
      <style>{`
    .master-studio{color:var(--color-text-main);max-width:72rem;min-width:0;margin-inline:auto}
    .master-studio *{box-sizing:border-box;min-width:0;overflow-wrap:anywhere}
    .master-studio h1{font-size:clamp(1.25rem,3vw,1.9rem)}
    .master-studio nav,.studio-controls,.studio-filter{display:flex;flex-wrap:wrap;gap:.4rem;align-items:center}
    .master-studio :is(button,nav a,.studio-filter a){font:inherit;color:inherit;background:var(--bg-surface);border:1px solid var(--surface-border);border-radius:var(--radius-card);padding:.45rem .75rem;cursor:pointer}
    .master-studio nav [aria-current=page],.master-studio [aria-pressed=true]{background:var(--brand-gradient);color:var(--color-on-primary)}
    .master-studio button:disabled{opacity:.5;cursor:default}
    .studio-item,.studio-add,.studio-preview,.studio-theme{background:var(--bg-surface);border:1px solid var(--surface-border);border-radius:var(--radius-card);margin-block:.6rem;padding:.7rem}
    .master-studio summary{cursor:pointer;font-weight:600;padding-block:.4rem}
    .studio-controls{margin-block:.4rem}.studio-children{border-inline-start:2px solid var(--surface-border);padding-inline-start:.6rem}
    .studio-form{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,14rem),1fr));gap:.65rem;align-items:end;margin:.65rem 0}
    .studio-form label{display:grid;gap:.25rem}.studio-form .studio-check{display:flex;align-items:center;gap:.5rem}
    .master-studio :is(input:not([type=checkbox]),select,textarea){max-width:100%;width:100%;font:inherit;color:inherit;background:var(--bg-surface);border:1px solid var(--surface-border);padding:.4rem;border-radius:.3rem}
    .studio-form input[type=color]{min-height:2.6rem}.studio-preview{grid-column:1/-1}.studio-preview i{display:inline-block;width:1.4em;height:1em;vertical-align:middle}
    .master-studio table{width:100%;table-layout:fixed;border-collapse:collapse}.master-studio :is(td,th){text-align:start;vertical-align:top;border-block-end:1px solid var(--surface-border);padding:.45rem}
    .studio-filter{margin-block:.65rem}.studio-filter label{flex:1}.studio-filter a{display:inline-block}
    @media(max-width:40rem){.studio-children{padding-inline-start:0;border:0}.master-studio td:has(details[open]){width:auto}.master-studio table,.master-studio tbody,.master-studio tr,.master-studio td{display:block}.master-studio thead{position:absolute;clip-path:inset(50%);width:1px;height:1px;overflow:hidden}.studio-controls button{min-height:2.5rem}}
    `}</style>
      <h1>{t("title")}</h1>
      <nav aria-label={t("title")}>
        {!!data.inspector.catalog.length && (
          <Link
            to="?tab=inspect"
            aria-current={tab === "inspect" ? "page" : undefined}
          >
            {t("inspect.mode")}
          </Link>
        )}
        {available.map((k) => (
          <Link
            key={k}
            to={"?tab=" + k}
            aria-current={k === tab ? "page" : undefined}
          >
            {t(k)}
          </Link>
        ))}
      </nav>
      {tab === "inspect" && (
        <Inspector
          data={data}
          t={t}
          lang={lang}
          select={(surface) => setParams({ tab: "inspect", surface })}
        />
      )}
      {tab === "field" && (
        <Picker
          name="entityFilter"
          title={t("entity")}
          initial={entity}
          change={setEntity}
          options={entities.map((k) => [k, t(k)])}
        />
      )}
      {["menu", "card", "field"].includes(tab) && (
        <div key={tab}>
          <details className="studio-add">
            <summary>
              {t(
                tab === "menu"
                  ? "addMenu"
                  : tab === "card"
                    ? "addCard"
                    : "addField",
              )}
            </summary>
            {edit(tab as Kind)}
          </details>
          {list(tab === "field" ? entity : "")}
        </div>
      )}
      {tab === "theme" && theme && (
        <div className="studio-theme">
          {edit("theme", theme)}
          <Controls
            row={theme}
            t={t}
            revision={data.revision}
            first
            last
            archive={false}
            reset={data.mayReset}
            appearanceRevision={data.appearanceRevision}
          />
        </div>
      )}
      {(tab === "text" ||
        (tab === "inspect" && data.inspector.config.words.length > 0)) && (
        <>
          <Form className="studio-filter" method="get">
            <input type="hidden" name="tab" value={tab} />
            {tab === "inspect" && (
              <input type="hidden" name="surface" value={data.inspector.page} />
            )}{" "}
            <label>
              {t("search")}
              <input type="search" name="q" defaultValue={data.q} />
            </label>
            <button>{t("search")}</button>
          </Form>
          <table>
            <thead>
              <tr>
                {["key", "en", "bn", "edit"].map((k) => (
                  <th key={k}>{t(k)}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {data.words.map((row) => (
                <tr key={row.id}>
                  <td>{row.id}</td>
                  <td>{row.en}</td>
                  <td>{row.bn}</td>
                  <td>
                    <details>
                      <summary>{t("edit")}</summary>
                      {edit("text", row)}
                    </details>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {!data.words.length && <p>{t("none")}</p>}
          <div className="studio-filter">
            {data.page > 1 && (
              <Link
                to={
                  "?tab=" +
                  tab +
                  "&surface=" +
                  encodeURIComponent(data.inspector.page) +
                  "&q=" +
                  encodeURIComponent(data.q) +
                  "&page=" +
                  (data.page - 1)
                }
              >
                {t("prev")}
              </Link>
            )}
            <span>
              {data.page} / {data.pages}
            </span>
            {data.page < data.pages && (
              <Link
                to={
                  "?tab=" +
                  tab +
                  "&surface=" +
                  encodeURIComponent(data.inspector.page) +
                  "&q=" +
                  encodeURIComponent(data.q) +
                  "&page=" +
                  (data.page + 1)
                }
              >
                {t("next")}
              </Link>
            )}
          </div>
        </>
      )}
    </section>
  );
}

function ColumnControl({
  data,
  id,
  label,
  t,
}: {
  data: Data;
  id: string;
  label: string;
  t: Tr;
}) {
  const f = useFetcher<{ key: string }>(),
    { page, hidden } = data.inspector;
  const shown = !hidden.includes(id);
  return (
    <f.Form method="post" className="studio-controls">
      <input type="hidden" name="kind" value="column" />
      <input type="hidden" name="op" value="visibility" />
      <input type="hidden" name="page" value={page} />
      <input type="hidden" name="revision" value={data.revision} />
      <input type="hidden" name="id" value={id} />
      <input type="hidden" name="enabled" value={shown ? "0" : "1"} />
      <button
        type="submit"
        aria-pressed={shown}
        disabled={f.state !== "idle"}
        aria-label={label + " · " + t("visibility")}
      >
        {t(shown ? "on" : "off")}
      </button>
      <span>{label}</span>
      {f.data && <output>{t(f.data.key)}</output>}
    </f.Form>
  );
}
function Inspector({
  data,
  t,
  lang,
  select,
}: {
  data: Data;
  t: Tr;
  lang: "en" | "bn";
  select: (key: string) => void;
}) {
  const { page, catalog, config } = data.inspector;
  const menus = data.items.filter((r) => r.kind === "menu");
  const route = (i: Item) => i.spec.route && destinations[i.spec.route]?.path;
  const named = menus.filter((r) => route(r) === page);
  const parents = new Set(named.map((r) => r.id));
  const related = menus.filter(
    (r) => parents.has(r.id) || parents.has(r.scope),
  );
  const managed = data.items.filter(
    (r) =>
      (r.kind === "card" && page === "/") ||
      (r.kind === "field" && r.scope === config.entity),
  );
  const editor = (kind: Kind, row?: Item) => (
    <Editor
      key={(row?.id ?? kind) + "-" + data.revision + "-" + page}
      kind={kind}
      row={row}
      data={data}
      t={t}
      lang={lang}
      entity={config.entity || "customer"}
      parent={named[0]?.id}
    />
  );
  const item = (r: Item) => {
    const peers = data.items.filter(
      (i) => i.kind === r.kind && i.scope === r.scope,
    );
    return (
      <article key={r.id} className="studio-item">
        <details>
          <summary>{r[lang]}</summary>
          {editor(r.kind, r)}
        </details>
        <Controls
          row={r}
          revision={data.revision}
          t={t}
          first={peers[0]?.id === r.id}
          last={peers.at(-1)?.id === r.id}
          archive={!menus.some((i) => i.scope === r.id)}
        />
      </article>
    );
  };
  return (
    <div className="studio-inspector" key={page}>
      <label>
        {t("inspect.page")}
        <select value={page} onChange={(e) => select(e.target.value)}>
          {catalog.map((p) => (
            <option key={p.id} value={p.id}>
              {menus.find((r) => route(r) === p.id)?.[lang] || p[lang]} · {p.id}
            </option>
          ))}
        </select>
      </label>
      {!!data.tools.length && (
        <section className="studio-item">
          <h2>{t("inspect.tools")}</h2>
          <nav>
            {data.tools.map((tool) => (
              <Link key={tool.id} to={nativeToolLink(tool, page)}>
                {tool[lang]}
              </Link>
            ))}
          </nav>
        </section>
      )}
      {!!related.length && (
        <details open>
          <summary>{t("menu")}</summary>
          {related.map(item)}
          <details className="studio-add">
            <summary>{t("addMenu")}</summary>
            {editor("menu")}
          </details>
        </details>
      )}
      {(page === "/" || config.entity) && (
        <details open>
          <summary>{t(page === "/" ? "card" : "field")}</summary>
          <details className="studio-add">
            <summary>{t(page === "/" ? "addCard" : "addField")}</summary>
            {editor(page === "/" ? "card" : "field")}
          </details>
          {managed.map(item)}
        </details>
      )}
      {!!config.columns.length &&
        (data.mayLists || !["/customers", "/billing/list"].includes(page)) && (
          <details open>
            <summary>{t("inspect.columns")}</summary>
            {config.columns.map((col) => (
              <ColumnControl
                key={col.id}
                id={col.id}
                label={
                  col.word
                    ? data.labels[col.word]?.[lang] || col[lang]
                    : col[lang]
                }
                data={data}
                t={t}
              />
            ))}
          </details>
        )}
      {!related.length &&
        !managed.length &&
        !config.words.length &&
        !config.columns.length &&
        !config.entity && <p>{t("inspect.empty")}</p>}
      {data.mayTheme && (
        <button
          type="button"
          onClick={() =>
            window.dispatchEvent(new Event("erp-open-appearance-studio"))
          }
        >
          {t("inspect.appearance")}
        </button>
      )}
      {data.mayTheme && (
        <Link to="?tab=theme">
          {t("theme")} · {t("inspect.shared")}
        </Link>
      )}
      {!!config.words.length && <h2>{t("inspect.words")}</h2>}
    </div>
  );
}
