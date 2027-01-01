import { Authenticator } from "../components/Authenticator";
import { UnifiedSearchBar } from "../components/UnifiedSearchBar";
import { useEffect, useState, type FormEvent } from "react";
import { useRevalidator } from "react-router";
import { useUiLanguage } from "../lib/use-ui-language";
import { registerBrowserPasskey } from "../lib/passkey-browser";

const tabs = [
  "Personal Information",
  "Change Password",
  "Change Mobile Number",
  "Change Email",
  "Activity Log",
  "Login History",
  "Passkey & Recovery",
] as const;
type Tab = (typeof tabs)[number];
type Profile = {
  id: number;
  name: string;
  role: string;
  first_name: string;
  last_name: string;
  birth_date: string;
  address: string;
  phone: string;
  email: string;
  lastIp: string | null;
  login_id: string | null;
  hire_date: string | null;
  is_active: number;
  photoId: number | null;
  canUploadPhoto: boolean;
};
type HistoryRow = {
  id: number;
  created_at: string;
  event: string;
  detail: string | null;
  context: string | null;
};
type HistoryPage = {rows:HistoryRow[];next:number|null};
async function requestProfile<T = {profile:Profile}>(
  query = "",
  body?: FormData,
  signal?: AbortSignal,
) {
  const response = await fetch("/api/my-profile" + query, {
    method: body ? "POST" : "GET",
    body,
    credentials: "same-origin",
    cache: "no-store",
    signal,
  });
  const data = await response.json() as T & {error?:string};
  if (!response.ok || data.error)
    throw Error(data.error || "Please try again.");
  return data;
}
function time(value: string) {
  const iso = /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/.test(value)
    ? value.replace(" ", "T") + "Z"
    : value;
  return new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Dhaka",
    dateStyle: "medium",
    timeStyle: "short",
  }).format(new Date(iso));
}
function History({ login }: { login: boolean }) {
  const { t } = useUiLanguage(),
    [dates, setDates] = useState({ from: "", to: "" }),
    [before, setBefore] = useState<number[]>([]),
    [page, setPage] = useState<{
      rows: HistoryRow[];
      next: number | null;
    } | null>(null),
    [error, setError] = useState(""),
    [query, setQuery] = useState("");
  useEffect(() => {
    const abort = new AbortController();
    setPage(null);
    setError("");
    const params = new URLSearchParams({
      history: login ? "login" : "activity",
      ...dates,
    });
    if (before.length) params.set("before", String(before.at(-1)));
    requestProfile<HistoryPage>("?" + params, undefined, abort.signal)
      .then(setPage)
      .catch((e) => {
        if (!abort.signal.aborted) setError(e.message);
      });
    return () => abort.abort();
  }, [login, dates, before]);
  const headings = login
    ? ["Time", "Event", "IP address", "Browser / device"]
    : ["Time", "Action", "Module", "Record type"];
  const rows = (page?.rows || []).filter((r) =>
    [r.event, r.detail, r.context]
      .join(" ")
      .toLowerCase()
      .includes(query.toLowerCase()),
  );
  function values(r: HistoryRow) {
    return [time(r.created_at), r.event, r.detail || "—", r.context || "—"];
  }
  function download() {
    const csv = [headings.map(t), ...rows.map(values)]
      .map((line) =>
        line
          .map(
            (v) =>
              '"' +
              String(v)
                .replace(/^[=+@\-\t\r]/, "'$&")
                .replace(/"/g, '""') +
              '"',
          )
          .join(","),
      )
      .join("\r\n");
    const url = URL.createObjectURL(
      new Blob(["\ufeff" + csv], { type: "text/csv;charset=utf-8" }),
    );
    const a = document.createElement("a");
    a.href = url;
    a.download = (login ? "login-history" : "activity-log") + ".csv";
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  return (
    <>
      <form
        className="profile-filters"
        onSubmit={(e) => {
          e.preventDefault();
          const f = new FormData(e.currentTarget);
          setBefore([]);
          setDates({ from: String(f.get("from")), to: String(f.get("to")) });
        }}
      >
        <label>
          {t("From date")}
          <input name="from" type="date" />
        </label>
        <label>
          {t("To date")}
          <input name="to" type="date" />
        </label>
        <button>{t("Apply filter")}</button>
      </form>
      <div className="profile-tools">
        <UnifiedSearchBar aria-label={t("Search this page")} placeholder={t("Search this page")} value={query} onQuery={value => setQuery(value)} />
        <button type="button" disabled={!rows.length} onClick={download}>
          CSV
        </button>
        <button
          type="button"
          disabled={!rows.length}
          onClick={() => window.print()}
        >
          {t("Print / Save PDF")}
        </button>
      </div>
      {error ? (
        <p role="alert">{t(error)}</p>
      ) : !page ? (
        <p role="status">{t("Loading…")}</p>
      ) : rows.length ? (
        <div className="profile-table">
          <table>
            <thead>
              <tr>
                {headings.map((h) => (
                  <th key={h}>{t(h)}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id}>
                  {values(r).map((v, i) => (
                    <td key={i}>{v}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p>{t("No records found")}</p>
      )}
      {(before.length > 0 || page?.next) && (
        <div className="profile-tools">
          <button
            disabled={!before.length}
            onClick={() => setBefore((list) => list.slice(0, -1))}
          >
            {t("Previous")}
          </button>
          <button
            disabled={!page?.next}
            onClick={() =>
              page?.next && setBefore((list) => [...list, page.next!])
            }
          >
            {t("Next")}
          </button>
        </div>
      )}
    </>
  );
}
function ProfileForm({
  tab,
  profile,
  refresh,
}: {
  tab: Tab;
  profile: Profile;
  refresh: () => Promise<void>;
}) {
  const { t } = useUiLanguage(),
    [busy, setBusy] = useState(false),
    [message, setMessage] = useState(""),
    [error, setError] = useState(""),
    [sent, setSent] = useState(""),
    [reauth, setReauth] = useState(false);
  const personal = tab === tabs[0],
    password = tab === tabs[1],
    channel = tab === tabs[2] ? "mobile" : "email";
  async function submit(e: FormEvent<HTMLFormElement>, photo = false) {
    e.preventDefault();
    if (busy) return;
    const form = e.currentTarget,
      body = new FormData(form);
    body.set(
      "intent",
      photo
        ? "photo"
        : personal
          ? "personal"
          : password
            ? "password"
            : sent
              ? "confirm"
              : "send",
    );
    if (!personal && !password) body.set("channel", channel);
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const result = await requestProfile<{signIn?:boolean;sent?:boolean}>("", body);
      if (result.signIn) {
        form.reset();
        setReauth(true);
        setMessage("Password updated. Sign in again.");
      } else if (result.sent) {
        setSent(String(body.get("destination")));
        form.reset();
        setMessage("Verification code sent.");
      } else {
        setSent("");
        form.reset();
        await refresh();
        setMessage("Changes saved.");
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Please try again.");
    } finally {
      setBusy(false);
    }
  }
  const currentPass = (
    <label>
      {t("Current password")}
      <input
        type="password"
        name="current_password"
        required
        autoComplete="current-password"
        maxLength={256}
      />
    </label>
  );
  return (
    <>
      <form onSubmit={submit} className="profile-form">
        <fieldset disabled={busy || reauth}>
          {personal ? (
            <>
              <label>
                {t("First name")}
                <input
                  name="first_name"
                  required
                  maxLength={80}
                  defaultValue={profile.first_name}
                />
              </label>
              <label>
                {t("Last name")}
                <input
                  name="last_name"
                  maxLength={80}
                  defaultValue={profile.last_name}
                />
              </label>
              <label>
                {t("Date of Birth")}
                <input
                  type="date"
                  name="birth_date"
                  defaultValue={profile.birth_date || ""}
                />
              </label>
              <label className="profile-wide">
                {t("Address")}
                <textarea
                  name="address"
                  rows={2}
                  maxLength={480}
                  defaultValue={profile.address || ""}
                />
              </label>
            </>
          ) : password ? (
            <>
              {currentPass}
              <label>
                {t("New password")}
                <input
                  type="password"
                  name="new_password"
                  autoComplete="new-password"
                  minLength={12}
                  maxLength={256}
                  required
                />
              </label>
              <label>
                {t("Confirm new password")}
                <input
                  type="password"
                  name="confirm_password"
                  autoComplete="new-password"
                  minLength={12}
                  maxLength={256}
                  required
                />
              </label>
            </>
          ) : (
            <>
              <label>
                {t(
                  channel === "email"
                    ? "New email address"
                    : "New mobile number",
                )}
                <input
                  key={sent || "destination"}
                  type={channel === "email" ? "email" : "tel"}
                  name="destination"
                  autoComplete={channel === "email" ? "email" : "tel"}
                  defaultValue={sent}
                  readOnly={!!sent}
                  required
                />
              </label>
              {sent ? (
                <label>
                  {t("Verification code")}
                  <input
                    name="code"
                    inputMode="numeric"
                    pattern="[0-9]{6}"
                    autoComplete="one-time-code"
                    required
                  />
                </label>
              ) : (
                currentPass
              )}
            </>
          )}
          <div className="profile-wide profile-tools">
            <button className="profile-primary">
              {t(
                personal
                  ? "Save changes"
                  : password
                    ? "Change Password"
                    : sent
                      ? "Verify and save"
                      : "Send verification code",
              )}
            </button>
            {sent && (
              <button
                type="button"
                onClick={() => {
                  setSent("");
                  setMessage("");
                  setError("");
                }}
              >
                {t("Change destination")}
              </button>
            )}
          </div>
        </fieldset>
      </form>
      {personal && profile.canUploadPhoto && (
        <form className="profile-photo-form" onSubmit={(e) => submit(e, true)}>
          <label>
            {t("Profile Photo")}
            <input
              name="file"
              type="file"
              accept="image/jpeg,image/png,image/webp"
              required
            />
          </label>
          <button disabled={busy}>{t("Upload photo")}</button>
        </form>
      )}
      {message && (
        <p role="status">
          {t(message)} {reauth && <a href="/login">{t("Sign in")}</a>}
        </p>
      )}
      {error && <p role="alert">{t(error)}</p>}
    </>
  );
}
function PasskeyEnrollment(){
  const [busy,setBusy]=useState(false),[error,setError]=useState(""),[codes,setCodes]=useState<string[]>([]);
  async function setup(event:FormEvent<HTMLFormElement>){
    event.preventDefault();if(busy||codes.length)return;
    const form=new FormData(event.currentTarget),password=String(form.get("current_password")||"");
    if(!password)return;
    setBusy(true);setError("");
    try{
      const begin=new FormData();begin.set("intent","passkey_begin");begin.set("current_password",password);
      const options=await requestProfile<{challenge:string;rpId:string;userHandle:string;userName:string}>("",begin);
      const registration=await registerBrowserPasskey(options);
      const finish=new FormData();finish.set("intent","passkey_finish");finish.set("current_password",password);finish.set("challenge",options.challenge);finish.set("registration",JSON.stringify(registration));
      const response=await requestProfile<{recoveryCodes:string[]}>("",finish);
      if(!Array.isArray(response.recoveryCodes)||response.recoveryCodes.length!==8||response.recoveryCodes.some(code=>typeof code!=="string"||!/^[0-9a-f]{32}$/.test(code)))throw Error("Enrollment result unavailable. Use authorized account recovery if already enrolled.");
      setCodes(response.recoveryCodes);
    }catch(e){setError(e instanceof Error?e.message:"Passkey setup failed.");}finally{setBusy(false);}
  }
  if(codes.length)return <section><h3>Save your 8 recovery codes now</h3><p>Each code can be used once with your password. They will not be shown again. Earlier staff sessions are revoked.</p><textarea aria-label="One-time recovery codes" readOnly rows={8} value={codes.join("\n")} style={{width:"100%",fontFamily:"monospace"}}/><button type="button" onClick={()=>void navigator.clipboard?.writeText(codes.join("\n"))}>Copy codes</button><p><a href="/login">I have saved the codes — sign in again</a></p></section>;
  return <section><p>Register a passkey on this verified HTTPS origin. Your password and biometric/security-key verification will both be required at the next login. Store the eight recovery codes privately. Setup is unavailable until the tenant security configuration and D1 migration are ready.</p><form onSubmit={setup} className="profile-form"><label>Current password<input name="current_password" type="password" autoComplete="current-password" required maxLength={256}/></label><button type="submit" disabled={busy}>{busy?"Verifying…":"Register passkey"}</button></form>{error&&<p role="alert">{error}</p>}</section>;
}

function LoginIdChange({current}:{current:string}){
  const [busy,setBusy]=useState(false),[error,setError]=useState(""),[done,setDone]=useState(false);
  async function save(event:FormEvent<HTMLFormElement>){
    event.preventDefault();if(busy)return;
    const body=new FormData(event.currentTarget);body.set("intent","login_id");
    setBusy(true);setError("");
    try{await requestProfile("",body);setDone(true);}
    catch(e){setError(e instanceof Error?e.message:"Could not change the Login ID.");}finally{setBusy(false);}
  }
  if(done)return <section><p role="status">Login ID changed. <a href="/login">Sign in again</a></p></section>;
  return <section><h3>Change Login ID</h3><form onSubmit={save} className="profile-form"><label>New Login ID<input name="login_id" defaultValue={current} required minLength={4} maxLength={32} autoComplete="username"/></label><label>Current password<input name="current_password" type="password" autoComplete="current-password" required maxLength={256}/></label><button type="submit" disabled={busy}>{busy?"Saving…":"Save Login ID"}</button></form>{error&&<p role="alert">{error}</p>}</section>;
}

export default function MyProfile() {
  const { t } = useUiLanguage(),
    [tab, setTab] = useState<Tab>(tabs[0]),
    [profile, setProfile] = useState<Profile | null>(null),
    [error, setError] = useState(""),
    revalidator = useRevalidator();
  async function refresh() {
    const result = await requestProfile();
    setProfile(result.profile);
    revalidator.revalidate();
  }
  useEffect(() => {
    const abort = new AbortController();
    requestProfile("", undefined, abort.signal)
      .then((r) => setProfile(r.profile))
      .catch((e) => {
        if (!abort.signal.aborted) setError(e.message);
      });
    return () => abort.abort();
  }, []);
  return (
    <main className="staff-profile-page">
      <header>
        <h1>{t("My Profile")}</h1>
      </header>
      {!profile ? (
        <p role={error ? "alert" : "status"}>{t(error || "Loading…")}</p>
      ) : (
        <div className="profile-layout">
          <aside className="profile-summary">
            {profile.photoId && (
              <img
                src={
                  "/api/hrm/staff-document/" + profile.photoId + "?selfPhoto=1"
                }
                alt={t("Profile Photo")}
              />
            )}
            <h2>{profile.name}</h2>
            <span>{t(profile.role.replaceAll("_", " "))}</span>
            <dl>
              {[
                ["Login ID", profile.login_id || profile.email],
                ["Status", profile.is_active ? t("Active") : t("Inactive")],
                ["Mobile Number", profile.phone],
                ["Email", profile.email],
                ["Joined on", profile.hire_date?.slice(0, 10)],
                ["Last login IP", profile.lastIp],
              ].map(([k, v]) => (
                <div key={k}>
                  <dt>{t(k!)}</dt>
                  <dd>{v || "—"}</dd>
                </div>
              ))}
            </dl>
          </aside>
          <section className="profile-detail">
            <nav aria-label={t("Profile sections")}>
              {tabs.map((item) => (
                <button
                  type="button"
                  key={item}
                  aria-current={tab === item ? "page" : undefined}
                  onClick={() => setTab(item)}
                >
                  {t(item)}
                </button>
              ))}
            </nav>
            <div className="profile-pane">
              <h2>{t(tab)}</h2>
              {tab === tabs[6] ? <div key={tab}><Authenticator/><PasskeyEnrollment/></div> : tab === tabs[4] || tab === tabs[5] ? (
                <History key={tab} login={tab === tabs[5]} />
              ) : (
                <>
                  <ProfileForm
                    key={tab}
                    tab={tab}
                    profile={profile}
                    refresh={refresh}
                  />
                  {tab === "Change Password" && ["admin", "super_admin"].includes(profile.role) && (
                    <LoginIdChange current={profile.login_id || ""} />
                  )}
                </>
              )}
            </div>
          </section>
        </div>
      )}
    </main>
  );
}
