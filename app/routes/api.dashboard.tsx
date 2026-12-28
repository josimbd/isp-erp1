import {cascade} from "../lib/cascade.server";
import {forbidden} from "../lib/access-levels";
import type { LoaderFunctionArgs } from "react-router";
import {readCentralOverview} from "../lib/central-overview.server";
import { getDashboardStats } from "../lib/db";
import { getStaffSession, hasPermission, type AuthEnv } from "../lib/auth.server";
import { readPendingClientCount } from "../lib/pending-clients.server";

const privateHeaders = { "Cache-Control": "no-store", "Vary": "Cookie, Authorization" };

export async function loader({ context, request }: LoaderFunctionArgs) {
  const env = context.cloudflare.env as Env & AuthEnv;
  let session: Awaited<ReturnType<typeof getStaffSession>>;
  try {
    session = await getStaffSession(env, request, false, { throwOnError: true });
  } catch {
    return Response.json({ success: false, error: "Session verification temporarily unavailable", retryable: true }, { status: 503, headers: privateHeaders });
  }
  if (!session) return Response.json({ success: false, error: "Authentication required" }, { status: 401, headers: privateHeaders });
  if (!hasPermission(session, "dashboard.view")) {
    return Response.json({ success: false, error: "Dashboard view permission required" }, { status: 403, headers: privateHeaders });
  }
  const rights=await cascade(env,session);
  const isAdmin=rights.owner;
  if(!rights.pathLevel("/"))return forbidden();
  const canRead = (...keys: string[]) => keys.some(key => rights.permission(key)&&(isAdmin||hasPermission(session,key)));
  try {
    if(new URL(request.url).searchParams.get("view")==="central-overview"){
      if(!rights.cards("widget.central-overview"))return forbidden();
      const overview=await readCentralOverview(env,session);
      return Response.json(overview,{status:overview?200:404,headers:privateHeaders});
    }
    if(new URL(request.url).searchParams.get("view")==="pending-clients"){
      if(!rights.cards("widget.pending-clients")||!rights.pathLevel("/customers"))return forbidden();
      const result=await readPendingClientCount(env.DB,session);
      if(!result.allowed)return Response.json({success:false,error:"Customer view permission required"},{status:403,headers:privateHeaders});
      return Response.json({success:true,data:result},{headers:privateHeaders});
    }
    const stats = await getDashboardStats(env.DB, session, {
      customers: canRead("customers.view"),
      invoices: canRead("billing.view"),
      payments: canRead("payments.view", "billing.view"),
      support: canRead("support.view", "tickets.view"),
      network: canRead("network.view", "network.devices.view"),
      staff: canRead("hrm.view", "hrm.staff.view")
    });
    // The Worker checks dashboard.view, but that does not grant permission to
    // read every module's aggregates. Keep the API aligned with dashboard cards.
    const scoped = {
      customers: canRead("customers.view")&&rights.cards("card.total_client") ? stats.customers : 0,
      activeCustomers: canRead("customers.view")&&rights.cards("card.running_clients")&&rights.cards("widget.clients") ? stats.activeCustomers : 0,
      invoices: canRead("billing.view") ? stats.invoices : 0,
      unpaidInvoices: canRead("billing.view") ? stats.unpaidInvoices : 0,
      payments: canRead("payments.view", "billing.view") ? stats.payments : 0,
      openTickets: canRead("support.view", "tickets.view") ? stats.openTickets : 0,
      devices: canRead("network.view", "network.devices.view") ? stats.devices : 0,
      onlineDevices: canRead("network.view", "network.devices.view") ? stats.onlineDevices : 0,
      staff: canRead("hrm.view", "hrm.staff.view") ? stats.staff : 0
    };
    return Response.json({ success: true, data: scoped }, { headers: privateHeaders });
  } catch (error) {
    console.error("Dashboard API error:", error instanceof Error ? error.message : String(error));
    return Response.json({ success: false, error: "Internal Server Error" }, { status: 500, headers: privateHeaders });
  }
}
