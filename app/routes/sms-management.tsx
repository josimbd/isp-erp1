import type { LoaderFunctionArgs } from "react-router";
import { redirect } from "react-router";
import { getStaffSession, hasPermission, type AuthEnv } from "../lib/auth.server";
import { isSmsModuleEnabled } from "../lib/sms";

const headers = { "Cache-Control": "private, no-store" };

/** Legacy links keep working without exposing a second SMS workspace. */
export async function loader({ context, request }: LoaderFunctionArgs) {
  const env = context.cloudflare.env as AuthEnv;
  const session = await getStaffSession(env, request);
  if (!session) throw new Response("Unauthorized", { status: 401, headers });
  const mayManage = ["admin", "super_admin"].includes(session.role) && hasPermission(session, "roles.manage");
  const enabled = mayManage && await isSmsModuleEnabled(env.DB);
  return redirect(enabled ? "/modules/sms" : "/modules/settings", { headers });
}
