import { UnifiedSearchBar } from "../components/UnifiedSearchBar";
import { useState } from "react";
import { useUiLanguage } from "../lib/use-ui-language";
import { Form, useLoaderData } from "react-router";
import type { LoaderFunctionArgs } from "react-router";
import { getStaffSession, hasPermission, type AuthEnv } from "../lib/auth.server";

const PAGE_SIZE = 40;
export async function loader({ context, request }: LoaderFunctionArgs) {
  const env = context.cloudflare.env as AuthEnv;
  const staff = await getStaffSession(env, request);
  if (!staff) throw new Response("Unauthorized", { status: 401 });
  if (!hasPermission(staff, "customers.portal.manage")) throw new Response("Forbidden", { status: 403 });
  const url = new URL(request.url), q = (url.searchParams.get("q") || "").trim().slice(0, 100);
  const page = Math.max(1, Math.floor(Number(url.searchParams.get("page")) || 1));
  const where = q ? "WHERE c.archived_at IS NULL AND (c.name LIKE ? OR c.phone LIKE ? OR c.client_code LIKE ? OR c.username LIKE ?)" : "WHERE c.archived_at IS NULL";
  const params = q ? [`%${q}%`, `%${q}%`, `%${q}%`, `%${q}%`] : [];
  const totalRow = await env.DB.prepare(`SELECT COUNT(*) AS n FROM customers c ${where}`).bind(...params).first<any>();
  const total = Number(totalRow?.n || 0), pages = Math.max(1, Math.ceil(total / PAGE_SIZE)), current = Math.min(page, pages);
  const result = await env.DB.prepare(`SELECT c.id,c.client_code,c.username,c.name,c.phone,c.status,a.customer_id AS portal_customer_id,a.is_enabled,a.password_changed_at FROM customers c LEFT JOIN customer_portal_auth a ON a.customer_id=c.id ${where} ORDER BY c.name,c.id LIMIT ? OFFSET ?`).bind(...params, PAGE_SIZE, (current - 1) * PAGE_SIZE).all<any>();
  return { customers: result.results || [], q, page: current, pages, total };
}

