import {hardwareRights} from "../lib/hardware-permissions";
import {HardwareMatrix} from "./HardwarePermissionForm";
import {popModes,type PopMode} from "../lib/pop-mode";
import { UnifiedSearchBar } from "./UnifiedSearchBar";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Form, Link, useActionData, useLocation, useNavigation, useFetcher, useRouteLoaderData } from "react-router";
import { useUiLanguage } from "../lib/use-ui-language";
import workspaceStyles from "../styles/operations-workspace.css?inline";
import "../styles/branch-suite.css";

interface Row {
  id: number;
  name: string;
  status: string;
  branch_code?: string;
  pop_code?: string;
  pop_mode?: PopMode;
  branch_id?: number;
  branch_name?: string;
  parent_pop_id?: number|null;
  parent_name?: string|null;
  address?: string;
  contact_person?: string;
  phone?: string;
  pop_count?: number;
  zone_id?: number|null;
  sub_zone_id?: number|null;
  box_id?: number|null;
  created_at?: string;
  edit_revision?: string;
  staff_id?: number;
  staff_name?: string;
  pop_name?: string;
}
type PopLocation={id:number;name:string;category:string;parent_id:number|null;status?:string};
type PopCount={id:number;clients:number;online:number|null;enabled:number|null;disabled:number|null};
interface WorkspaceData {
  policies:{scope:string;grants_json:string}[];
  branches: Record<string, unknown>[];
  pops: Record<string, unknown>[];
  staff: Record<string, unknown>[];
  scopes: Record<string, unknown>[];
  headOffice: boolean;
  writableBranches: number[];
  locations?:PopLocation[];
  popCounts?:PopCount[]|null;
  canSeePopClients?:boolean;
  canSeeNetwork?:boolean;
  canSeeFunding?:boolean;
  parentsReady?:boolean;
}
type Intent =
  | "branch"
  | "pop-create"
  | "pop-update-details"
  | "branch-status"
  | "pop-assign"
  | "pop-parent"
  | "pop-status"
  | "staff-scope"
  | "scope-remove";
interface Editor {
  intent: Intent;
  record?: Row;
}
const titles: Record<Intent, string> = {
  branch: "Add branch",
  "pop-create": "Add POP",
  "pop-update-details": "Edit POP",
  "branch-status": "Edit Branch",
  "pop-assign": "Assign POP",
  "pop-parent": "Parent Branch / POP",
  "pop-status": "Suspend / Activate POP",
  "staff-scope": "Assign staff access",
  "scope-remove": "Remove assignment",
};
const symbols = {
  branch:
    "M3 21h18M5 21V7l8-4v18m0-12h6v12M8 9h2m-2 4h2m-2 4h2m7-4h.01M17 17h.01",
  pop: "M12 3v4m-7 5V9h14v3M3 14h5v5H3zm7 0h5v5h-5zm7 0h5v5h-5zM12 9v3",
  signal: "M4 19v-3m5 3v-6m5 6V9m5 10V5",
  staff:
    "M15 19v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2m14-6a4 4 0 0 1 3 4v2M9.5 4a3.3 3.3 0 1 0 .01 0zm6 0a3.3 3.3 0 0 1 0 6",
  search: "M20 20l-5-5m2-5a7 7 0 1 1-14 0 7 7 0 0 1 14 0",
  plus: "M12 5v14M5 12h14",
  wallet: "M20 8V5H6a3 3 0 0 0 0 6h15v9H6a3 3 0 0 1-3-3V8m14 7h4",
  arrow: "M5 12h14m-6-6 6 6-6 6",
  edit: "m4 16 11-11 4 4L8 20l-5 1zm9-9 4 4",
  close: "m6 6 12 12M18 6 6 18",
};
function Icon({ name }: { name: keyof typeof symbols }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={symbols[name]} />
    </svg>
  );
}
const stateLabel = (s: string) =>
  s === "active" ? "Active" : s === "maintenance" ? "Maintenance" : "Inactive";
