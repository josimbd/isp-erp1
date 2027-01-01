import { useEffect, useRef, useState } from "react";
import { useUiLanguage } from "../lib/use-ui-language";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { useFetcher, useLoaderData, useRevalidator } from "react-router";
import { getStaffSession, isSameOrigin, type AuthEnv } from "../lib/auth.server";

type NoticeScope = "global" | "zone" | "sub-zone" | "box";
function requireAdmin(role: string | null | undefined) {
  if (role !== "admin" && role !== "super_admin") throw new Response("Administrator access required", { status: 403 });
}
const activeStatuses = ["open", "in_progress", "pending"] as const;
const allowedSeverities = new Set(["info", "warning", "critical"]);
const allowedScopes = new Set<NoticeScope>(["global", "zone", "sub-zone", "box"]);

export async function loader({ context, request }: LoaderFunctionArgs) {
  const env = context.cloudflare.env as Env & AuthEnv;
  const session = await getStaffSession(env, request);
  requireAdmin(session?.role);
  const [notices, scopes] = await Promise.all([
    env.DB.prepare("SELECT id,title,body,severity,scope_type,scope_id,starts_at,ends_at,is_active,created_at,updated_at FROM customer_portal_announcements ORDER BY is_active DESC,created_at DESC LIMIT 200").all(),
    env.DB.prepare("SELECT id,name,category,parent_id FROM config_options WHERE category IN ('zone','sub-zone','box') AND status='active' ORDER BY category,name").all(),
  ]);
  return { notices: notices.results || [], scopes: scopes.results || [] };
}

export async function action({ context, request }: ActionFunctionArgs) {
  const headers = { "Cache-Control": "no-store" };
  if (request.method !== "POST" || !isSameOrigin(request)) return Response.json({ success: false, error: "Invalid request" }, { status: 403, headers });
  const env = context.cloudflare.env as Env & AuthEnv;
  const session = await getStaffSession(env, request);
  if (!session) return Response.json({ success: false, error: "Administrator access required" }, { status: 403, headers });
  requireAdmin(session.role);
  let input: unknown;
  try { input = await request.json(); } catch { return Response.json({ success: false, error: "Invalid request body" }, { status: 400, headers }); }
  if (!input || typeof input !== "object" || Array.isArray(input)) return Response.json({ success: false, error: "Invalid request body" }, { status: 400, headers });
  const body = input as Record<string, unknown>;

  if (body.intent === "toggle") {
    const id = Number(body.id);
    if (!Number.isSafeInteger(id) || id <= 0) return Response.json({ success: false, error: "Invalid notice" }, { status: 400, headers });
    const existing = await env.DB.prepare("SELECT id,is_active FROM customer_portal_announcements WHERE id=?").bind(id).first<{ id: number; is_active: number }>();
    if (!existing) return Response.json({ success: false, error: "Notice not found" }, { status: 404, headers });
    const next = Number(existing.is_active) === 1 ? 0 : 1;
    await env.DB.batch([
      env.DB.prepare("UPDATE customer_portal_announcements SET is_active=?,updated_at=datetime('now') WHERE id=?").bind(next, id),
      env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,before_json,after_json) VALUES(?,'portal.announcement.status_changed','portal','customer_portal_announcement',?,?,?)")
        .bind(session.staffId, String(id), JSON.stringify({ is_active: existing.is_active }), JSON.stringify({ is_active: next })),
    ]);
    return Response.json({ success: true, message: next ? "Notice enabled" : "Notice paused" }, { headers });
  }

  if (body.intent !== "create") return Response.json({ success: false, error: "Unsupported operation" }, { status: 400, headers });
  const title = typeof body.title === "string" ? body.title.trim() : "";
  const text = typeof body.body === "string" ? body.body.trim() : "";
  const severity = String(body.severity || "info");
  const scopeType = String(body.scope_type || "global") as NoticeScope;
  const scopeId = scopeType === "global" ? null : Number(body.scope_id);
  const startsAt = body.starts_at == null || body.starts_at === "" ? null : String(body.starts_at);
  const endsAt = body.ends_at == null || body.ends_at === "" ? null : String(body.ends_at);
  const validDate = (value: string | null) => value === null || (!Number.isNaN(Date.parse(value)) && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value));
  if (!title || title.length > 160 || !text || text.length > 4000 || !allowedSeverities.has(severity) || !allowedScopes.has(scopeType)) {
    return Response.json({ success: false, error: "Title, message, severity and valid scope are required" }, { status: 400, headers });
  }
  if (scopeType !== "global" && (!Number.isSafeInteger(scopeId) || Number(scopeId) <= 0)) {
    return Response.json({ success: false, error: "Choose a valid area" }, { status: 400, headers });
  }
  if (!validDate(startsAt) || !validDate(endsAt) || (startsAt && endsAt && Date.parse(startsAt) > Date.parse(endsAt))) {
    return Response.json({ success: false, error: "Choose valid notice dates" }, { status: 400, headers });
  }
  if (scopeType !== "global") {
    const scope = await env.DB.prepare("SELECT id FROM config_options WHERE id=? AND category=? AND status='active'").bind(scopeId, scopeType).first();
    if (!scope) return Response.json({ success: false, error: "Selected area is unavailable" }, { status: 400, headers });
  }
  const result = await env.DB.prepare("INSERT INTO customer_portal_announcements(title,body,severity,scope_type,scope_id,starts_at,ends_at,created_by_staff_id) VALUES(?,?,?,?,?,?,?,?)")
    .bind(title, text, severity, scopeType, scopeId, startsAt, endsAt, session.staffId).run();
  const id = Number(result.meta?.last_row_id || 0);
  try {
    await env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(?,'portal.announcement.created','portal','customer_portal_announcement',?,?)")
      .bind(session.staffId, String(id), JSON.stringify({ title, severity, scope_type: scopeType, scope_id: scopeId })).run();
  } catch (error) {
    console.error("Portal announcement audit write failed", { noticeId: id, error });
  }
  return Response.json({ success: true, message: "Notice created" }, { status: 201, headers });
}