export default function ClientPortalManage() {
  const {t}=useUiLanguage();
  const { customers, q, page, pages, total } = useLoaderData<typeof loader>();
  const [busy, setBusy] = useState<number | null>(null), [notice, setNotice] = useState("");
  async function update(customerId: number, intent: "enable" | "disable" | "set-password", password?: string) {
    setBusy(customerId); setNotice("");
    try {
      const response = await fetch("/api/client-portal/credentials", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ customerId, intent, ...(password ? { password } : {}) }) });
      const body = await response.json() as any;
      if (!response.ok) throw new Error(body.error || "Could not update portal access");
      setNotice(body.message || "Updated"); window.location.reload();
    } catch (error) { setNotice(error instanceof Error ? error.message : "Request failed"); }
    finally { setBusy(null); }
  }
  return <main className="erp-fluid-workspace" style={{ color: "var(--color-text-main,var(--jos-ink))" }}>
    <header style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 12, marginBottom: 14 }}><div><small style={{ color: "var(--jos-muted)" }}>{t("Settings / Client")}</small><h1 style={{ margin: "4px 0", fontSize: 23 }}>{t("Client Portal Manage")}</h1><div style={{ color: "var(--jos-muted)", fontSize: 13 }}>{t("Set or reset credentials and manage portal access. Passwords are never displayed after saving.")}</div></div><b>{total.toLocaleString("en-BD")} {t("clients")}</b></header>
    {notice && <div role="status" style={{ marginBottom: 12, padding: 10, borderRadius: 8, background: "#edf7fa" }}>{t(notice)}</div>}
    <section style={{ background: "var(--bg-surface,var(--jos-paper))", border: "1px solid var(--workspace-soft-border,var(--surface-border,var(--jos-line)))", borderRadius: 12, padding: 14, marginBottom: 12 }}><Form method="get" style={{ display: "flex", gap: 8, flexWrap: "wrap" }}><UnifiedSearchBar name="q" defaultValue={q} placeholder={t("Search client name, code, phone, PPPoE")} />{q && <a href="/modules/client-portal-manage" style={buttonStyle}>{t("Clear")}</a>}</Form></section>
    <section style={{ background: "var(--bg-surface,var(--jos-paper))", border: "1px solid var(--workspace-soft-border,var(--surface-border,var(--jos-line)))", borderRadius: 12, overflowX: "auto" }}><table style={{ width: "100%", minWidth: 900, borderCollapse: "collapse", fontSize: 13 }}><thead><tr style={{ background: "#21445e", color: "white", textAlign: "left" }}>{["Code / PPPoE", "Client", "Phone", "Client Status", "Portal Access", "Password", "Actions"].map(x => <th key={x} style={th}>{t(x)}</th>)}</tr></thead><tbody>{customers.map((c: any) => <tr key={c.id}>
      <td style={td}>{c.client_code || "—"}<small style={{ display: "block", color: "var(--jos-muted)" }}>{c.username || `#${c.id}`}</small></td><td style={td}>{c.name}</td><td style={td}>{c.phone || "—"}</td><td style={td}>{t(String(c.status).charAt(0).toUpperCase()+String(c.status).slice(1))}</td><td style={td}>{!c.portal_customer_id ? t("Not configured") : c.is_enabled ? t("Enabled") : t("Disabled")}</td><td style={td}>{c.password_changed_at ? String(c.password_changed_at).slice(0, 10) : "—"}</td><td style={td}>
        <div style={{ display: "flex", alignItems: "center", flexWrap: "wrap", gap: 6 }}><form onSubmit={e => { e.preventDefault(); const fd = new FormData(e.currentTarget); const password = String(fd.get("password") || ""); if (password.length < 12) { setNotice("Password must contain at least 12 characters."); return; } void update(c.id, "set-password", password); e.currentTarget.reset(); }} style={{ display: "flex", gap: 5 }}><input type="password" name="password" minLength={12} maxLength={256} autoComplete="new-password" required placeholder={t("New password")} style={{ ...inputStyle, width: 150, minWidth: 120 }}/><button disabled={busy === c.id} style={buttonStyle}>{c.portal_customer_id ? t("Reset") : t("Set")} {t("password")}</button></form>{c.portal_customer_id && <button disabled={busy === c.id || (!c.is_enabled && c.status !== "active")} onClick={() => void update(c.id, c.is_enabled ? "disable" : "enable")} style={buttonStyle}>{c.is_enabled ? t("Disable") : t("Enable")}</button>}</div>
      </td></tr>)}{!customers.length && <tr><td colSpan={7} style={{ ...td, textAlign: "center", padding: 25 }}>{t("No clients found.")}</td></tr>}</tbody></table>
      <footer style={{ display: "flex", justifyContent: "space-between", padding: 12, fontSize: 13 }}><span>{t("Page")} {page} {t("of")} {pages}</span><span style={{ display: "flex", gap: 12 }}><a href={`?q=${encodeURIComponent(q)}&page=${Math.max(1,page-1)}`}>{t("Previous")}</a><a href={`?q=${encodeURIComponent(q)}&page=${Math.min(pages,page+1)}`}>{t("Next")}</a></span></footer>
    </section>
  </main>;
}
const inputStyle: React.CSSProperties = { padding: "9px 10px", border: "1px solid var(--workspace-soft-border,var(--surface-border,var(--jos-line)))", borderRadius: 7, minWidth: 240 };
const buttonStyle: React.CSSProperties = { padding: "9px 11px", border: 0, borderRadius: 7, background:"var(--workspace-action-bg,var(--color-primary,var(--jos-action)))", color:"var(--workspace-action-text,var(--color-on-primary,#fff))", fontWeight: 700, textDecoration: "none", cursor: "pointer" };
const th: React.CSSProperties = { padding: 10, whiteSpace: "nowrap" };
const td: React.CSSProperties = { padding: 10, borderTop: "1px solid #e8edf1", verticalAlign: "middle" };
