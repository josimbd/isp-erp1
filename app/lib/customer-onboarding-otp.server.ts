export type CustomerOtpSecretEnv = {
  CUSTOMER_OTP_SECRET?: string;
  NID_ENCRYPTION_KEY?: string;
};

export function getCustomerOtpSecret(env: CustomerOtpSecretEnv): string | null {
  const secret = String(env.CUSTOMER_OTP_SECRET || env.NID_ENCRYPTION_KEY || "");
  return secret.length >= 32 ? secret : null;
}

export function normalizeBangladeshMobile(value: string): string | null {
  const input = String(value || "").trim();
  if (!/^\+?[0-9 -]+$/.test(input)) return null;
  const digits = input.replace(/[ +-]/g, "");
  if (/^01[3-9]\d{8}$/.test(digits)) return "+880" + digits.slice(1);
  if (/^8801[3-9]\d{8}$/.test(digits)) return "+" + digits;
  if (/^1[3-9]\d{8}$/.test(digits)) return "+880" + digits;
  return null;
}

export async function customerOtpHmacHex(secret: string, value: string): Promise<string> {
  const encoder = new TextEncoder();
  const derived = await crypto.subtle.digest("SHA-256", encoder.encode("jupiterbd/customer-onboarding-otp/v1:" + secret));
  const key = await crypto.subtle.importKey("raw", derived, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const signature = new Uint8Array(await crypto.subtle.sign("HMAC", key, encoder.encode(value)));
  return Array.from(signature, byte => byte.toString(16).padStart(2, "0")).join("");
}

export async function reserveVerifiedCustomerOtp(
  db: D1Database,
  challengeId: string,
  phone: string,
  staffId: number,
  secret: string
): Promise<{ challengeId: string; phoneHash: string } | null> {
  if (!/^[0-9a-f-]{36}$/i.test(challengeId)) return null;
  const normalizedPhone = normalizeBangladeshMobile(phone);
  if (!normalizedPhone) return null;
  const phoneHash = await customerOtpHmacHex(secret, "phone:" + normalizedPhone);
  const result = await db.prepare(
    "UPDATE customer_onboarding_otp_challenges SET status='reserved',reserved_at=datetime('now') " +
    "WHERE challenge_id=? AND phone_hash=? AND staff_id=? AND status='verified' " +
    "AND verified_at>=datetime('now','-10 minutes')"
  ).bind(challengeId, phoneHash, staffId).run();
  if (result?.success !== true || result.meta?.changes !== 1) return null;
  return { challengeId, phoneHash };
}

export async function releaseReservedCustomerOtp(db: D1Database, challengeId: string): Promise<void> {
  await db.prepare(
    "UPDATE customer_onboarding_otp_challenges SET status='verified',reserved_at=NULL " +
    "WHERE challenge_id=? AND status='reserved' AND verified_at>=datetime('now','-10 minutes')"
  ).bind(challengeId).run();
}
