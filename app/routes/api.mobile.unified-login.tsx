import type { ActionFunctionArgs } from "react-router";
import { isSameOrigin, type AuthEnv } from "../lib/auth.server";
import { action as staffLogin } from "./api.login";
import { rejectStaffLoginAttempt } from "../lib/staff-login.server";
import { action as clientLogin } from "./api.client.login";
import type {MonitoringEnvironment} from "../lib/monitoring-product";

/** Server-side identity resolution. Existing login handlers retain all rate limits,
 * location checks, audit trails, session handling and password verification. */
export async function action(args: ActionFunctionArgs) {
  const { request, context } = args;
  if (request.method !== "POST") return Response.json({ success:false, error:"Method not allowed" }, {status:405});
  if (!isSameOrigin(request)) return Response.json({success:false,error:"Invalid request origin"},{status:403});
  if (!(request.headers.get("Content-Type") || "").toLowerCase().includes("application/json"))
    return Response.json({success:false,error:"JSON request body required"},{status:415});
  let input: any;
  try { input = await request.json(); } catch { return Response.json({success:false,error:"Invalid request body"},{status:400}); }
  const identifier = typeof input?.identifier === "string" ? input.identifier.trim() : "";
  if (!identifier || identifier.length > 254 || typeof input?.password !== "string" || !input.password || input.password.length > 256)
    return Response.json({success:false,error:"Login ID and password are required"},{status:400});
  const env = context.cloudflare.env as AuthEnv;
  if((env as MonitoringEnvironment).ISP_PRODUCT_MODE==="monitoring"){
    const forwarded=new Request(request,{body:JSON.stringify({...input,email:identifier})});
    const response=await staffLogin({...args,request:forwarded});
    if(!response.ok)return response;
    return Response.json({kind:"staff",success:true},{headers:response.headers});
  }
  const [staff, client] = await Promise.all([
    env.DB.prepare("SELECT s.id FROM staff s LEFT JOIN hrm_staff_account_controls c ON c.staff_id=s.id WHERE lower(COALESCE(c.login_id,s.email))=? AND s.is_active=1 AND COALESCE(c.login_enabled,1)=1 LIMIT 1").bind(identifier.toLowerCase()).first(),
    env.DB.prepare("SELECT c.id FROM customers c JOIN customer_portal_auth a ON a.customer_id=c.id WHERE upper(c.client_code)=upper(?) AND c.status='active' AND a.is_enabled=1 LIMIT 1").bind(identifier).first()
  ]);
  // Unknown or ambiguous identifiers use the existing staff failure policy.
  // Collisions are always denied; neither matching account may be authenticated.
  const kind = client && !staff ? "client" : "staff";
  const body = JSON.stringify({ ...input, ...(kind === "client" ? {customerCode:identifier} : {email:identifier}) });
  const forwarded = new Request(request, {body});
  let response: Response;
  if (staff && client) response = await rejectStaffLoginAttempt({...args,request:forwarded});
  else response = await (kind === "client" ? clientLogin({...args,request:forwarded}) : staffLogin({...args,request:forwarded}));
  if (!response.ok) {
    // Keep the unified endpoint neutral about which account type exists. Web
    // login handlers keep their existing responses, limits and audit behavior.
    // Preserve the canonical staff-factor error only after password verification.
    // Unknown, ambiguous, disabled and invalid-password attempts stay neutral.
    if (kind === "staff" && response.status === 401) {
      const failure = await response.clone().json().catch(() => null) as {code?: string} | null;
      if (failure?.code === "MFA_VERIFICATION_FAILED") return response;
    }
    if (response.status === 401 || response.status === 429) {
      const error = response.status === 429 ? "Too many login attempts. Try again in 15 minutes." : "Unable to sign in with these credentials. Contact support if needed.";
      return Response.json({success:false,error},{status:response.status,headers:response.headers});
    }
    return response;
  }
  const result = await response.json() as Record<string, unknown>;
  const headers = new Headers(response.headers);
  return Response.json({...result,kind},{status:response.status,headers});
}

