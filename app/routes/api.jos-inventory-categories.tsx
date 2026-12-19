import {inventoryPolicy,inventoryUnavailable,inventoryProjectionPolicy} from "../lib/inventory-usage-policy.server";
import {inventoryGlobalAccess,inventoryProjectionFilter} from "../lib/inventory-workspace-scope.server";
import type { LoaderFunctionArgs } from "react-router";
import { getStaffSession, hasPermission, type AuthEnv } from "../lib/auth.server";

// Phase 2: read-only category summary; reuses the certified branch stock schema.
export async function loader({ context, request }: LoaderFunctionArgs) {
  const env = context.cloudflare.env as AuthEnv & { DB: D1Database };
  const session = await getStaffSession(env, request);
  if (!session) return Response.json({ success: false, error: "Authentication required" }, { status: 401, headers: { "Cache-Control": "no-store" } });
  const elevated = await inventoryGlobalAccess(env as AuthEnv,session);
  if (!elevated && !hasPermission(session, "inventory.view")) return Response.json({ success: false, error: "Permission denied" }, { status: 403, headers: { "Cache-Control": "no-store" } });
  const raw = new URL(request.url).searchParams.get("branch_id");
  if (raw !== null && (!/^[1-9]\d*$/.test(raw) || !Number.isSafeInteger(Number(raw)))) return Response.json({ success: false, error: "Invalid branch_id" }, { status: 400 });
  const branchId = raw === null ? null : Number(raw);
  try {
    const {settings,tenant}=await inventoryPolicy(env as AuthEnv);
    if(!settings.flags.inventory)return inventoryUnavailable();
    const scope = elevated
      ? await env.DB.prepare("SELECT id FROM jos_inventory_branches WHERE active=1 LIMIT 500").all<{ id: number }>()
      : await env.DB.prepare("SELECT b.id FROM jos_inventory_branches b JOIN jos_inventory_staff_branches sb ON sb.branch_id=b.id WHERE sb.staff_id=? AND b.active=1 LIMIT 500").bind(session.staffId).all<{ id: number }>();
    const authorized = scope.results.map(b => b.id).filter(id=>!settings.hiddenBranchIds.includes(id));
    if (authorized.length >= 500) return Response.json({ success: false, error: "Branch scope exceeds safe query limit" }, { status: 422 });
    if (branchId !== null && !authorized.includes(branchId)) return Response.json({ success: false, error: "Branch access denied" }, { status: 403 });
    const ids = branchId === null ? authorized : [branchId];
    if (!ids.length) return Response.json({ success: true, categories: [] }, { headers: { "Cache-Control": "no-store" } });
    const filter=await inventoryProjectionFilter(env,"i");
    const visibility=inventoryProjectionPolicy(settings,tenant,!!filter.sql);
    const result = await env.DB.prepare(`SELECT i.category AS name, COUNT(DISTINCT i.id) AS products,
      COALESCE(SUM(bs.quantity), 0) AS on_hand, COALESCE(SUM(bs.reserved_quantity), 0) AS reserved
      FROM jos_inventory_branch_stock bs JOIN inventory_items i ON i.id=bs.inventory_item_id
      WHERE bs.branch_id IN (SELECT value FROM json_each(?))${filter.sql}${visibility.sql}
      GROUP BY i.category ORDER BY i.category LIMIT 500`).bind(JSON.stringify(ids),...filter.bindings,...visibility.bindings).all();
    return Response.json({ success: true, categories: result.results }, { headers: { "Cache-Control": "no-store" } });
  } catch {
    return Response.json({ success: false, error: "Inventory category summary unavailable" }, { status: 503, headers: { "Cache-Control": "no-store" } });
  }
}
