import {inventoryGlobalAccess,inventoryProjectionFilter} from "../lib/inventory-workspace-scope.server";
import type { LoaderFunctionArgs } from "react-router";
import { getStaffSession, hasPermission, type AuthEnv } from "../lib/auth.server";

// Read-only endpoint until migrations and transactional write paths are certified.
export async function loader({ context, request }: LoaderFunctionArgs) {
  const env = context.cloudflare.env as Env;
  const session = await getStaffSession(env as AuthEnv, request);
  if (!session) return Response.json({ success: false, error: "Authentication required" }, { status: 401 });
  const elevated = await inventoryGlobalAccess(env as AuthEnv,session);
  if (!elevated && !hasPermission(session, "inventory.view")) {
    return Response.json({ success: false, error: "Inventory view permission required" }, { status: 403 });
  }
  const url = new URL(request.url);
  const rawBranch = url.searchParams.get("branch_id");
  if (rawBranch !== null && !/^[1-9]\d*$/.test(rawBranch)) {
    return Response.json({ success: false, error: "Invalid branch_id" }, { status: 400 });
  }
  const branchId = rawBranch === null ? null : Number(rawBranch);
  if (branchId !== null && !Number.isSafeInteger(branchId)) {
    return Response.json({ success: false, error: "Invalid branch_id" }, { status: 400 });
  }
  try {
    // Non-admin staff must have an explicit branch assignment, even without a filter.
    const authorizedBranches = elevated
      ? await env.DB.prepare("SELECT id, name, code FROM jos_inventory_branches WHERE active=1 ORDER BY name LIMIT 500").all()
      : await env.DB.prepare("SELECT b.id,b.name,b.code FROM jos_inventory_branches b JOIN jos_inventory_staff_branches sb ON sb.branch_id=b.id WHERE sb.staff_id=? AND b.active=1 ORDER BY b.name LIMIT 500").bind(session.staffId).all();
    const branches = authorizedBranches.results as Array<{ id: number; name: string; code: string }>;
    if (branches.length >= 500) {
      return Response.json({ success: false, error: "Branch scope exceeds safe query limit; contact administrator" }, { status: 422, headers: { "Cache-Control": "no-store" } });
    }
    if (branchId !== null && !branches.some(b => b.id === branchId)) {
      return Response.json({ success: false, error: "Branch access denied" }, { status: 403 });
    }
    const selected = branchId === null ? branches.map(b => b.id) : [branchId];
    if (!selected.length) return Response.json({ success: true, branches, items: [] }, { headers: { "Cache-Control": "no-store" } });
    const filter=await inventoryProjectionFilter(env as AuthEnv,"i");
    const rows = await env.DB.prepare(
      `SELECT i.id,i.name,i.sku,i.category,i.unit,i.min_quantity,
       SUM(bs.quantity) AS quantity,SUM(bs.reserved_quantity) AS reserved_quantity
       FROM jos_inventory_branch_stock bs JOIN inventory_items i ON i.id=bs.inventory_item_id
       WHERE bs.branch_id IN (SELECT value FROM json_each(?))${filter.sql}
       GROUP BY i.id,i.name,i.sku,i.category,i.unit,i.min_quantity
       ORDER BY i.name LIMIT 500`
    ).bind(JSON.stringify(selected),...filter.bindings).all();
    return Response.json({ success: true, branches, items: rows.results }, { headers: { "Cache-Control": "no-store" } });
  } catch {
    return Response.json({ success: false, error: "Inventory branch schema is not yet available" }, { status: 503 });
  }
}