function Status({ status }: { status: string }) {
  const { t } = useUiLanguage();
  return (
    <span className="bp-state" data-state={status}>
      {t(stateLabel(status))}
    </span>
  );
}
function Field({
  label,
  required,
  children,
}: {
  label: string;
  required?: boolean;
  children: ReactNode;
}) {
  return (
    <label className="bp-field">
      <span>
        {label}
        {required && <b aria-hidden="true"> *</b>}
      </span>
      {children}
    </label>
  );
}
function BranchEditor({
  editor,
  grants,
  branches,
  pops,
  staff,
  locations,
  headOffice,
  parentsReady,
  onKind,
  onClose,
}: {
  editor: Editor;
  grants: string[];
  branches: Row[];
  pops: Row[];
  staff: Row[];
  locations: PopLocation[];
  headOffice: boolean;
  parentsReady: boolean;
  onKind?: (intent: "branch"|"pop-create") => void;
  onClose: () => void;
}) {
  const { t, language } = useUiLanguage(),
    copy=(en:string,bn:string)=>language==="bn"?bn:en,
    ref = useRef<HTMLDialogElement>(null);
  const { intent, record } = editor,
    [branch, setBranch] = useState(String(record?.branch_id || ""));
  const [zone,setZone]=useState(String(record?.zone_id??"")),[sub,setSub]=useState(String(record?.sub_zone_id??"")),[box,setBox]=useState(String(record?.box_id??""));
  const popDetails=intent==="pop-create"||intent==="pop-update-details";
  const nav = useNavigation(),
    location = useLocation(),
    originalKey = useRef(location.key),
    submitted = useRef(false);
  const data = useActionData() as { error?: string } | undefined;
  useEffect(() => {
    const d = ref.current;
    d?.showModal();
    return () => d?.close();
  }, []);
  useEffect(() => {
    if (
      submitted.current &&
      nav.state === "idle" &&
      location.key !== originalKey.current &&
      !data?.error
    )
      onClose();
  }, [nav.state, location.key, data, onClose]);
  const textField = (
    name: string,
    label: string,
    max: number,
    required = false,
  ) => (
    <Field label={t(label)} required={required}>
      <input
        name={name}
        defaultValue={intent==="pop-update-details"?String(record?.[name as keyof Row]??""):undefined}
        maxLength={max}
        required={required}
        type={name === "phone" ? "tel" : "text"}
        pattern={
          name.endsWith("_code")
            ? "[A-Za-z0-9][A-Za-z0-9_\\-]{1,29}"
            : undefined
        }
      />
    </Field>
  );
  const branchRequired = !headOffice;
  return (
    <dialog
      ref={ref}
      className="bp-dialog"
      aria-labelledby="bp-dialog-title"
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
    >
      <header>
        <h2 id="bp-dialog-title">{onKind?copy("Add Branch / POP","শাখা / POP যোগ করুন"):t(titles[intent])}</h2>
        <button
          type="button"
          className="bp-icon-button"
          onClick={onClose}
          aria-label={t("Close")}
        >
          <Icon name="close" />
        </button>
      </header>
      <Form
        method="post"
        onSubmit={() => {
          submitted.current = true;
        }}
      >
        <input type="hidden" name="intent" value={intent} />
        {record && (
          <p className="bp-selected">
            {record.name || record.staff_name}{" "}
            {record.branch_code || record.pop_code || record.branch_name}
          </p>
        )}
        <fieldset disabled={nav.state !== "idle"}>
          {onKind&&<div className="bs-tabs" role="group" aria-label={copy("What to add","কী যোগ করবেন")}>
            <button type="button" aria-pressed={intent==="branch"} onClick={()=>onKind("branch")}>{copy("Own Branch","নিজস্ব শাখা")}</button>
            <button type="button" aria-pressed={intent==="pop-create"} onClick={()=>onKind("pop-create")}>POP / {copy("Reseller","রিসেলার")}</button>
          </div>}
          <div className="bp-fields">
            {(intent==="pop-create"||intent==="pop-parent")&&<Field label={copy("Parent Branch / POP","প্যারেন্ট শাখা / POP")} required={!headOffice}>
              <select name="parent" required={!headOffice} defaultValue={record?.parent_pop_id?"pop:"+record.parent_pop_id:""}>
                <option value="">{headOffice?copy("Head Office","Head Office"):copy("Select","বাছাই করুন")}</option>
                {intent==="pop-create"&&<optgroup label={copy("Under a branch","শাখার অধীনে")}>{branches.filter(b=>b.status==="active").map(b=><option key={b.id} value={"branch:"+b.id}>{b.name}</option>)}</optgroup>}
                {parentsReady&&<optgroup label={copy("Under a POP (becomes a Sub-POP)","POP-এর অধীনে (Sub-POP হবে)")}>
                  {pops.filter(p=>p.status==="active"&&p.id!==record?.id&&(intent==="pop-create"?headOffice||branches.some(b=>b.id===p.branch_id):(p.branch_id??null)===(record?.branch_id??null))).map(p=><option key={p.id} value={"pop:"+p.id}>{p.name} · {p.pop_code}</option>)}
                </optgroup>}
              </select>
            </Field>}
            {intent==="pop-status"&&<input type="hidden" name="status" value={record?.status==="active"?"inactive":"active"}/>}
            {(intent === "branch" || popDetails) && (
              <>
                {intent!=="pop-update-details"&&textField(
                  intent === "branch" ? "branch_code" : "pop_code",
                  intent === "branch" ? "Branch code" : "POP code",
                  30,
                  true,
                )}
                {textField(
                  "name",
                  intent === "branch" ? "Branch name" : "POP name",
                  120,
                  true,
                )}
                {textField("address", "Address", 300)}
                {(intent === "branch" || popDetails) && (
                  <>
                    {textField("contact_person", "Contact person", 120)}
                    {textField("phone", "Phone", 30)}
                  </>
                )}
              </>
            )}
            {popDetails&&<>
              <Field label={t("Zone")}><select name="zone_id" value={zone} onChange={e=>{setZone(e.target.value);setSub("");setBox("");}}><option value="">{t("Select Zone")}</option>{locations.filter(x=>x.category==="zone"&&(x.status==="active"||String(x.id)===zone)).map(x=><option key={x.id} value={x.id}>{x.name}</option>)}
                {zone&&!locations.some(x=>String(x.id)===zone)&&<option value={zone}>{t("Saved location")}</option>}</select></Field>
              <Field label={t("Sub Zone")}><select name="sub_zone_id" value={sub} onChange={e=>{setSub(e.target.value);setBox("");}}><option value="">{t("Select Sub Zone")}</option>{locations.filter(x=>x.category==="sub-zone"&&String(x.parent_id)===zone&&(x.status==="active"||String(x.id)===sub)).map(x=><option key={x.id} value={x.id}>{x.name}</option>)}
                {sub&&!locations.some(x=>x.category==="sub-zone"&&String(x.parent_id)===zone&&String(x.id)===sub)&&<option value={sub}>{t("Saved location")}</option>}</select></Field>
              <Field label={t("Box")}><select name="box_id" value={box} onChange={e=>setBox(e.target.value)}><option value="">{t("Select Box")}</option>{locations.filter(x=>x.category==="box"&&String(x.parent_id)===sub&&(x.status==="active"||String(x.id)===box)).map(x=><option key={x.id} value={x.id}>{x.name}</option>)}
                {box&&!locations.some(x=>x.category==="box"&&String(x.parent_id)===sub&&String(x.id)===box)&&<option value={box}>{t("Saved location")}</option>}</select></Field>
              {intent==="pop-update-details"&&<>
                <input type="hidden" name="pop_id" value={record?.id}/>
                <input type="hidden" name="original_revision" value={record?.edit_revision??""}/>
              </>}
            </>}
            {intent === "branch-status" && (
              <input type="hidden" name="branch_id" value={record?.id} />
            )}
            {(intent === "pop-assign"||intent==="pop-parent"||intent==="pop-status") && (
              <input type="hidden" name="pop_id" value={record?.id} />
            )}
            {intent === "scope-remove" && (
              <input type="hidden" name="scope_id" value={record?.id} />
            )}
            {intent === "staff-scope" && (
              <Field label={t("Staff member")} required>
                <select name="staff_id" defaultValue="" required>
                  <option value="">{t("Select staff")}</option>
                  {staff.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
                </select>
              </Field>
            )}
            {(intent==="pop-create"||intent==="pop-assign")&&<Field label={t("POP mode")} required>
              <select name="pop_mode" defaultValue={record?.pop_mode||"own"}>
                {Object.entries(popModes).map(([key,label])=><option key={key} value={key}>{t(label)}</option>)}
              </select></Field>}
            {["pop-assign", "staff-scope"].includes(intent) && (
              <Field label={t("Branch")} required={branchRequired}>
                <select
                  name="branch_id"
                  value={branch}
                  onChange={(e) => setBranch(e.target.value)}
                  required={branchRequired}
                >
                  <option value="">
                    {t(branchRequired ? "Select branch" : "Main ISP")}
                  </option>
                  {branches
                    .filter((b) => b.status === "active")
                    .map((b) => (
                      <option key={b.id} value={b.id}>
                        {b.name}
                      </option>
                    ))}
                </select>
              </Field>
            )}
            {intent === "staff-scope" && (
              <Field label={t("POP")}>
                <select key={branch} required={!branch} name="pop_id" defaultValue="">
                  <option value="">{t(branch?"All POPs in branch":"Select direct POP")}</option>
                  {pops
                    .filter((p) => String(p.branch_id??"") === branch)
                    .map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                </select>
              </Field>
            )}
            {["branch", "pop-create", "branch-status"].includes(intent) && (
              <Field label={t("Status")} required>
                <select name="status" defaultValue={record?.status || "active"}>
                  {(intent === "pop-create"
                    ? ["active", "inactive", "maintenance"]
                    : ["active", "inactive"]
                  ).map((s) => (
                    <option key={s} value={s}>
                      {t(stateLabel(s))}
                    </option>
                  ))}
                </select>
              </Field>
            )}
          </div>
          {headOffice&&["branch","branch-status","pop-update-details","pop-create"].includes(intent)&&<HardwareMatrix grants={grants} creating={intent==="branch"||intent==="pop-create"}/>}
        </fieldset>
        {submitted.current && data?.error && (
          <p role="alert">{t(data.error)}</p>
        )}
        <footer>
          <button type="button" onClick={onClose}>
            {t("Cancel")}
          </button>
          <button className="bp-primary bs-3d" disabled={nav.state !== "idle"}>
            {intent==="pop-status"?record?.status==="active"?copy("Suspend","স্থগিত করুন"):copy("Activate","চালু করুন"):t(intent === "scope-remove" ? "Remove assignment" : "Save")}
          </button>
        </footer>
      </Form>
    </dialog>
  );
}
export function BranchWorkspace(data: WorkspaceData) {
  const { t, language } = useUiLanguage(),
    { headOffice, writableBranches } = data;
  const [branches, pops, staff, scopes] = [
    data.branches,
    data.pops,
    data.staff,
    data.scopes,
  ].map((list) => list as unknown as Row[]);
  const routeSearch=useLocation().search;
  const queryParams=new URLSearchParams(routeSearch);
  const [tab, setTab] = useState<"branches" | "pops" | "scopes">(queryParams.get("tab")==="pops"?"pops":"branches"),
    [query, setQuery] = useState(""),
    [branchFilter, setFilter] = useState(""),
    [editor, setEditor] = useState<Editor | null>(headOffice&&queryParams.get("create")==="branch"?{intent:"branch"}:queryParams.get("create")==="pop"&&(headOffice||writableBranches.length>0)?{intent:"pop-create"}:null);
  const [profileId,setProfileId]=useState<number|null>(null);
  const [page,setPage]=useState(1),[pageSize,setPageSize]=useState(100),[dateFrom,setDateFrom]=useState(""),[dateTo,setDateTo]=useState("");
  useEffect(()=>{const params=new URLSearchParams(routeSearch);if(params.get("tab")==="pops")setTab("pops");if(params.get("create")==="pop"&&(headOffice||writableBranches.length>0)){setTab("pops");setEditor({intent:"pop-create"});}},[routeSearch,headOffice,writableBranches.length]);
  const root=useRouteLoaderData<{hiddenMenuPaths?:string[]}>("root");
  const walletsPath="/finance/reseller-wallets";
  const canOpenWallets=data.canSeeFunding&&!root?.hiddenMenuPaths?.some(path=>path===walletsPath||path==="/pop/wallets");
  const canOpenClients=data.canSeePopClients&&!root?.hiddenMenuPaths?.includes("/customers");
  const {data:funding,load:loadWallets,state:walletState}=useFetcher<typeof import("../routes/reseller-wallets").loader>();
  useEffect(()=>{
    if(tab==="pops"&&canOpenWallets&&pops.length)void loadWallets(walletsPath);
  },[tab,canOpenWallets,pops.length,loadWallets]);
  // Restrict the authorized wallet view to enabled wallets for this directory.
  // Never substitute a branch or reseller wallet with the same numeric ID.
  const walletRows=canOpenWallets&&tab==="pops"&&walletState==="idle"&&funding?.ready?funding.wallets:[];
  const wallets=new Map(walletRows.filter(w=>w.enabled&&Number.isSafeInteger(w.balance)).map(w=>[w.scope,w]));
  const walletFor=(id:number)=>wallets.get("pop:"+id);
  const visibleWallets=pops.flatMap(p=>walletFor(p.id)??[]);
  const totalMinor=visibleWallets.reduce((n,w)=>n+w.balance,0);
  const balance=(minor:number)=>Number.isSafeInteger(minor)?"৳ "+(minor/100).toLocaleString(language==="bn"?"bn-BD":"en-BD",{maximumFractionDigits:2}):"—";
  const copy=(en:string,bn:string)=>language==="bn"?bn:en;
  const profile=pops.find(p=>p.id===profileId);
  const profileRef=useRef<HTMLElement>(null);
  useEffect(()=>{if(profileId!==null)profileRef.current?.scrollIntoView({block:"nearest"});},[profileId]);
  const counts=new Map((data.popCounts??[]).map(x=>[x.id,x]));
  const countValue=(id:number,key:"clients"|"online"|"enabled"|"disabled")=>counts.get(id)?.[key]??null;
  const writable = (b: Row) => headOffice || writableBranches.includes(b.id);
  const fmt = (n: number) =>
    n.toLocaleString(language === "bn" ? "bn-BD" : "en-BD");
  const stats = [
    {
      label: "Branches",
      value: branches.length,
      note: "Active branches",
      part: branches.filter((b) => b.status === "active").length,
      icon: "branch",
      tab: "branches",
    },
    {
      label: "Points of presence",
      value: pops.length,
      note: "Assigned",
      part: pops.filter((p) => p.branch_id).length,
      icon: "pop",
      tab: "pops",
    },
    {
      label: "Active POPs",
      value: pops.filter((p) => p.status === "active").length,
      note: "Maintenance",
      part: pops.filter((p) => p.status === "maintenance").length,
      icon: "signal",
      tab: "pops",
    },
    {
      label: "Assigned staff",
      value: new Set(scopes.map((s) => s.staff_id)).size,
      note: "Assignments",
      part: scopes.length,
      icon: "staff",
      tab: "scopes",
    },
  ] as const;
  const [statusFilter, setStatus] = useState("");
  const [modeFilter, setModeFilter] = useState("");
  function selectTab(next: typeof tab) {
    setTab(next);
    setQuery("");
    setFilter("");
    setStatus("");
    setModeFilter("");
    setDateFrom("");setDateTo("");setPage(1);
  }
  const selected =
    tab === "branches" ? branches : tab === "pops" ? pops : scopes;
  const rows = selected.filter(
    (r) =>
      (!branchFilter || String(r.branch_id ?? "") === branchFilter) &&
      (!statusFilter || r.status === statusFilter) &&
      (tab !== "pops" || !modeFilter || (r.pop_mode ?? "own") === modeFilter) &&
      (tab!=="pops"||(!dateFrom||Boolean(r.created_at&&r.created_at.slice(0,10)>=dateFrom))&&(!dateTo||Boolean(r.created_at&&r.created_at.slice(0,10)<=dateTo))) &&
      [
        r.name,
        r.branch_code,
        r.pop_code,
        r.branch_name,
        r.staff_name,
        r.pop_name,
        r.contact_person,
        r.address,
        r.phone,
      ].some(
        (v) =>
          v && v.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()),
      ),
  );
  const totalPages=Math.max(1,Math.ceil(rows.length/pageSize)),currentPage=Math.min(page,totalPages);
  const shownRows=tab==="pops"?rows.slice((currentPage-1)*pageSize,currentPage*pageSize):rows;
  const sum=(key:"clients"|"online"|"enabled"|"disabled")=>data.popCounts&&pops.every(p=>countValue(p.id,key)!==null)?pops.reduce((n,p)=>n+(countValue(p.id,key)??0),0):null;
  const displayCount=(n:number|null)=>n===null?"—":fmt(n);
  const top = [...branches]
    .sort(
      (a, b) =>
        Number(b.pop_count) - Number(a.pop_count) ||
        a.name.localeCompare(b.name),
    )
    .slice(0, 5);
  const tabs = [
    ["branches", "Branches", branches.length],
    ["pops", "POPs", pops.length],
    ["scopes", "Staff access", scopes.length],
  ] as const;
  const iconButton = (intent: Intent, r: Row) => (
    <button
      type="button"
      className="bp-icon-button"
      title={t(titles[intent])}
      aria-label={t(titles[intent]) + " · " + (r.name || r.staff_name)}
      onClick={() => setEditor({ intent, record: r })}
    >
      <Icon name={intent === "scope-remove" ? "close" : "edit"} />
    </button>
  );
  return (
    <main className="bp-workspace" data-directory={tab} data-erp-style="branch-workspace">
      <style>{workspaceStyles}</style>
      <header className="bp-mast" data-erp-style="branch-page-header">
        <div>
          <p>
            {t("Organization")} <span>/</span>{" "}
            {t(headOffice ? "Head office" : "My area")}
          </p>
          <h1>{copy("All Branches & POPs","সব শাখা ও POP")}</h1>
        </div>
        <div className="bp-actions">
          {(headOffice || writableBranches.length > 0) && (
            <button
              type="button"
              className="bs-3d"
              onClick={() => setEditor({ intent: "pop-create" })}
              data-erp-style="branch-pop-add"
            >
              + {copy("Add Branch / POP","শাখা / POP যোগ করুন")}
            </button>
          )}
        </div>
      </header>
      <nav className="bs-tabs bp-types" aria-label={copy("Type","ধরন")}>
        {([["branches","","Own Branch","নিজস্ব শাখা"],["pops","own","Own POP","নিজস্ব POP"],["pops","mac_reseller","MAC Reseller","MAC রিসেলার"],["pops","bw_reseller","BW Reseller","BW রিসেলার"]] as const).map(([to,mode,en,bn])=>
          <button type="button" key={en} aria-pressed={tab===to&&modeFilter===mode} onClick={()=>{selectTab(to);setModeFilter(mode);}}>{copy(en,bn)}</button>)}
      </nav>
      <div className="bp-metrics">
        {tab==="pops"?<>
          {([
            ["",t("Total POPs"),"pop"],
            ["mac_reseller",copy("MAC Resellers","ম্যাক রিসেলার"),"staff"],
            ["bw_reseller",copy("Bandwidth Resellers","ব্যান্ডউইথ রিসেলার"),"signal"],
          ] as const).map(([mode,label,icon],i)=><button type="button" className={"bp-metric tone-"+i} key={icon}
            aria-pressed={modeFilter===mode} onClick={()=>{selectTab("pops");setModeFilter(mode);}}>
            <span className="bp-tile-icon"><Icon name={icon}/></span>
            <span>{label}</span><strong>{fmt(mode?pops.filter(p=>p.pop_mode===mode).length:pops.length)}</strong>
          </button>)}
          {visibleWallets.length>0&&<Link to="/pop/wallets" className="bp-metric tone-3">
            <span className="bp-tile-icon"><Icon name="wallet"/></span>
            <span>{copy("Total Wallet Balance","মোট ওয়ালেট ব্যালেন্স")}</span><strong>{balance(totalMinor)}</strong>
          </Link>}
        </>:stats.map((s, i) => (
          <button
            key={s.icon}
            type="button"
            className={"bp-metric tone-" + i}
            data-erp-style={"branch-summary-" + s.icon}
            onClick={() => {
              selectTab(s.tab);
              if (s.icon === "signal") setStatus("active");
            }}
          >
            <span className="bp-tile-icon">
              <Icon name={s.icon} />
            </span>
            <span>{t(s.label)}</span>
            <strong>{fmt(s.value)}</strong>
            <small>
              {t(s.note)} <b>{fmt(s.part)}</b>
            </small>
          </button>
        ))}
      </div>
      {tab==="pops"&&data.canSeePopClients&&<section className="bp-pop-summary bp-panel" data-erp-style="pop-client-summary" aria-label={t("POP client summary")}>
        <div><small>{t("Current clients")}</small><strong>{displayCount(sum("clients"))}</strong></div>
        {data.canSeeNetwork&&<><div><small>{t("Online")} · {t("Verified")}</small><strong>{displayCount(sum("online"))}</strong></div><div><small>{t("Enabled")} / {t("Disabled")}</small><strong>{displayCount(sum("enabled"))} / {displayCount(sum("disabled"))}</strong></div></>}
        {data.popCounts===null&&<p role="status">{t("Client summary unavailable")}</p>}
      </section>}
      <div className="bp-layout">
        <section
          className="bp-directory bp-panel"
          data-erp-style="branch-directory"
        >
          <div className="bp-panel-title">
            <span className="bp-title-icon">
              <Icon name="branch" />
            </span>
            <h2>{t("Directory")}</h2>
            {headOffice && tab === "scopes" && (
              <button
                className="bp-small"
                onClick={() => setEditor({ intent: "staff-scope" })}
              >
                {t("Assign staff access")}
              </button>
            )}
          </div>
          <nav aria-label={t("Directory")} className="bp-tabs">
            {tabs.map(([id, label, n]) => (
              <button
                key={id}
                aria-pressed={id === tab}
                onClick={() => selectTab(id)}
              >
                {t(label)} <b>{fmt(n)}</b>
              </button>
            ))}
          </nav>
          <div className="bp-filter">
            <label>
              <UnifiedSearchBar aria-label={t("Search directory")} placeholder={t("Search directory")} value={query} onQuery={value => {setQuery(value);setPage(1);}} />
            </label>
            {tab !== "branches" && (
              <select
                aria-label={t("Branch")}
                value={branchFilter}
                onChange={(e) => {setFilter(e.target.value);setPage(1);}}
              >
                <option value="">{t("All branches")}</option>
                {branches.map((b) => (
                  <option value={b.id} key={b.id}>
                    {b.name}
                  </option>
                ))}
              </select>
            )}
            {tab === "pops" && <select aria-label={t("POP mode")} value={modeFilter} onChange={e=>{setModeFilter(e.target.value);setPage(1);}}>
              <option value="">{language==="bn"?"সব ধরনের POP":"All POP modes"}</option>
              {Object.entries(popModes).map(([mode,label])=><option key={mode} value={mode}>{t(label)}</option>)}
            </select>}
            {tab !== "scopes" && (
              <select
                aria-label={t("Status")}
                value={statusFilter}
                onChange={(e) => {setStatus(e.target.value);setPage(1);}}
              >
                <option value="">{t("All statuses")}</option>
                {(tab === "branches"
                  ? ["active", "inactive"]
                  : ["active", "maintenance", "inactive"]
                ).map((s) => (
                  <option key={s} value={s}>
                    {t(stateLabel(s))}
                  </option>
                ))}
              </select>
            )}
            {tab==="pops"&&<><Field label={t("Created from")}><input type="date" aria-label={t("Created from")} value={dateFrom} max={dateTo||undefined} onChange={e=>{setDateFrom(e.target.value);setPage(1);}}/></Field><Field label={t("Created to")}><input type="date" aria-label={t("Created to")} value={dateTo} min={dateFrom||undefined} onChange={e=>{setDateTo(e.target.value);setPage(1);}}/></Field><Field label={t("Rows per page")}><select value={pageSize} onChange={e=>{setPageSize(Number(e.target.value));setPage(1);}}>{[10,25,50,100,250].map(n=><option key={n} value={n}>{n}</option>)}</select></Field></>}
          </div>
          <div className="bp-table-wrap">
            <table>
              <thead>
                <tr>
                  {(tab === "branches"
                    ? ["Branch", "Contact person", "POPs", "Status", "Action"]
                    : tab === "pops"
                      ? [copy("POP Name","পপের নাম"), "Type", ...(canOpenClients?["Active Clients"]:[]), ...(visibleWallets.length?[copy("Available Balance","বর্তমান ব্যালেন্স")]:[]), "Status", "Action"]
                      : ["Staff member", "Branch", "POP", "Action"]
                  ).map((l) => (
                    <th key={l} scope="col">
                      {t(l)}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {shownRows.map((r) => (
                  <tr key={r.id}>
                    <td>
                      <strong>{r.name || r.staff_name}</strong>
                      <small>
                        {[r.branch_code || r.pop_code, tab==="pops"?(r.parent_name?copy("Sub-POP of ","Sub-POP, প্যারেন্ট ")+r.parent_name:r.branch_name):r.address]
                          .filter(Boolean)
                          .join(" · ")}
                      </small>
                    </td>
                    {tab === "branches" ? (
                      <>
                        <td>
                          {r.contact_person || "—"}
                          <small>{r.phone}</small>
                        </td>
                        <td>
                          <button
                            className="bp-count"
                            aria-label={r.name + " · " + t("POPs")}
                            onClick={() => {
                              selectTab("pops");
                              setFilter(String(r.id));
                            }}
                          >
                            {fmt(r.pop_count || 0)} →
                          </button>
                        </td>
                        <td>
                          <Status status={r.status} />
                        </td>
                        <td>{writable(r) && iconButton("branch-status", r)}</td>
                      </>
                    ) : tab === "pops" ? (
                      <>
                        <td><span className="pop-type" data-mode={r.pop_mode}>{r.pop_mode==="mac_reseller"?"MAC":r.pop_mode==="bw_reseller"?t("Bandwidth"):t(popModes[r.pop_mode||"own"])}</span></td>
                        {canOpenClients&&<td><Link className="pop-client-link" to={"/customers?pop="+r.id+"&billing_status=active"}>
                          {countValue(r.id,"clients")===0?fmt(0):copy("View active","সক্রিয় গ্রাহক দেখুন")}
                        </Link><small>{t("Current clients")} · {displayCount(countValue(r.id,"clients"))}</small></td>}
                        {visibleWallets.length>0&&<td className="pop-wallet"><small>{copy("Available Balance","বর্তমান ব্যালেন্স")}</small>
                          {walletFor(r.id)?balance(walletFor(r.id)!.balance):"—"}</td>}
                        <td><Status status={r.status}/></td>
                        <td><div className="bp-row-actions">
                          {headOffice&&r.status==="active"&&funding?.ready&&funding.manage&&walletFor(r.id)&&
                            <Link className="bp-small pop-recharge" to="/pop/wallets">{copy("Recharge","রিচার্জ")}</Link>}
                          <button type="button" className="bp-small" onClick={()=>setProfileId(r.id)}>{t("Details")}</button>
                          {headOffice&&data.parentsReady&&<button type="button" className="bp-small" onClick={()=>setEditor({intent:"pop-parent",record:r})}>{copy("Parent","প্যারেন্ট")}</button>}
                          {headOffice&&<button type="button" className="bp-small" onClick={()=>setEditor({intent:"pop-status",record:r})}>{r.status==="active"?copy("Suspend","স্থগিত"):copy("Activate","চালু")}</button>}
                          {headOffice&&iconButton("pop-update-details",r)}{headOffice&&iconButton("pop-assign",r)}
                        </div></td>
                      </>
                    ) : (
                      <>
                        <td>{r.branch_name}</td>
                        <td>{r.pop_name || t("All POPs in branch")}</td>
                        <td>{headOffice && iconButton("scope-remove", r)}</td>
                      </>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {rows.length === 0 && (
            <p className="bp-empty" role="status">
              {t("No matching records")}
            </p>
          )}
          <div className="bp-total">
            {t("Records shown")}{" "}
            <b>
              {fmt(shownRows.length)} / {fmt(selected.length)}
            </b>
          </div>
          {tab==="pops"&&rows.length>0&&<div className="bp-pagination"><button type="button" className="bp-small" disabled={currentPage<=1} onClick={()=>setPage(currentPage-1)}>{t("Previous")}</button><span>{fmt(currentPage)} / {fmt(totalPages)}</span><button type="button" className="bp-small" disabled={currentPage>=totalPages} onClick={()=>setPage(currentPage+1)}>{t("Next")}</button></div>}
        </section>
        <aside className="bp-side">
          <section className="bp-panel" data-erp-style="branch-distribution">
            <div className="bp-panel-title">
              <span className="bp-title-icon">
                <Icon name="pop" />
              </span>
              <h2>{t("POPs by branch")}</h2>
            </div>
            <div className="bp-bars">
              {top.map((b) => (
                <button
                  key={b.id}
                  onClick={() => {
                    selectTab("pops");
                    setFilter(String(b.id));
                  }}
                >
                  <span>{b.name}</span>
                  <b>{fmt(b.pop_count || 0)}</b>
                  <progress
                    value={b.pop_count || 0}
                    max={Math.max(1, Number(top[0]?.pop_count) || 0)}
                  />
                </button>
              ))}
              {!top.length && <p>{t("No branches yet")}</p>}
            </div>
          </section>
          <section className="bp-panel" data-erp-style="pop-status-summary">
            <div className="bp-panel-title">
              <span className="bp-title-icon">
                <Icon name="signal" />
              </span>
              <h2>{t("POP status")}</h2>
            </div>
            <div className="bp-health">
              {["active", "maintenance", "inactive"].map((s) => (
                <button
                  key={s}
                  onClick={() => {
                    selectTab("pops");
                    setStatus(s);
                  }}
                >
                  <Status status={s} />
                  <b>{fmt(pops.filter((p) => p.status === s).length)}</b>
                  <Icon name="arrow" />
                </button>
              ))}
            </div>
          </section>
        </aside>
      </div>
      {profile&&<section ref={profileRef} className="bp-panel bp-pop-profile" data-erp-style="pop-profile" aria-label={t("POP profile")}>
        <div className="bp-panel-title"><span className="bp-title-icon"><Icon name="pop"/></span><h2>{profile.name} · {profile.pop_code}</h2><button className="bp-icon-button" type="button" aria-label={t("Close")} onClick={()=>setProfileId(null)}><Icon name="close"/></button></div>
        <dl><div><dt>{t("Branch")}</dt><dd>{profile.branch_name||t("Main ISP")}</dd></div><div><dt>{t("POP mode")}</dt><dd>{t(popModes[profile.pop_mode||"own"])}</dd></div><div><dt>{t("Contact person")}</dt><dd>{profile.contact_person||"—"}</dd></div><div><dt>{t("Phone")}</dt><dd>{profile.phone||"—"}</dd></div><div><dt>{t("Address")}</dt><dd>{profile.address||"—"}</dd></div><div><dt>{t("Status")}</dt><dd><Status status={profile.status}/></dd></div><div><dt>{t("Created on")}</dt><dd>{profile.created_at?.slice(0,10)||"—"}</dd></div>
        {data.canSeePopClients&&<div><dt>{t("Current clients")}</dt><dd>{displayCount(countValue(profile.id,"clients"))}</dd></div>}{data.canSeeNetwork&&<><div><dt>{t("Online")}</dt><dd>{displayCount(countValue(profile.id,"online"))}</dd></div><div><dt>{t("Enabled")} / {t("Disabled")}</dt><dd>{displayCount(countValue(profile.id,"enabled"))} / {displayCount(countValue(profile.id,"disabled"))}</dd></div></>}</dl>
        <div className="bp-row-actions">{headOffice&&<button className="bp-small" type="button" onClick={()=>setEditor({intent:"pop-update-details",record:profile})}>{t("Edit POP")}</button>}{canOpenClients&&<Link className="bp-small" to={"/customers?pop="+profile.id}>{t("Client List")}</Link>}{data.canSeeNetwork&&<Link className="bp-small" to={"/customers?pop="+profile.id+"&connection_status=online"}>{t("Online clients")}</Link>}{headOffice&&<Link className="bp-small" to={"/pop/tariff-config?scope=pop:"+profile.id}>{t("Package Tariff Matrix")}</Link>}{canOpenWallets&&<Link className="bp-small" to="/pop/wallets">{t("Branch Funding")}</Link>}</div>
      </section>}
      {editor && (
        <BranchEditor
          key={editor.intent+":"+(editor.record?.id??"new")}
          editor={editor}
          grants={editor.record?JSON.parse(data.policies.find(p=>p.scope===(editor.intent==="pop-update-details"?"pop:":"branch:")+editor.record?.id)?.grants_json??JSON.stringify(Object.keys(hardwareRights))):[]}
          branches={branches.filter(writable)}
          pops={pops}
          staff={staff}
          locations={data.locations??[]}
          headOffice={headOffice}
          parentsReady={!!data.parentsReady}
          onKind={headOffice&&!editor.record&&(editor.intent==="branch"||editor.intent==="pop-create")?intent=>setEditor({intent}):undefined}
          onClose={() => setEditor(null)}
        />
      )}
    </main>
  );
}
