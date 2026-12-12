import { StudioTable } from "../components/StudioTable";
import { UnifiedSearchBar } from "../components/UnifiedSearchBar";
import { useEffect, useState } from "react";
import type { LoaderFunctionArgs } from "react-router";
import { Link,useLoaderData } from "react-router";
import {useUiLanguage} from "../lib/use-ui-language";
import { getStaffSession, hasPermission, type AuthEnv } from "../lib/auth.server";

type Branch = { id: number; name: string; code: string };
type StockItem = { id: number; name: string; sku: string | null; category: string; unit: string; min_quantity: number; quantity: number; reserved_quantity: number };
type SerialUnit = { id: number; product_name: string; serial_number: string; mac_address: string | null; status: string; warranty_expires_at: string | null };
type CategorySummary = { name: string; products: number; on_hand: number; reserved: number };
type StockResponse = { success: boolean; branches?: Branch[]; items?: StockItem[]; error?: string };

export async function loader({ context, request }: LoaderFunctionArgs) {
  const session = await getStaffSession(context.cloudflare.env as AuthEnv, request);
  if (!session) throw new Response("Authentication required", { status: 401 });
  const allowed = session.role === "admin" || session.role === "super_admin" || hasPermission(session, "inventory.view");
  if (!allowed) throw new Response("Inventory view permission required", { status: 403 });
  return { canView: true, canSell:hasPermission(session,"inventory.pos.manage") };
}