const inputStyle: React.CSSProperties = { width: "100%", padding: "9px 10px", border: "1px solid var(--workspace-soft-border,var(--surface-border,var(--jos-line)))", borderRadius: 7, background: "var(--bg-surface,var(--jos-paper))", color: "var(--color-text-main,var(--jos-ink))" };
const cardStyle: React.CSSProperties = { background: "var(--bg-surface,var(--jos-paper))", border: "1px solid var(--workspace-soft-border,var(--surface-border,var(--jos-line)))", borderRadius: 11, padding: 16 };

export default function PortalNoticesPage() {
  const { t } = useUiLanguage();
  const { notices, scopes } = useLoaderData<typeof loader>();
  const fetcher = useFetcher<any>();
  const revalidator = useRevalidator();
  const formRef = useRef<HTMLFormElement>(null);
  const [message, setMessage] = useState("");
  useEffect(() => {
    if (!fetcher.data) return;
    setMessage(fetcher.data.message || fetcher.data.error || "");
    if (fetcher.data.success) {
      if (fetcher.data.message === "Notice created") formRef.current?.reset();
      revalidator.revalidate();
    }
  }, [fetcher.data]);

  function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const selectedScope = String(form.get("scope") || "global");
    const [scope_type, scopeIdText] = selectedScope === "global" ? ["global", ""] : selectedScope.split(":");
    const toIso = (value: FormDataEntryValue | null) => {
      if (!value) return null;
      const date = new Date(String(value));
      return Number.isFinite(date.getTime()) ? date.toISOString() : null;
    };
    fetcher.submit({
      intent: "create",
      title: String(form.get("title") || ""),
      body: String(form.get("body") || ""),
      severity: String(form.get("severity") || "info"),
      scope_type,
      scope_id: scopeIdText,
      starts_at: toIso(form.get("starts_at")),
      ends_at: toIso(form.get("ends_at")),
    }, { method: "post", encType: "application/json" });
  }

  const scopeName = (notice: any) => notice.scope_type === "global"
    ? t("Global")
    : scopes.find((scope: any) => Number(scope.id) === Number(notice.scope_id))?.name || t("Area unavailable");

  return <main className="erp-fluid-workspace" style={{ color: "var(--color-text-main,var(--jos-ink))" }}>
    <header style={{ display: "flex", justifyContent: "space-between", gap: 12, alignItems: "center", flexWrap: "wrap", marginBottom: 14 }}>
      <div><h1 style={{ margin: 0, fontSize: 24 }}>{t("Customer Portal Notices")}</h1><p style={{ margin: "4px 0 0", color: "var(--jos-muted)", fontSize: 13 }}>{t("Broadcast global or area-specific service and maintenance notices.")}</p></div>
      <span style={{ fontSize: 12, color: "var(--jos-muted)" }}>{t("Admin only · append-only creation · pause instead of delete")}</span>
    </header>
    <section style={cardStyle}>
      <h2 style={{ fontSize: 16, margin: "0 0 12px" }}>{t("Create Notice")}</h2>
      <form ref={formRef} onSubmit={submit} style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(190px,1fr))", gap: 10, alignItems: "end" }}>
        <label style={{ fontSize: 12, fontWeight: 700 }}>{t("Title")}<input name="title" required maxLength={160} style={{ ...inputStyle, display: "block", marginTop: 5 }} /></label>
        <label style={{ fontSize: 12, fontWeight: 700 }}>{t("Severity")}<select name="severity" style={{ ...inputStyle, display: "block", marginTop: 5 }}><option value="info">{t("Information")}</option><option value="warning">{t("Warning")}</option><option value="critical">{t("Critical")}</option></select></label>
        <label style={{ fontSize: 12, fontWeight: 700 }}>{t("Area")}<select name="scope" style={{ ...inputStyle, display: "block", marginTop: 5 }}><option value="global">{t("Global")}</option>{scopes.map((scope: any) => <option key={scope.id} value={scope.category + ":" + scope.id}>{t(String(scope.category))}: {scope.name}</option>)}</select></label>
        <label style={{ fontSize: 12, fontWeight: 700 }}>{t("Starts at (optional)")}<input type="datetime-local" name="starts_at" style={{ ...inputStyle, display: "block", marginTop: 5 }} /></label>
        <label style={{ fontSize: 12, fontWeight: 700 }}>{t("Ends at (optional)")}<input type="datetime-local" name="ends_at" style={{ ...inputStyle, display: "block", marginTop: 5 }} /></label>
        <label style={{ fontSize: 12, fontWeight: 700, gridColumn: "1/-1" }}>{t("Message")}<textarea name="body" required maxLength={4000} rows={4} style={{ ...inputStyle, display: "block", marginTop: 5, resize: "vertical" }} /></label>
        <button disabled={fetcher.state !== "idle"} style={{ padding: "10px 14px", border: 0, borderRadius: 7, background: "#21465e", color: "#fff", fontWeight: 700 }}>{fetcher.state !== "idle" ? t("Saving…") : t("Publish notice")}</button>
      </form>
      {message && <p role="status" style={{ fontSize: 13, color: fetcher.data?.success ? "#087443" : "#b42318" }}>{t(message)}</p>}
    </section>
    <section style={{ ...cardStyle, marginTop: 14 }}>
      <h2 style={{ fontSize: 16, margin: "0 0 12px" }}>{t("Recent notices")}</h2>
      {notices.length ? <div style={{ display: "grid", gap: 8 }}>{notices.map((notice: any) => <article key={notice.id} style={{ border: "1px solid #e6edf3", borderRadius: 9, padding: 12, display: "flex", gap: 12, justifyContent: "space-between", alignItems: "center", flexWrap: "wrap" }}>
        <div style={{ minWidth: 220, flex: 1 }}><strong>{notice.title}</strong><div style={{ fontSize: 12, color: "var(--color-text-main,var(--jos-ink))", whiteSpace: "pre-wrap", marginTop: 4 }}>{notice.body}</div><small style={{ color: "#748397" }}>{t(String(notice.severity))} · {scopeName(notice)} · {notice.created_at}</small></div>
        <button type="button" disabled={fetcher.state !== "idle"} onClick={() => fetcher.submit({ intent: "toggle", id: String(notice.id) }, { method: "post", encType: "application/json" })} style={{ padding: "8px 12px", border: "1px solid var(--workspace-soft-border,var(--surface-border,var(--jos-line)))", borderRadius: 7, background: notice.is_active ? "#fff7ed" : "#ecfdf5", color: notice.is_active ? "#9a3412" : "#166534", fontWeight: 700 }}>{notice.is_active ? t("Pause") : t("Resume")}</button>
      </article>)}</div> : <p style={{ color: "var(--jos-muted)", fontSize: 13 }}>{t("No customer portal notices have been created.")}</p>}
    </section>
  </main>;
}
