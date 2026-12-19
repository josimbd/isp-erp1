import {inventoryPolicy,inventoryUnavailable,inventoryProjectionPolicy} from "../lib/inventory-usage-policy.server";
import {inventoryGlobalAccess,inventoryProjectionFilter} from "../lib/inventory-workspace-scope.server";
import type { LoaderFunctionArgs } from "react-router";
import { getStaffSession, hasPermission, type AuthEnv } from "../lib/auth.server";

// Read-only serial/ONU registry. Never expose client identity or device secrets.
export async function loader({ context, request }: LoaderFunctionArgs) {
  const env = context.cloudflare.env as AuthEnv;
  const session = await getStaffSession(env, request);
  if (!session) return Response.json({ success: false, error: "Authentication required" }, { status: 401 });
  const elevated = await inventoryGlobalAccess(env as AuthEnv,session);
  if (!elevated && !hasPermission(session, "inventory.view")) return Response.json({ success: false, error: "Permission denied" }, { status: 403 });
  const raw = new URL(request.url).searchParams.get("branch_id");
  if (raw !== null && (!/^[1-9]\d*$/.test(raw) || !Number.isSafeInteger(Number(raw)))) return Response.json({ success: false, error: "Invalid branch_id" }, { status: 400 });
  const branchId = raw === null ? null : Number(raw);
  try {
    const {settings,tenant}=await inventoryPolicy(env as AuthEnv);
    if(!settings.flags.inventory||!settings.flags.serialTracking)return inventoryUnavailable();
    const scope = elevated
      ? await env.DB.prepare("SELECT id FROM jos_inventory_branches WHERE active=1 LIMIT 500").all<{ id: number }>()
      : await env.DB.prepare("SELECT b.id FROM jos_inventory_branches b JOIN jos_inventory_staff_branches sb ON sb.branch_id=b.id WHERE sb.staff_id=? AND b.active=1 LIMIT 500").bind(session.staffId).all<{ id: number }>();
    const authorized = scope.results.map(x => x.id).filter(id=>!settings.hiddenBranchIds.includes(id));
    if (authorized.length >= 500) return Response.json({ success: false, error: "Branch scope exceeds safe query limit; contact administrator" }, { status: 422, headers: { "Cache-Control": "no-store" } });
    if (branchId !== null && !authorized.includes(branchId)) return Response.json({ success: false, error: "Branch access denied" }, { status: 403 });
    const ids = branchId === null ? authorized : [branchId];
    if (!ids.length) return Response.json({ success: true, units: [], total:0 }, { headers: { "Cache-Control": "no-store" } });
    const filter=await inventoryProjectionFilter(env,"i");
    const visibility=inventoryProjectionPolicy(settings,tenant,!!filter.sql);
    const rows = await env.DB.prepare(`SELECT u.id,u.inventory_item_id,i.name AS product_name,u.serial_number,u.mac_address,u.status,u.branch_id,u.warranty_expires_at,COUNT(*) OVER() AS total
      FROM jos_inventory_serial_units u JOIN inventory_items i ON i.id=u.inventory_item_id
      WHERE u.branch_id IN (SELECT value FROM json_each(?))${filter.sql}${visibility.sql}
      ORDER BY u.id DESC LIMIT 500`).bind(JSON.stringify(ids),...filter.bindings,...visibility.bindings).all<{total:number}>();
    return Response.json({ success: true, units: rows.results, total:rows.results[0]?.total??0 }, { headers: { "Cache-Control": "no-store" } });
  } catch {
    return Response.json({ success: false, error: "Serial inventory schema is not yet available" }, { status: 503 });
  }
}