function csvCell(value: string | number): string {
  const raw = String(value);
  const safe = /^[\s\u0000-\u001f]*[=+@-]/.test(raw) ? "'" + raw : raw;
  return '"' + safe.replace(/"/g, '""') + '"';
}

export default function JosInventory() {
  const {t}=useUiLanguage();
  const {canSell}=useLoaderData<typeof loader>();
  const [branch, setBranch] = useState("");
  const [search, setSearch] = useState("");
  const [categories, setCategories] = useState<CategorySummary[]>([]);
  const [categoryError, setCategoryError] = useState("");
  const [serials, setSerials] = useState<SerialUnit[]>([]);
  const [serialError, setSerialError] = useState("");
  const [lowOnly, setLowOnly] = useState(false);
  const [branches, setBranches] = useState<Branch[]>([]);
  const [items, setItems] = useState<StockItem[]>([]);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    fetch("/api/jos-inventory" + (branch ? "?branch_id=" + encodeURIComponent(branch) : ""), { credentials: "same-origin", signal: controller.signal })
      .then(async response => {
        const data = await response.json() as StockResponse;
        if (!response.ok || !data.success) throw new Error(data.error || "Inventory unavailable");
        setBranches(data.branches || []);
        setItems(data.items || []);
        setError("");
      })
      .catch(err => { if (!controller.signal.aborted) { setError(err instanceof Error ? err.message : "Inventory unavailable"); setItems([]); } })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    fetch("/api/jos-inventory/categories" + (branch ? "?branch_id=" + encodeURIComponent(branch) : ""), { credentials: "same-origin", signal: controller.signal })
      .then(async response => {
        const data = await response.json() as { success: boolean; categories?: CategorySummary[]; error?: string };
        if (!response.ok || !data.success) throw new Error(data.error || "Category summary unavailable");
        setCategories(data.categories || []);
        setCategoryError("");
      })
      .catch(err => { if (!controller.signal.aborted) { setCategories([]); setCategoryError(err instanceof Error ? err.message : "Category summary unavailable"); } });
    fetch("/api/jos-inventory/serials" + (branch ? "?branch_id=" + encodeURIComponent(branch) : ""), { credentials: "same-origin", signal: controller.signal })
      .then(async response => { const data = await response.json() as { success: boolean; units?: SerialUnit[]; error?: string }; if (!response.ok || !data.success) throw new Error(data.error || "Serial registry unavailable"); setSerials(data.units || []); setSerialError(""); })
      .catch(err => { if (!controller.signal.aborted) { setSerials([]); setSerialError(err instanceof Error ? err.message : "Serial registry unavailable"); } });
    return () => controller.abort();
  }, [branch]);
  const visibleItems = items.filter(i => (!lowOnly || i.quantity - i.reserved_quantity <= i.min_quantity) && (!search.trim() || [i.name, i.sku || "", i.category].some(v => v.toLowerCase().includes(search.trim().toLowerCase()))));
  function exportCsv() {
    const rows = [
      ["Product", "SKU", "Category", "On hand", "Reserved", "Available", "Unit"],
      ...visibleItems.map(i => [i.name, i.sku || "", i.category, i.quantity, i.reserved_quantity, i.quantity - i.reserved_quantity, i.unit])
    ];
    const csv = "\uFEFF" + rows.map(row => row.map(csvCell).join(",")).join("\r\n");
    const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = "jos-inventory-stock.csv";
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  return <main className="mx-auto max-w-7xl space-y-6 p-4 sm:p-6">
    <header><h1 className="text-2xl font-bold">{t("JOS Inventory")}</h1>{canSell&&<Link to="/inventory/pos">Point of sale &amp; stock receipts</Link>}</header>
    <section className="rounded-xl border bg-white p-4">
      <label htmlFor="jos-branch" className="mb-2 block font-semibold">{t("Branch / POP")}</label>
      <select id="jos-branch" className="w-full rounded-lg border p-2 sm:max-w-sm" value={branch} onChange={e => setBranch(e.target.value)}>
        <option value="">{t("All authorized branches")}</option>
        {branches.map(b => <option key={b.id} value={b.id}>{b.name} ({b.code})</option>)}
      </select>
    </section>
    <section className="flex flex-wrap items-center gap-3 rounded-xl border bg-white p-4">
      <label htmlFor="jos-stock-search" className="sr-only">{t("Search inventory")}</label>
      <UnifiedSearchBar id="jos-stock-search" value={search} onQuery={value => setSearch(value)} placeholder={t("Search product, SKU or category")} className="min-w-0 flex-1 rounded-lg border p-2" />
      <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={lowOnly} onChange={e => setLowOnly(e.target.checked)} />{t("Low stock only")}</label>
      <button type="button" disabled={loading || !!error} onClick={exportCsv} className="rounded-lg bg-blue-800 px-4 py-2 font-semibold text-white disabled:opacity-50">{t("Export filtered CSV")}</button>
    </section>
    {loading ? <p role="status">{t("Loading inventory…")}</p> : error ? <p role="alert" className="rounded-lg border p-4 text-red-700">{t(error)}</p> :
      <section className="overflow-x-auto rounded-xl border bg-white">
        <StudioTable tableId="t1" className="w-full min-w-[640px] text-left text-sm">
          <thead className="bg-slate-100"><tr><th className="p-3">{t("Product")}</th><th className="p-3">{t("SKU")}</th><th className="p-3">{t("Category")}</th><th className="p-3">{t("On hand")}</th><th className="p-3">{t("Reserved")}</th><th className="p-3">{t("Available")}</th></tr></thead>
          <tbody>{visibleItems.map(i => <tr key={i.id} className="border-t"><td className="p-3 font-medium">{i.name}</td><td className="p-3">{i.sku || "—"}</td><td className="p-3">{i.category}</td><td className="p-3">{i.quantity} {i.unit}</td><td className="p-3">{i.reserved_quantity}</td><td className="p-3">{i.quantity - i.reserved_quantity}</td></tr>)}</tbody>
        </StudioTable>
        {visibleItems.length === 0 && <p className="p-4 text-slate-600">{t("No stock records for the selected branches.")}</p>}
      </section>}
    <section className="overflow-x-auto rounded-xl border bg-white">
      <h2 className="p-4 text-lg font-bold">{t("Category Summary")}</h2>
      {categoryError ? <p role="alert" className="p-4 text-red-700">{t(categoryError)}</p> :
      <StudioTable tableId="t2" className="w-full min-w-[520px] text-left text-sm">
        <thead className="bg-slate-100"><tr><th className="p-3">{t("Category")}</th><th className="p-3">{t("Products")}</th><th className="p-3">{t("On hand")}</th><th className="p-3">{t("Reserved")}</th><th className="p-3">{t("Available")}</th></tr></thead>
        <tbody>{categories.filter(v => !search.trim() || v.name.toLowerCase().includes(search.trim().toLowerCase())).map(v => <tr key={v.name} className="border-t"><td className="p-3 font-medium">{v.name}</td><td className="p-3">{v.products}</td><td className="p-3">{v.on_hand}</td><td className="p-3">{v.reserved}</td><td className="p-3">{v.on_hand - v.reserved}</td></tr>)}</tbody>
      </StudioTable>}
      {!categoryError && !categories.length && <p className="p-4 text-slate-600">{t("No categories recorded for the selected branches.")}</p>}
    </section>
    <section className="overflow-x-auto rounded-xl border bg-white">
      <h2 className="p-4 text-lg font-bold">{t("Serial / MAC Device Registry")}</h2>
      {serialError ? <p role="alert" className="p-4 text-red-700">{t(serialError)}</p> :
      <StudioTable tableId="t3" className="w-full min-w-[640px] text-left text-sm">
        <thead className="bg-slate-100"><tr><th className="p-3">{t("Device")}</th><th className="p-3">{t("Serial")}</th><th className="p-3">{t("MAC")}</th><th className="p-3">{t("Status")}</th><th className="p-3">{t("Warranty expires")}</th></tr></thead>
        <tbody>{serials.filter(u => !search.trim() || [u.product_name,u.serial_number,u.mac_address || ""].some(v => v.toLowerCase().includes(search.trim().toLowerCase()))).map(u => <tr key={u.id} className="border-t"><td className="p-3">{u.product_name}</td><td className="p-3">{u.serial_number}</td><td className="p-3">{u.mac_address || "—"}</td><td className="p-3">{t(u.status)}</td><td className="p-3">{u.warranty_expires_at || "—"}</td></tr>)}</tbody>
      </StudioTable>}
      {!serialError && !serials.length && <p className="p-4 text-slate-600">{t("No serial devices recorded.")}</p>}
    </section>
  </main>;
}
