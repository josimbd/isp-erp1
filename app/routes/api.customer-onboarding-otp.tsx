import type { ActionFunctionArgs } from "react-router";
import { getStaffSession, hasPermission, isSameOrigin, type AuthEnv } from "../lib/auth.server";
import {
  customerOtpHmacHex,
  getCustomerOtpSecret,
  normalizeBangladeshMobile
} from "../lib/customer-onboarding-otp.server";
import { getSmsConfig, isSmsModuleEnabled, sendSms } from "../lib/sms";

type OtpEnv = AuthEnv & {
  SMS_VAULT_LIVE_ENABLED?: string;
  CUSTOMER_OTP_SECRET?: string;
  NID_ENCRYPTION_KEY?: string;
};

function json(data: Record<string, unknown>, status = 200) {
  return Response.json(data, { status, headers: { "Cache-Control": "no-store", "Pragma": "no-cache" } });
}

async function audit(env: OtpEnv, staffId: number, action: string, challengeId: string, extra: Record<string, unknown>) {
  await env.DB.prepare(
    "INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(?,?,?,?,?,?)"
  ).bind(staffId, action, "customers", "customer_onboarding_otp", challengeId, JSON.stringify(extra)).run();
}

export async function action({ request, context }: ActionFunctionArgs) {
  if (request.method !== "POST" || !isSameOrigin(request)) return json({ success: false, error: "Same-origin POST required." }, 403);
  const env = context.cloudflare.env as OtpEnv;
  const staff = await getStaffSession(env, request);
  if (!staff) return json({ success: false, error: "Staff login required." }, 401);
  if (!hasPermission(staff, "customers.create") && !hasPermission(staff, "customers.update")) {
    return json({ success: false, error: "Customer create or update permission required." }, 403);
  }
  const secret = getCustomerOtpSecret(env);
  if (!secret) return json({ success: false, error: "OTP signing secret is not configured. Ask an administrator to configure the protected Worker secret." }, 503);
  let input: Record<string, unknown>;
  try {
    const body = await request.json();
    if (!body || typeof body !== "object" || Array.isArray(body)) return json({ success: false, error: "Invalid request body." }, 400);
    input = body as Record<string, unknown>;
  } catch {
    return json({ success: false, error: "Invalid JSON request." }, 400);
  }

  const intent = String(input.intent || "");
  const phone = normalizeBangladeshMobile(String(input.phone || ""));
  if (!phone) return json({ success: false, error: "Enter a valid Bangladesh mobile number." }, 400);
  const phoneHash = await customerOtpHmacHex(secret, "phone:" + phone);
  const ip = (request.headers.get("CF-Connecting-IP") || "unknown").slice(0, 80);
  const ipHash = await customerOtpHmacHex(secret, "ip:" + ip);

  if (intent === "send") {
    if (!await isSmsModuleEnabled(env.DB,env.SMS_VAULT_LIVE_ENABLED)) return json({ success: false, error: "SMS module is disabled. No OTP was sent." }, 403);
    const sms = await getSmsConfig(env.DB);
    if (!sms?.apiUrl || !sms.apiKey) {
      return json({ success: false, error: "SMS gateway is not configured. No OTP was sent." }, 503);
    }
    try {
      const url = new URL(sms.apiUrl);
      if (url.protocol !== "https:" || url.username || url.password) {
        return json({ success: false, error: "The configured SMS gateway must use a secure HTTPS URL." }, 503);
      }
    } catch {
      return json({ success: false, error: "The configured SMS gateway URL is invalid." }, 503);
    }

    const challengeId = crypto.randomUUID();
    const random = new Uint16Array(1);
    crypto.getRandomValues(random);
    const code = String(random[0] % 10000).padStart(4, "0");
    const otpHash = await customerOtpHmacHex(secret, "code:" + challengeId + ":" + code);
    // Admission and rate limits are checked in the same SQLite write.
    const inserted = await env.DB.prepare(
      "INSERT INTO customer_onboarding_otp_challenges(challenge_id,phone_hash,ip_hash,staff_id,otp_hash,status,attempt_count,otp_expires_at) " +
      "SELECT ?,?,?,?,?,'pending',0,datetime('now','+5 minutes') " +
      "WHERE (SELECT COUNT(*) FROM customer_onboarding_otp_challenges WHERE phone_hash=? AND created_at>=datetime('now','-1 hour'))<3 " +
      "AND (SELECT COUNT(*) FROM customer_onboarding_otp_challenges WHERE staff_id=? AND created_at>=datetime('now','-1 hour'))<30 " +
      "AND (SELECT COUNT(*) FROM customer_onboarding_otp_challenges WHERE ip_hash=? AND created_at>=datetime('now','-1 hour'))<15"
    ).bind(challengeId, phoneHash, ipHash, staff.staffId, otpHash, phoneHash, staff.staffId, ipHash).run();
    if (inserted?.success !== true) return json({ success: false, error: "Could not verify the OTP request. Try again later." }, 503);
    if (inserted.meta?.changes !== 1) return json({ success: false, error: "OTP rate limit reached. Try again later." }, 429);

    let sent = false;
    try {
      const result = await sendSms(env.DB, phone, "e-KYC verification code: " + code + ". It expires in 5 minutes. Do not share this code.",undefined,{deploymentLiveSetting:env.SMS_VAULT_LIVE_ENABLED});
      sent = result.success;
    } catch {
      sent = false;
    }
    if (!sent) {
      await env.DB.prepare("UPDATE customer_onboarding_otp_challenges SET status='failed' WHERE challenge_id=? AND status='pending'").bind(challengeId).run();
      await audit(env, staff.staffId, "customer.onboarding.otp.send_failed", challengeId, { phone_hash: phoneHash });
      return json({ success: false, error: "SMS could not be sent. Check the gateway configuration and try again." }, 502);
    }
    await audit(env, staff.staffId, "customer.onboarding.otp.sent", challengeId, { phone_hash: phoneHash, expires_in_seconds: 300 });
    return json({ success: true, challengeId, expiresInSeconds: 300 });
  }

  if (intent === "verify") {
    const challengeId = String(input.challengeId || "");
    const code = String(input.code || "");
    if (!/^[0-9a-f-]{36}$/i.test(challengeId) || !/^[0-9]{4}$/.test(code)) {
      return json({ success: false, error: "Enter the 4-digit OTP sent to this number." }, 400);
    }
    const challenge = await env.DB.prepare(
      "SELECT challenge_id,otp_hash,status,attempt_count FROM customer_onboarding_otp_challenges " +
      "WHERE challenge_id=? AND phone_hash=? AND staff_id=? AND otp_expires_at>datetime('now') LIMIT 1"
    ).bind(challengeId, phoneHash, staff.staffId).first<{challenge_id:string;otp_hash:string;status:string;attempt_count:number}>();
    if (!challenge) return json({ success: false, error: "OTP expired or could not be verified. Send a new code." }, 400);
    const submittedHash = await customerOtpHmacHex(secret, "code:" + challengeId + ":" + code);
    if (challenge.status === "verified" && submittedHash === challenge.otp_hash) return json({ success: true, challengeId, verified: true });
    if (challenge.status !== "pending" || Number(challenge.attempt_count) >= 5) {
      return json({ success: false, error: "OTP is no longer valid. Send a new code." }, 400);
    }
    if (submittedHash !== challenge.otp_hash) {
      const updated = await env.DB.prepare(
        "UPDATE customer_onboarding_otp_challenges SET attempt_count=attempt_count+1,status=CASE WHEN attempt_count+1>=5 THEN 'failed' ELSE 'pending' END " +
        "WHERE challenge_id=? AND phone_hash=? AND staff_id=? AND status='pending' AND attempt_count<5 AND otp_expires_at>datetime('now')"
      ).bind(challengeId, phoneHash, staff.staffId).run();
      if (updated?.success !== true || updated.meta?.changes !== 1) return json({ success: false, error: "OTP expired or could not be verified. Send a new code." }, 409);
      return json({ success: false, error: "The OTP does not match." }, 400);
    }
    const updated = await env.DB.prepare(
      "UPDATE customer_onboarding_otp_challenges SET status='verified',verified_at=datetime('now') " +
      "WHERE challenge_id=? AND phone_hash=? AND staff_id=? AND status='pending' AND attempt_count<5 AND otp_expires_at>datetime('now')"
    ).bind(challengeId, phoneHash, staff.staffId).run();
    if (updated?.success !== true || updated.meta?.changes !== 1) return json({ success: false, error: "OTP expired or was already used. Send a new code." }, 409);
    await audit(env, staff.staffId, "customer.onboarding.otp.verified", challengeId, { phone_hash: phoneHash });
    return json({ success: true, challengeId, verified: true });
  }

  return json({ success: false, error: "Unknown OTP action." }, 400);
}
