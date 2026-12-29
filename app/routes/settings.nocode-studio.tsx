import {RestoreSectionDefaults} from "../components/RestoreSectionDefaults";
import {DependencyConflict,relocate} from "../lib/studio-dependencies.server";
import {platformSettingsOwner} from "../lib/master-settings-access.server";
import {StudioShell} from "../components/StudioShell";
import { settingsAreaAccess, tenantSettingsAdmin, tenantStudioKindAllowed } from "../lib/master-settings-access.server";
import { useRouteLoaderData } from "react-router";
import { menuNodes } from "../lib/sidebar-menu";
import type { UiNavItem } from "../lib/ui-types";
import { nativeToolLink } from "../components/StudioWorkspace";
import { getStaffSession } from "../lib/auth.server";
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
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
  narrow: boolean,
) {
  const store = await openStudio(env);
  const requested = new URL(args.request.url);
  const inspector = await inspectorPage(
    store,
    requested.searchParams.get("surface") || "/",
  );
  const inspect =
    !narrow && !!inspector.catalog.length &&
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
    tools: (narrow?[]:await toolsForPage(store, inspector.page)).filter(
      (tool) => !tool.permission || hasPermission(actor, tool.permission),
    ),
    revision,
    appearanceRevision,
    inspector:narrow?{...inspector,catalog:[],config:{...inspector.config,words:[],columns:[]}}:inspector,
    narrow,
    mayLists: hasPermission(actor, "settings.list_layout.manage"),
    items: items.filter((i) => narrow?i.kind==="theme":i.kind!=="text"),
    words: words.slice((page - 1) * 30, page * 30),
    labels,
    choices:narrow?[]:choices,
    page,
    pages,
    q,
    mayTheme: hasPermission(actor, "settings.appearance.manage"),
    mayReset: hasPermission(actor, "ui.reset"),
    mayMove: !narrow&&hasPermission(actor,"ui.reset")&&await platformSettingsOwner(env,actor),
  };
}
export async function loader(args: LoaderFunctionArgs) {
  const env = args.context.cloudflare.env as UiEnv;
  const actor = await getStaffSession(env, args.request, false, {
    throwOnError: true,
  });
  if (!actor)
    throw new Response(null, { status: 401, headers: privacyHeaders });
  const wide=await settingsAreaAccess(env,actor,"ui_studio");
  const tab=new URL(args.request.url).searchParams.get("tab");
  const authenticatedEditor=hasPermission(actor,"ui.customize")&&hasPermission(actor,"ui.publish");
  if(!authenticatedEditor||(!wide&&(!tenantStudioKindAllowed(tab,"save")||!await tenantSettingsAdmin(env,actor)||
    tab==="theme"&&!hasPermission(actor,"settings.appearance.manage"))))
    throw new Response(null,{status:403,headers:privacyHeaders});
  return adminData(args, env, actor, !wide);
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
  if(["kind","op","revision","id","target","confirm","snapshot","erase"].some(k=>form.getAll(k).length>1))
    return Response.json({key:"invalid"},{status:400,headers:privacyHeaders});
  const wide=await settingsAreaAccess(env,actor,"ui_studio");
  if(!wide&&(!await tenantSettingsAdmin(env,actor)||!tenantStudioKindAllowed(form.get("kind"),form.get("op"))||
    form.getAll("kind").length!==1||form.getAll("op").length!==1))
    throw new Response(null,{status:403,headers:privacyHeaders});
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
    const store=await openStudio(env);
    if(["transfer","purge"].includes(String(form.get("op")))){
      if(!wide||!hasPermission(actor,"ui.reset")||!await platformSettingsOwner(env,actor))
        throw new Response(null,{status:403,headers:privacyHeaders});
      const moved=await relocate(store,actor.staffId,form);
      return Response.json({key:"saved",moved},{headers:privacyHeaders});
    }
    await mutateStudio(store, actor.staffId, form);
    if(form.get("op")==="check")return Response.json({key:"empty",count:0},{headers:privacyHeaders});
    return Response.json({ key: "saved" }, { headers: privacyHeaders });
  } catch (e) {
    if(e instanceof DependencyConflict)
      return Response.json({key:"dependencies",count:e.count,snapshot:e.snapshot,error:e.message},{status:409,headers:privacyHeaders});
    if(e instanceof Response&&e.status===409)
      return Response.json({key:"conflict",error:await e.text()},{status:409,headers:privacyHeaders});
    if(String(e).includes("studio_conflict"))
      return Response.json({key:"conflict"},{status:409,headers:privacyHeaders});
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
  const bn=lang==="bn";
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
            {kind==="field"?(bn?"ফিল্ডের নাম":"Field name")+" · "+t(key):t(key)}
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
              title={bn?"কোন পাতায়":"Target page"}
              options={local(entities)}
              initial={entity}
            />
          )}
          {!row && (
            <Picker
              name="type"
              title={bn?"ধরন":"Type"}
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
          <details>
           <summary>{bn?"আরও অপশন":"More options"}</summary>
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
          </details>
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
      <div className="pg-actions studio-preview">
        <button type="submit" disabled={busy} name="op" value="review">{t("review")}</button>
        <button className="pg-primary" type="submit" disabled={busy} name="op" value="save">
          {bn?"পরিবর্তন সংরক্ষণ করুন":"Save Changes"}
        </button>
      </div>
      {fetcher.data && (
        <output aria-live="polite">{t(fetcher.data.key)}</output>
      )}
    </fetcher.Form>
  );
}
function Controls({
  data,
  row,
  revision,
  t,
  first,
  last,
  archive,
  reset,
  appearanceRevision,
}: {
  data:Data;
  appearanceRevision?: string;
  row: Item;
  revision: number;
  t: Tr;
  first: boolean;
  last: boolean;
  archive: boolean;
  reset?: boolean;
}) {
  const f=useFetcher<{key:string;count?:number;snapshot?:string;error?:string;moved?:number}>();
  const bn=useUiLanguage().language==="bn";
  const [target,setTarget]=useState("");
  const destinations=data.mayMove&&row.kind==="field"?data.items.filter(other=>
    other.kind==="field"&&other.id!==row.id&&other.enabled&&other.scope===row.scope&&other.spec.type===row.spec.type):[];
  const transfer=(purge=false)=>{
    if(!f.data?.snapshot||!f.data.count||!data.mayMove||row.kind!=="field")return;
    const to=destinations.find(d=>d.id===target);
    const name=row[bn?"bn":"en"],n=f.data.count;
    if(purge){
      if(window.prompt(bn?name+" থেকে "+n+"টি মান স্থায়ীভাবে মুছতে DELETE লিখুন।":"Type DELETE to erase "+n+" saved values from "+name+".")!=="DELETE")return;
    }else if(!to||!window.confirm(bn?name+" থেকে "+to.bn+" ফিল্ডে "+n+"টি মান সরাবেন?":"Move "+n+" values from "+name+" to "+to.en+"?"))return;
    f.submit({kind:"field",id:row.id,op:purge?"purge":"transfer",target:purge?"":target,revision:String(revision),
      snapshot:f.data.snapshot,confirm:row.id,erase:purge?"DELETE":""},{method:"post"});
  };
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
        reset && <RestoreSectionDefaults busy={f.state!=="idle"} description={["Restore display colors only.","শুধু পর্দার রং আগের অবস্থায় ফিরবে।"]}
         restore={()=>f.submit({kind:row.kind,id:row.id,op:"reset",revision:String(revision),appearanceRevision:String(appearanceRevision)},{method:"post"})}/>
      ) : (
        <>
          {button("up", t("up"), first)}
          {button("down", t("down"), last)}
          <button
            type="submit"
            name="op"
            value="toggle"
            className="studio-toggle"
            role="switch"
            aria-label={row[bn?"bn":"en"]}
            aria-checked={Boolean(row.enabled)}
            disabled={f.state !== "idle"}
          >
            {row.enabled?(bn?"দেখান":"Show"):(bn?"লুকান":"Hide")}
          </button>
          {archive && button("archive", t("archive"),!!f.data?.count)}
          {archive && !!f.data?.count && button("check",bn?"আবার যাচাই করুন":"Check again")}
        </>
      )}
      {f.data&&<output aria-live="polite">{f.data.error??(f.data.key==="empty"?(bn?"কোনো তথ্য নেই।":"No saved entries."):t(f.data.key))}</output>}
      {f.data?.snapshot&&f.data.count&&data.mayMove&&row.kind==="field"?(
        <div className="studio-group">
         <label>{bn?"অন্য ফিল্ডে তথ্য সরান":"Transfer Data to Another Field"}
          <select value={target} onChange={e=>setTarget(e.target.value)}>
           <option value="">{bn?"একই ধরনের ফিল্ড বেছে নিন":"Choose a matching field"}</option>
           {destinations.map(d=><option key={d.id} value={d.id}>{d[bn?"bn":"en"]}</option>)}
          </select>
         </label>
         <button type="button" disabled={!target||f.state!=="idle"} onClick={()=>transfer()}>{bn?"তথ্য সরান":"Transfer Data"}</button>
         <button type="button" disabled={f.state!=="idle"} onClick={()=>transfer(true)}>{bn?"শুধু এই ফিল্ডের মান মুছুন":"Clear this field’s values"}</button>
        </div>
      ):null}
    </f.Form>
  );
}
export default function NoCodeStudio() {
  const data = useLoaderData<typeof loader>();
  const root = useRouteLoaderData("root") as
    { contextualMenu?: UiNavItem[]; hiddenMenuPaths?: string[] } | undefined;
  const visibleTools = data.tools.filter(tool => !root?.hiddenMenuPaths?.includes(tool.href));
  return <MasterStudio data={{...data, tools:visibleTools}} />;
}
function MasterStudio({ data }: { data: Data }) {
  const { language: lang } = useUiLanguage();
  const [params, setParams] = useSearchParams(),
    tabParam = params.get("tab") as Kind;
  const available = tabs.filter((k) => (!data.narrow||k==="theme"||k==="text")&&(k !== "theme" || data.mayTheme));
  const tab = available.includes(tabParam)
    ? tabParam
    : data.inspector.catalog.length
      ? "inspect"
      : data.narrow?"text":"menu";
  const bn=lang==="bn",l=(en:string,bd:string)=>bn?bd:en;
  const [entity, setEntity] = useState("customer");
  const drag=useRef<{scope:string;index:number;revision:number}|null>(null);
  const defaults=useFetcher<{key:string}>();
  const move=useFetcher<{key:string}>();
  const [notice,setNotice]=useState("");
  const pending=useRef<{id:string;scope:string;index:number;dest:number;revision:number;tab:string}|null>(null);
  const nextStep=()=>{
    const job=pending.current;
    if(!job)return;
    move.submit({id:job.id,kind:"menu",revision:String(job.revision),op:job.index<job.dest?"down":"up"},{method:"post"});
  };
  useEffect(()=>{
    const job=pending.current;
    if(!job||move.state!=="idle")return;
    const siblings=data.items.filter(r=>r.kind==="menu"&&r.scope===job.scope);
    const index=job.index+(job.index<job.dest?1:-1);
    if(tab!==job.tab||move.data?.key!=="saved"||data.revision!==job.revision+1||siblings[index]?.id!==job.id){
      pending.current=null;
      setNotice(l("Reordering stopped. Check the current order before moving again.","তালিকা সরানো থেমেছে। আবার সরানোর আগে বর্তমান ক্রম দেখুন।"));
      return;
    }
    if(index===job.dest){
      pending.current=null;
      setNotice(t("saved"));
      return;
    }
    pending.current={...job,index,revision:data.revision};
    nextStep();
  },[move.state,move.data,data.revision,tab]);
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
        <div className="studio-entry" onDragOver={e=>{
          if(drag.current?.scope===scope)e.preventDefault();
        }} onDrop={e=>{
          const origin=drag.current;
          if(!origin||origin.scope!==scope||origin.index===i||origin.revision!==data.revision||pending.current)return;
          e.preventDefault();drag.current=null;
          pending.current={id:items[origin.index].id,scope,index:origin.index,dest:i,revision:data.revision,tab};
          setNotice("");nextStep();
        }}>
        {tab==="menu"&&items.length>1&&<span className="studio-drag" title={l("Drag to reorder","টেনে সাজান")}
          draggable={move.state==="idle"}
          onDragStart={e=>{
            drag.current={scope,index:i,revision:data.revision};
            e.dataTransfer.effectAllowed="move";
            e.dataTransfer.setData("text/plain",row[lang]);
          }} onDragEnd={()=>{drag.current=null}}>⠿</span>}
        <details>
          <summary>{row[lang]}</summary>
          {edit(row.kind, row)}
        </details>
        <Controls data={data}
          row={row}
          revision={data.revision}
          t={t}
          first={i === 0}
          last={i === items.length - 1}
          archive={!groups.has(row.id)}
        />
        </div>
        {tab === "menu" && groups.has(row.id) && (
          <div className="studio-children">{list(row.id)}</div>
        )}
      </article>
    ));
  }
  const active=tab==="menu"||tab==="card"||tab==="field"?tab:tab==="theme"||tab==="text"?"brand":"field";
  const tools = [
    ...(data.inspector.catalog.length?[["inspect",l("Edit by page","পাতা ধরে সাজান")]]:[]),
    ...(available.includes("theme")?[["theme",l("Display colors","পর্দার রং")]]:[]),
    ...(available.includes("text")?[["text",l("Edit wording","লেখা বদলান")]]:[]),
  ];
  const page=({customer:"/customers",billing:"/billing/list",inventory:"/inventory/items",network:"/network"} as Record<string,string>)[entity];
  const columns=data.inspector.catalog.find(entry=>entry.id===page);
  const canShowColumns=columns&&(data.mayLists||!["/customers","/billing/list"].includes(page));
  return (
    <StudioShell active={active} narrow={data.narrow} title={tools.find(([key])=>tab===key)?.[1]}
      extra={<div className="studio-tools studio-more">
        {tools.map(([key,label])=><Link key={key} to={"?tab="+key} aria-current={tab===key?"page":undefined}>{label}</Link>)}
      </div>}>
      <section className="master-studio" data-erp-style="nocode-studio">
      {tab==="menu"&&<p role="status" className="pg-muted">
        {move.state!=="idle"?l("Saving order…","ক্রম সংরক্ষণ হচ্ছে…"):notice||l("Drag a menu or use the arrows. Open its name to rename it.","টেনে বা ওপর–নিচ বাটনে সাজান। নাম বদলাতে মেনুর নাম খুলুন।")}
      </p>}
      {tab === "inspect" && (
        <Inspector
          data={data}
          t={t}
          lang={lang}
          select={(surface) => setParams({ tab: "inspect", surface })}
        />
      )}
      {tab === "field" && (
        <div className="studio-row">
         <Picker name="entityFilter" title={l("Show fields for","যে পাতার ফিল্ড দেখবেন")}
           initial={entity} change={setEntity} options={entities.map((k) => [k, t(k)])}/>
         {canShowColumns&&<Link to={"?tab=inspect&surface="+encodeURIComponent(page)}>
           {l("Show in Table","টেবিলে দেখান")} · {columns[lang]}
         </Link>}
        </div>
      )}
      {["menu", "card", "field"].includes(tab) && (
        <div key={tab}>
          <details className="studio-add">
            <summary>
              {tab==="field"?l("+ Add New Field","+ নতুন ফিল্ড যোগ করুন"):t(tab==="menu"?"addMenu":"addCard")}
            </summary>
            {edit(tab as Kind)}
          </details>
          {list(tab === "field" ? entity : "")}
        </div>
      )}
      {data.mayReset&&["menu","card","field"].includes(tab)&&
       <div className="studio-row">
        <RestoreSectionDefaults busy={defaults.state!=="idle"||move.state!=="idle"}
         description={[t(tab)+": restore the original layout and hide additions. Keep all saved data.",
           t(tab)+" বিভাগে মূল বিন্যাস ফিরবে। বাড়তি আইটেম লুকাবে। সংরক্ষিত তথ্য থাকবে।"]}
         restore={()=>defaults.submit({op:"reset",kind:tab,revision:String(data.revision),scope:tab==="field"?entity:""},{method:"post"})}/>
        {defaults.data&&<output>{t(defaults.data.key)}</output>}
       </div>}
      {tab === "theme" && theme && (
        <div className="studio-theme">
          {edit("theme", theme)}
          <Controls data={data}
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
    </StudioShell>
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
  const bn=useUiLanguage().language==="bn";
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
        className="studio-toggle"
        aria-pressed={shown}
        disabled={f.state !== "idle"}
        aria-label={label + " · " + t("visibility")}
      >
        {bn?"টেবিলে দেখান":"Show in Table"}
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
        <Controls data={data}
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
              {menus.find((r) => route(r) === p.id)?.[lang] || p[lang]}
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
