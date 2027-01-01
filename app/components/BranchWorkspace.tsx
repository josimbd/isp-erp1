import {hardwareRights} from "../lib/hardware-permissions";
import {HardwareMatrix} from "./HardwarePermissionForm";
import {popModes,type PopMode} from "../lib/pop-mode";
import {answersBn,useCopy} from "./BranchSuite";
import {PopLoginDialog,type PopLogin} from "./PopLoginDialog";
import {PopClientSwitch} from "./PopClientSwitch";
import type {SwitchCount} from "../lib/pop-client-switch.server";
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
  email?: string|null;
  other_phone?: string|null;
  district?: string|null;
  upazila?: string|null;
  minimum_recharge_minor?: number;
  username_prefix?: string|null;
  logo_asset?: string|null;
  has_nid_number?: number;
  has_nid_front?: number;
  has_nid_back?: number;
  staff_id?: number;
  staff_name?: string;
  pop_name?: string;
}
type PopLocation={id:number;name:string;category:string;parent_id:number|null;status?:string};
type PopCount={id:number;clients:number;online:number|null;enabled:number|null;disabled:number|null};
type PopList={left:{id:number;n:number}[];servers:{id:number;names:string}[];rates:{id:number;n:number}[];logins:PopLogin[];changes:{entity_id:string;action:string;created_at:string;actor:string|null}[];sections:("payments"|"settlement"|"notice")[]};
type PopSetup={roles:{role_key:string;role_name:string}[];tariffs:{scope:string;name:string;plans:number}[];credit:boolean};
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
  profilesReady?:boolean;
  setup?:PopSetup|null;
  list?:PopList;
  switches?:SwitchCount[]|null;
  canView?:boolean;
  usedCodes?:string[];
}
type Intent =
  | "branch"
  | "pop-create"
  | "pop-update-details"
  | "branch-status"
  | "pop-assign"
  | "pop-parent"
  | "pop-status"
  | "pop-delete"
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
  "pop-delete": "Delete POP",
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
  eye: "M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12m10-3a3 3 0 1 0 .01 0",
  key: "M8 11a4 4 0 1 0 .01 0m3 1 9-9m-4 4 3 3",
  power: "M12 3v9m6-6a8 8 0 1 1-12 0",
  tree: "M12 3v5m0 0H5v5m7-5h7v5M3 13h4v4H3zm14 0h4v4h-4z",
  trash: "M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v5m4-5v5",
  tag: "M3 12V4h8l10 10-8 8zM7.5 8h.01",
  enter: "M14 4h5v16h-5M4 12h11m-4-4 4 4-4 4",
  swap: "M4 8h15l-4-4m5 12H5l4 4",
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
  profilesReady,
  setup,
  hasLogin,
  usedCodes,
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
  profilesReady: boolean;
  setup?: PopSetup|null;
  hasLogin: boolean;
  usedCodes: string[];
  onKind?: (intent: "branch"|"pop-create") => void;
  onClose: () => void;
}) {
  const { t, language } = useUiLanguage(),
    copy=(en:string,bn:string)=>language==="bn"?bn:en,
    ref = useRef<HTMLDialogElement>(null);
  const { intent, record } = editor,
    [branch, setBranch] = useState(String(record?.branch_id || ""));
  const [zone,setZone]=useState(String(record?.zone_id??"")),[sub,setSub]=useState(String(record?.sub_zone_id??"")),[box,setBox]=useState(String(record?.box_id??""));
  const [postpaid,setPostpaid]=useState(false),[login,setLogin]=useState(false),[district,setDistrict]=useState(record?.district??"");
  const creating=intent==="pop-create";
  // Numbered codes continue from the last one. Head Office sees every POP, so only it gets a suggestion.
  const nextCode=creating&&headOffice?String(Math.max(0,...[...pops.map(p=>p.pop_code??""),...usedCodes].map(code=>/^\d{1,9}$/.test(code)?Number(code):0))+1).padStart(4,"0"):undefined;
  const places=(category:string,parent?:string)=>{
    const above=locations.find(x=>x.category==="district"&&x.name===parent);
    return locations.filter(x=>x.category===category&&x.status==="active"&&(!above||!x.parent_id||x.parent_id===above.id));
  };
  const part=(en:string,bn:string)=><h3 className="bs-part">{copy(en,bn)}</h3>;
  const modeField=<Field label={t("POP mode")} required>
    <select name="pop_mode" defaultValue={record?.pop_mode||"own"}>
      {Object.entries(popModes).map(([key,label])=><option key={key} value={key}>{t(label)}</option>)}
    </select></Field>;
  const statusField=<Field label={t("Status")} required>
    <select name="status" defaultValue={record?.status||"active"}>
      {(creating?["active","inactive","maintenance"]:["active","inactive"]).map(s=><option key={s} value={s}>{t(stateLabel(s))}</option>)}
    </select></Field>;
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
        defaultValue={intent==="pop-update-details"?String(record?.[name as keyof Row]??""):name==="pop_code"?nextCode:undefined}
        maxLength={max}
        required={required}
        type={name.endsWith("phone") ? "tel" : "text"}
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
      className={popDetails?"bp-dialog bs-wide":"bp-dialog"}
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
        encType={popDetails?"multipart/form-data":undefined}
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
            {popDetails&&part("POP / Business information","POP / ব্যবসার তথ্য")}
            {(intent==="pop-create"||intent==="pop-parent")&&<Field label={copy("Parent Branch / POP","প্যারেন্ট শাখা / POP")} required={!headOffice}>
              <select name="parent" required={!headOffice} defaultValue={record?.parent_pop_id?"pop:"+record.parent_pop_id:""}>
                <option value="">{headOffice?copy("Head Office","Head Office"):copy("Select","বাছাই করুন")}</option>
                {intent==="pop-create"&&<optgroup label={copy("Under a branch","শাখার অধীনে")}>{branches.filter(b=>b.status==="active").map(b=><option key={b.id} value={"branch:"+b.id}>{b.name}</option>)}</optgroup>}
                {parentsReady&&<optgroup label={copy("Under a POP (becomes a Sub-POP)","POP-এর অধীনে (Sub-POP হবে)")}>
                  {pops.filter(p=>p.status==="active"&&p.id!==record?.id&&(intent==="pop-create"?headOffice||branches.some(b=>b.id===p.branch_id):(p.branch_id??null)===(record?.branch_id??null))).map(p=><option key={p.id} value={"pop:"+p.id}>{p.name} · {p.pop_code}</option>)}
                </optgroup>}
              </select>
            </Field>}
            {intent==="pop-delete"&&<p className="bs-confirm">{copy("The POP leaves every list and its login closes. Old bills and records are kept. A POP with routers, clients, Sub-POPs or a balance cannot be deleted.","POP-টি সব তালিকা থেকে সরে যাবে এবং এর লগইন বন্ধ হবে। পুরোনো বিল ও রেকর্ড থাকবে। রাউটার, গ্রাহক, Sub-POP বা ব্যালেন্স থাকলে ডিলিট হবে না।")}</p>}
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
                {creating&&<>{modeField}{statusField}</>}
                {popDetails&&part("Contact information","যোগাযোগের তথ্য")}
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
              {profilesReady&&<>
                <input type="hidden" name="profile" value="1"/>
                <Field label={copy("Other phone","অন্য ফোন")}><input name="other_phone" type="tel" maxLength={30} defaultValue={record?.other_phone??""}/></Field>
                <Field label={copy("Email","ইমেইল")} required={login}><input name="email" type="email" maxLength={254} required={login} defaultValue={record?.email??""}/></Field>
                <Field label={copy("District","জেলা")}><input name="district" list="bp-districts" maxLength={100} value={district} onChange={e=>setDistrict(e.target.value)}/></Field>
                <Field label={copy("Thana / Upazila","থানা / উপজেলা")}><input name="upazila" list="bp-upazilas" maxLength={100} defaultValue={record?.upazila??""}/></Field>
                <datalist id="bp-districts">{places("district").map(x=><option key={x.id} value={x.name}/>)}</datalist>
                <datalist id="bp-upazilas">{places("upazila",district).map(x=><option key={x.id} value={x.name}/>)}</datalist>
              </>}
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
            {(intent === "pop-assign"||intent==="pop-parent"||intent==="pop-status"||intent==="pop-delete") && (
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
            {intent==="pop-assign"&&modeField}
            {headOffice&&popDetails&&(profilesReady||setup)&&<>
              {part("Wallet & plan rates","ওয়ালেট ও প্ল্যানের রেট")}
              {creating&&setup?.credit&&<><Field label={copy("Wallet type","ওয়ালেটের ধরন")} required><select value={postpaid?"postpaid":"prepaid"} onChange={e=>setPostpaid(e.target.value==="postpaid")}>
                <option value="prepaid">{copy("Prepaid","প্রিপেইড")}</option><option value="postpaid">{copy("Postpaid (with credit limit)","পোস্টপেইড (ক্রেডিট লিমিটসহ)")}</option></select></Field>
                {postpaid&&<Field label={copy("Credit limit (৳)","ক্রেডিট লিমিট (৳)")} required><input name="credit_limit" type="number" min="1" step=".01" required/></Field>}</>}
              {profilesReady&&<Field label={copy("Minimum recharge (৳)","সর্বনিম্ন রিচার্জ (৳)")}><input name="minimum_recharge" type="number" min="0" step=".01" defaultValue={(record?.minimum_recharge_minor??0)/100}/></Field>}
              {profilesReady&&<Field label={copy("MikroTik username prefix, such as jtr_","MikroTik ইউজারনেম প্রিফিক্স, যেমন jtr_")}><input name="username_prefix" maxLength={16} pattern="[A-Za-z0-9][A-Za-z0-9._\-]*" defaultValue={record?.username_prefix??""} autoComplete="off"/></Field>}
              {creating&&!!setup?.tariffs.length&&<Field label={copy("Plan rates (tariff)","প্ল্যানের রেট (ট্যারিফ)")}><select name="tariff_from" defaultValue="">
                <option value="">{copy("Default rates","ডিফল্ট রেট")}</option>{setup.tariffs.map(x=><option key={x.scope} value={x.scope}>{copy("Same as ","এর মতো: ")}{x.name} ({x.plans})</option>)}</select></Field>}
            </>}
            {headOffice&&popDetails&&profilesReady&&<>
              {part("Logo & National ID","লোগো ও জাতীয় পরিচয়পত্র")}
              <Field label={copy("POP logo for receipts (under 2 MB)","রসিদের জন্য POP লোগো (২ MB-র কম)")}><input name="logo" type="file" accept="image/png,image/jpeg,image/webp"/></Field>
              {record?.logo_asset&&<label className="bs-login"><img src={"/ui-assets/"+record.logo_asset} alt={copy("Current logo","বর্তমান লোগো")} height={36}/><input type="checkbox" name="remove_logo"/>{copy("Remove this logo","এই লোগো সরান")}</label>}
              <Field label={copy("Owner's National ID number","মালিকের NID নম্বর")}><input name="nid_number" inputMode="numeric" maxLength={20} autoComplete="off" placeholder={record?.has_nid_number?copy("Saved. Type to replace.","সেভ আছে। বদলাতে নতুন নম্বর লিখুন।"):undefined}/></Field>
              <Field label={copy("NID front photo (under 5 MB)","NID সামনের ছবি (৫ MB-র কম)")}><input name="nid_front" type="file" accept="image/png,image/jpeg,image/webp"/></Field>
              <Field label={copy("NID back photo (under 5 MB)","NID পেছনের ছবি (৫ MB-র কম)")}><input name="nid_back" type="file" accept="image/png,image/jpeg,image/webp"/></Field>
              {record&&<SavedIdentity pop={record}/>}
            </>}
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
            {["branch","branch-status"].includes(intent)&&statusField}
            {popDetails&&!hasLogin&&profilesReady&&setup&&<>
              {part("Login information","লগইনের তথ্য")}
              <label className="bs-login"><input type="checkbox" name="create_login" checked={login} onChange={e=>setLogin(e.target.checked)}/>{copy("Create a login. It sees only this POP.","লগইন তৈরি করুন। এই লগইন শুধু এই POP দেখবে।")}</label>
              {login&&<>
                <Field label={copy("Username","ইউজারনেম")} required><input name="username" required minLength={4} maxLength={32} pattern="[A-Za-z][A-Za-z0-9._\-]{3,31}" autoComplete="off"/></Field>
                <Field label={copy("Role (menus this POP can open)","রোল (এই POP যে মেনু দেখবে)")} required><select name="role_key" required defaultValue=""><option value="">{copy("Select","বাছাই করুন")}</option>{setup.roles.map(x=><option key={x.role_key} value={x.role_key}>{t(x.role_name)}</option>)}</select></Field>
                <Field label={copy("Password (at least 10 characters)","পাসওয়ার্ড (কমপক্ষে ১০ অক্ষর)")} required><input name="password" type="password" required minLength={10} maxLength={256} autoComplete="new-password"/></Field>
                <Field label={copy("Confirm password","আবার পাসওয়ার্ড দিন")} required><input name="confirm_password" type="password" required minLength={10} maxLength={256} autoComplete="new-password"/></Field>
              </>}
            </>}
          </div>
          {headOffice&&["branch","branch-status","pop-update-details","pop-create"].includes(intent)&&<HardwareMatrix grants={grants} creating={intent==="branch"||intent==="pop-create"}/>}
        </fieldset>
        {submitted.current && data?.error && (
          <p role="alert">{language==="bn"?answersBn[data.error]??t(data.error):t(data.error)}</p>
        )}
        <footer>
          <button type="button" onClick={onClose}>
            {t("Cancel")}
          </button>
          <button className="bp-primary bs-3d" data-tone={intent==="pop-delete"?"bad":undefined} disabled={nav.state !== "idle"}>
            {intent==="pop-delete"?copy("Delete POP","POP ডিলিট করুন"):intent==="pop-status"?record?.status==="active"?copy("Suspend","স্থগিত করুন"):copy("Activate","চালু করুন"):t(intent === "scope-remove" ? "Remove assignment" : "Save")}
          </button>
        </footer>
      </Form>
    </dialog>
  );
}
/** Shows a saved National ID. Every view is written to the audit log. */
function SavedIdentity({pop}:{pop:Row}){
  const {copy}=useCopy(),[number,setNumber]=useState(""),path="/api/pop-identity/"+pop.id+"/";
  if(!pop.has_nid_number&&!pop.has_nid_front&&!pop.has_nid_back)return null;
  const show=async()=>{const response=await fetch(path+"number");setNumber(response.ok?((await response.json()) as {number:string}).number:copy("Could not open.","খোলা যায়নি।"));};
  return <p className="bs-login">{!!pop.has_nid_number&&(number?<strong>{number}</strong>:<button type="button" className="bs-plain" onClick={()=>void show()}>{copy("Show NID number","NID নম্বর দেখুন")}</button>)}
    {!!pop.has_nid_front&&<a className="bs-plain" href={path+"front"} target="_blank" rel="noreferrer">{copy("Front photo","সামনের ছবি")}</a>}{!!pop.has_nid_back&&<a className="bs-plain" href={path+"back"} target="_blank" rel="noreferrer">{copy("Back photo","পেছনের ছবি")}</a>}</p>;
}
export function BranchWorkspace(data: WorkspaceData) {
  const { t, language } = useUiLanguage(),{when}=useCopy(),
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
  const [profileId,setProfileId]=useState<number|null>(null),[loginId,setLoginId]=useState<number|null>(null),[switching,setSwitching]=useState<{scope:string;name:string;own:boolean}|null>(null),[walletMode,setWalletMode]=useState(""),[loginState,setLoginState]=useState("");
  const [page,setPage]=useState(1),[pageSize,setPageSize]=useState(100),[dateFrom,setDateFrom]=useState(""),[dateTo,setDateTo]=useState("");
  useEffect(()=>{const params=new URLSearchParams(routeSearch);if(params.get("tab")==="pops")setTab("pops");if(params.get("create")==="pop"&&(headOffice||writableBranches.length>0)){setTab("pops");setEditor({intent:"pop-create"});}},[routeSearch,headOffice,writableBranches.length]);
  const root=useRouteLoaderData<{hiddenMenuPaths?:string[]}>("root");
  const walletsPath="/finance/reseller-wallets";
  const canOpenWallets=data.canSeeFunding&&!root?.hiddenMenuPaths?.some(path=>path===walletsPath||path==="/pop/wallets");
  const canOpenClients=data.canSeePopClients&&!root?.hiddenMenuPaths?.includes("/customers");
  const {data:funding,load:loadWallets,state:walletState}=useFetcher<typeof import("../routes/reseller-wallets").loader>();
  useEffect(()=>{
    if(tab!=="scopes"&&canOpenWallets)void loadWallets(walletsPath);
  },[tab,canOpenWallets,loadWallets]);
  // Restrict the authorized wallet view to enabled wallets for this directory.
  // Never substitute a branch or reseller wallet with the same numeric ID.
  const walletRows=canOpenWallets&&tab!=="scopes"&&walletState==="idle"&&funding?.ready?funding.wallets:[];
  const wallets=new Map(walletRows.filter(w=>w.enabled&&Number.isSafeInteger(w.balance)).map(w=>[w.scope,w]));
  const walletFor=(id:number)=>wallets.get("pop:"+id);
  const canSetMode=headOffice&&!!funding?.ready&&funding.manage;
  const modeName=(mode?:string)=>mode==="postpaid"?copy("Postpaid","পোস্টপেইড"):mode==="prepaid"?copy("Prepaid","প্রিপেইড"):copy("Not set","ঠিক করা হয়নি");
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
    setModeFilter("");setWalletMode("");setLoginState("");
    setDateFrom("");setDateTo("");setPage(1);
  }
  const selected =
    tab === "branches" ? branches : tab === "pops" ? pops : scopes;
  const rows = selected.filter(
    (r) =>
      (!branchFilter || String(r.branch_id ?? "") === branchFilter) &&
      (!statusFilter || r.status === statusFilter) &&
      (tab !== "pops" || !walletMode || walletFor(r.id)?.mode === walletMode) &&
      (tab !== "pops" || !loginState || data.list?.logins.some(x=>x.pop_id===r.id&&(x.login_enabled?"open":"locked")===loginState)) &&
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
  const list=data.list;
  const leftOf=new Map(list?.left.map(x=>[x.id,x.n])),serverOf=new Map(list?.servers.map(x=>[x.id,x.names])),ratesOf=new Map(list?.rates.map(x=>[x.id,x.n])),loginOf=new Map(list?.logins.map(x=>[x.pop_id,x]));
  const shows={server:!!list&&!!data.canSeeNetwork,network:canOpenClients&&!!data.canSeeNetwork};
  // Level 1 is under Head Office or a branch. Each parent POP adds one.
  const byId=new Map(pops.map(p=>[p.id,p]));
  const level=(r:Row)=>{let n=1;for(let p=byId.get(r.parent_pop_id??0);p&&n<20;p=byId.get(p.parent_pop_id??0))n++;return n;};
  const total=(value:(r:Row)=>number|null)=>rows.reduce<number|null>((sum,r)=>{const n=value(r);return sum===null||n===null?null:sum+n;},0);
  const act=(icon:keyof typeof symbols,label:string,run:()=>void,tone?:string)=><button type="button" className="bs-icon" data-tone={tone} title={label} aria-label={label} onClick={run}><Icon name={icon}/></button>;
  const sectionNames={payments:copy("Client PGW Payments","গ্রাহকের PGW পেমেন্ট"),settlement:copy("PGW Transaction Settlement","PGW লেনদেন সেটেলমেন্ট"),notice:copy("POP Notice","POP নোটিশ")};
  const actionNames:Record<string,string>={"pop.create":copy("Created","তৈরি"),"pop.details.update":copy("Details changed","তথ্য পরিবর্তন"),"pop.delete":copy("Deleted","ডিলিট"),"pop.status":copy("Status changed","স্ট্যাটাস পরিবর্তন"),"pop.clients.off":copy("Client lines turned off","গ্রাহকের লাইন বন্ধ"),"pop.clients.on":copy("Client lines turned on","গ্রাহকের লাইন চালু"),"pop.parent":copy("Parent changed","প্যারেন্ট পরিবর্তন"),"pop.branch.assign":copy("Branch or type changed","শাখা বা ধরন পরিবর্তন"),"pop.wallet.recharge":copy("Fund given","ফান্ড দেওয়া"),"pop.wallet.terms":copy("Wallet settings changed","ওয়ালেট সেটিংস পরিবর্তন")};
  const switchOf=new Map(data.switches?.map(x=>[x.scope,x]));
  const switchLabel=copy("Clients on / off","গ্রাহক চালু / বন্ধ");
  const switchCell=(kind:"branch"|"pop",r:Row)=>{const scope=kind+":"+r.id;
    return data.switches&&<td><small className="bs-cell">{switchLabel}</small><button type="button" role="switch" className="bs-switch" aria-checked={!switchOf.get(scope)?.stopped} disabled={!switchOf.has(scope)} title={switchLabel} aria-label={switchLabel+" · "+r.name}
      onClick={()=>setSwitching({scope,name:r.name,own:kind==="branch"||(r.pop_mode??"own")==="own"})}/></td>;};
  const loginPop=loginId===null?undefined:byId.get(loginId);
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
      <Icon name={intent === "scope-remove" ? "close" : intent === "pop-assign" ? "swap" : "edit"} />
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
      {queryParams.get("notice")&&<p className="bs-note" role="alert">{language==="bn"?answersBn[queryParams.get("notice")!]??queryParams.get("notice"):queryParams.get("notice")}</p>}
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
            {tab==="pops"&&visibleWallets.length>0&&<select aria-label={copy("Wallet type","ওয়ালেটের ধরন")} value={walletMode} onChange={e=>{setWalletMode(e.target.value);setPage(1);}}>
              <option value="">{copy("Prepaid & Postpaid","প্রিপেইড ও পোস্টপেইড")}</option><option value="prepaid">{copy("Prepaid","প্রিপেইড")}</option><option value="postpaid">{copy("Postpaid","পোস্টপেইড")}</option></select>}
            {tab==="pops"&&!!list?.logins.length&&<select aria-label={copy("Login status","লগইনের অবস্থা")} value={loginState} onChange={e=>{setLoginState(e.target.value);setPage(1);}}>
              <option value="">{copy("All logins","সব লগইন")}</option><option value="open">{copy("Login open","লগইন চালু")}</option><option value="locked">{copy("Login locked","লগইন লক")}</option></select>}
            {tab==="pops"&&<><Field label={t("Created from")}><input type="date" aria-label={t("Created from")} value={dateFrom} max={dateTo||undefined} onChange={e=>{setDateFrom(e.target.value);setPage(1);}}/></Field><Field label={t("Created to")}><input type="date" aria-label={t("Created to")} value={dateTo} min={dateFrom||undefined} onChange={e=>{setDateTo(e.target.value);setPage(1);}}/></Field><Field label={t("Rows per page")}><select value={pageSize} onChange={e=>{setPageSize(Number(e.target.value));setPage(1);}}>{[10,25,50,100,250].map(n=><option key={n} value={n}>{n}</option>)}</select></Field></>}
          </div>
          {tab==="pops"&&!!list?.sections.length&&<nav className="bs-links" aria-label={copy("More POP pages","POP-এর আরও পেজ")}>{list.sections.filter(x=>!root?.hiddenMenuPaths?.includes("/pop/"+x)).map(x=><Link key={x} className="bp-small" to={"/pop/"+x}>{sectionNames[x]}</Link>)}</nav>}
          <div className="bp-table-wrap">
            <table>
              <thead>
                <tr>
                  {(tab === "branches"
                    ? ["Branch", "Contact person", "POPs", ...(data.switches?[switchLabel]:[]), ...(canSetMode?[copy("Billing mode","বিলিং মোড")]:[]), "Status", "Action"]
                    : tab === "pops"
                      ? [copy("POP Name","পপের নাম"), "Type", copy("Contact","যোগাযোগ"), ...(shows.server?[copy("Server","সার্ভার")]:[]), ...(headOffice?[copy("Plan rates","প্ল্যানের রেট")]:[]), ...(canOpenClients?[copy("Running","চলমান")]:[]), ...(shows.network?["Enabled","Disabled"]:[]), ...(canOpenClients?[copy("Left","চলে গেছে")]:[]), ...(data.switches?[switchLabel]:[]), ...(visibleWallets.length?[copy("Available Balance","বর্তমান ব্যালেন্স")]:[]), "Status", "Action"]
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
                        {switchCell("branch",r)}
                        {canSetMode&&<td><small className="bs-cell">{copy("Billing mode","বিলিং মোড")}</small><Link className="pop-client-link" to={"/pop/wallets?tab=branches&terms="+r.id}>{modeName(wallets.get("branch:"+r.id)?.mode)}</Link></td>}
                        <td>
                          <Status status={r.status} />
                        </td>
                        <td>{writable(r) && iconButton("branch-status", r)}</td>
                      </>
                    ) : tab === "pops" ? (
                      <>
                        <td><span className="pop-type" data-mode={r.pop_mode}>{r.pop_mode==="mac_reseller"?"MAC":r.pop_mode==="bw_reseller"?t("Bandwidth"):t(popModes[r.pop_mode||"own"])}</span>
                          <small>{walletFor(r.id)&&<>{canSetMode?<Link className="pop-client-link" to={"/pop/wallets?terms="+r.id+(r.parent_pop_id?"&tab=sub":"")}>{modeName(walletFor(r.id)!.mode)}</Link>:modeName(walletFor(r.id)!.mode)} · </>}{copy("Level ","লেভেল ")+fmt(level(r))}</small></td>
                        <td>{r.contact_person||"—"}<small>{r.phone}</small></td>
                        {shows.server&&<td><small className="bs-cell">{copy("Server","সার্ভার")}</small>{serverOf.get(r.id)??"—"}</td>}
                        {headOffice&&<td><small className="bs-cell">{copy("Plan rates","প্ল্যানের রেট")}</small><Link className="pop-client-link" to={"/pop/tariff-config?scope=pop:"+r.id}>{ratesOf.get(r.id)?copy("Own rates","নিজস্ব রেট")+" ("+fmt(ratesOf.get(r.id)!)+")":copy("Default","ডিফল্ট")}</Link></td>}
                        {canOpenClients&&<td><small className="bs-cell">{copy("Running","চলমান")}</small><Link className="pop-client-link" to={"/pop/customers?pop="+r.id}>{displayCount(countValue(r.id,"clients"))}</Link></td>}
                        {shows.network&&(["enabled","disabled"] as const).map(key=><td key={key}><small className="bs-cell">{key==="enabled"?t("Enabled"):t("Disabled")}</small>{displayCount(countValue(r.id,key))}</td>)}
                        {canOpenClients&&<td><small className="bs-cell">{copy("Left","চলে গেছে")}</small><Link className="pop-client-link" to={"/pop/customers?tab=left&pop="+r.id}>{fmt(leftOf.get(r.id)??0)}</Link></td>}
                        {switchCell("pop",r)}
                        {visibleWallets.length>0&&<td className="pop-wallet"><small className="bs-cell">{copy("Available Balance","বর্তমান ব্যালেন্স")}</small>
                          {walletFor(r.id)?balance(walletFor(r.id)!.balance):"—"}</td>}
                        <td><Status status={r.status}/>{loginOf.get(r.id)?.login_enabled===0&&<small>{copy("Login locked","লগইন লক")}</small>}</td>
                        <td><div className="bp-row-actions pop-actions">
                          {data.canView&&(!loginOf.has(r.id)||!!loginOf.get(r.id)?.login_enabled)&&<form method="post" action="/api/pop-view"><input type="hidden" name="pop_id" value={r.id}/><button className="pop-enter" title={copy("Login As POP","POP হিসেবে ঢুকুন")} aria-label={copy("Login As POP","POP হিসেবে ঢুকুন")+" · "+r.name}><Icon name="enter"/>{copy("Enter","ঢুকুন")}</button></form>}
                          {headOffice&&iconButton("pop-update-details",r)}
                          {headOffice&&<Link className="bs-icon" title={copy("Package rates","প্যাকেজের রেট")} aria-label={copy("Package rates","প্যাকেজের রেট")+" · "+r.name} to={"/pop/tariff-config?scope=pop:"+r.id}><Icon name="tag"/></Link>}
                          {act("eye",t("View"),()=>setProfileId(r.id))}
                          {headOffice&&r.status==="active"&&funding?.ready&&funding.manage&&walletFor(r.id)&&
                            <Link className="bs-icon pop-recharge" data-tone="good" title={copy("Give fund","ফান্ড দিন")} aria-label={copy("Give fund","ফান্ড দিন")+" · "+r.name} to={"/pop/wallets?recharge="+r.id+(r.parent_pop_id?"&tab=sub":"")}><Icon name="plus"/></Link>}
                          {headOffice&&act("trash",copy("Delete POP","POP ডিলিট করুন"),()=>setEditor({intent:"pop-delete",record:r}),"bad")}
                          {headOffice&&<details className="pop-more"><summary>{copy("More","আরও")}</summary><div>
                          {loginOf.has(r.id)&&act("key",copy("Login: password and lock","লগইন: পাসওয়ার্ড ও লক"),()=>setLoginId(r.id))}
                          {data.parentsReady&&act("tree",copy("Parent","প্যারেন্ট"),()=>setEditor({intent:"pop-parent",record:r}))}
                          {act("power",r.status==="active"?copy("Suspend","স্থগিত"):copy("Activate","চালু"),()=>setEditor({intent:"pop-status",record:r}),r.status==="active"?"bad":"good")}
                          {iconButton("pop-assign",r)}
                          </div></details>}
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
              {tab==="pops"&&canOpenClients&&rows.length>0&&<tfoot><tr>
                <th scope="row" colSpan={3+(shows.server?1:0)+(headOffice?1:0)}>{copy("Total","মোট")}</th>
                <td>{displayCount(total(r=>countValue(r.id,"clients")))}</td>
                {shows.network&&<><td>{displayCount(total(r=>countValue(r.id,"enabled")))}</td><td>{displayCount(total(r=>countValue(r.id,"disabled")))}</td></>}
                <td>{displayCount(total(r=>leftOf.get(r.id)??0))}</td>{data.switches&&<td/>}
                {visibleWallets.length>0&&<td>{balance(rows.reduce((n,r)=>n+(walletFor(r.id)?.balance??0),0))}</td>}<td colSpan={2}/>
              </tr></tfoot>}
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
        <dl><div><dt>{t("Branch")}</dt><dd>{profile.branch_name||t("Main ISP")}</dd></div><div><dt>{t("POP mode")}</dt><dd>{t(popModes[profile.pop_mode||"own"])}</dd></div><div><dt>{t("Contact person")}</dt><dd>{profile.contact_person||"—"}</dd></div><div><dt>{t("Phone")}</dt><dd>{profile.phone||"—"}</dd></div>{profile.email&&<div><dt>{copy("Email","ইমেইল")}</dt><dd>{profile.email}</dd></div>}{profile.district&&<div><dt>{copy("District","জেলা")}</dt><dd>{[profile.upazila,profile.district].filter(Boolean).join(", ")}</dd></div>}{shows.server&&<div><dt>{copy("Server","সার্ভার")}</dt><dd>{serverOf.get(profile.id)??"—"}</dd></div>}{walletFor(profile.id)&&<div><dt>{copy("Available Balance","বর্তমান ব্যালেন্স")}</dt><dd>{balance(walletFor(profile.id)!.balance)}</dd></div>}{!!profile.minimum_recharge_minor&&<div><dt>{copy("Minimum recharge","সর্বনিম্ন রিচার্জ")}</dt><dd>{balance(profile.minimum_recharge_minor)}</dd></div>}<div><dt>{t("Address")}</dt><dd>{profile.address||"—"}</dd></div><div><dt>{t("Status")}</dt><dd><Status status={profile.status}/></dd></div><div><dt>{t("Created on")}</dt><dd>{profile.created_at?.slice(0,10)||"—"}</dd></div>
        {data.canSeePopClients&&<div><dt>{t("Current clients")}</dt><dd>{displayCount(countValue(profile.id,"clients"))}</dd></div>}{data.canSeeNetwork&&<><div><dt>{t("Online")}</dt><dd>{displayCount(countValue(profile.id,"online"))}</dd></div><div><dt>{t("Enabled")} / {t("Disabled")}</dt><dd>{displayCount(countValue(profile.id,"enabled"))} / {displayCount(countValue(profile.id,"disabled"))}</dd></div></>}</dl>
        <div className="bp-row-actions">{headOffice&&<button className="bp-small" type="button" onClick={()=>setEditor({intent:"pop-update-details",record:profile})}>{t("Edit POP")}</button>}{canOpenClients&&<Link className="bp-small" to={"/customers?pop="+profile.id}>{t("Client List")}</Link>}{data.canSeeNetwork&&<Link className="bp-small" to={"/customers?pop="+profile.id+"&connection_status=online"}>{t("Online clients")}</Link>}{headOffice&&<Link className="bp-small" to={"/pop/tariff-config?scope=pop:"+profile.id}>{t("Package Tariff Matrix")}</Link>}{canOpenClients&&<Link className="bp-small" to={"/pop/customers?tab=left&pop="+profile.id}>{copy("Left clients","চলে যাওয়া গ্রাহক")}</Link>}{canOpenWallets&&<Link className="bp-small" to={"/pop/wallets?tab=history&pop="+profile.id}>{copy("Recharge history","রিচার্জ হিস্ট্রি")}</Link>}</div>
        {!!list?.changes.some(x=>x.entity_id===String(profile.id))&&<div className="bs-changes"><h3>{copy("Change log","পরিবর্তনের লগ")}</h3><ul>{list.changes.filter(x=>x.entity_id===String(profile.id)).slice(0,20).map((x,i)=><li key={i}><b>{actionNames[x.action]??x.action}</b> · {x.actor??"—"} · {when(x.created_at)}</li>)}</ul></div>}
      </section>}
      {switching&&<PopClientSwitch key={switching.scope} name={switching.name} own={switching.own} count={switchOf.get(switching.scope)??{scope:switching.scope,running:0,stopped:0}} onClose={()=>setSwitching(null)}/>}
      {loginPop&&loginOf.has(loginPop.id)&&<PopLoginDialog name={loginPop.name} login={loginOf.get(loginPop.id)!} onClose={()=>setLoginId(null)}/>}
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
          profilesReady={!!data.profilesReady}
          setup={data.setup}
          usedCodes={data.usedCodes??[]}
          hasLogin={!!editor.record&&loginOf.has(editor.record.id)}
          onKind={headOffice&&!editor.record&&(editor.intent==="branch"||editor.intent==="pop-create")?intent=>setEditor({intent}):undefined}
          onClose={() => setEditor(null)}
        />
      )}
    </main>
  );
}
