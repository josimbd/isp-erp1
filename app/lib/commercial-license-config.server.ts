import type { AuthEnv } from "./auth.server";
import origins from "../config/license-authority.json";

// Public deployment settings, pinned at build time. A customer cannot select
// the verification service via a request header, tenant setting or redirect.
export const authority = origins.authority;
export const website = origins.website;
export const publisher = origins.publisher;
export type LicenseEnv = AuthEnv & {
  MASTER_INSTALLATION?: string;
  LICENSE_SIGNING_SECRET?: string;
  LICENSE_STORAGE_SECRET?: string;
  NID_ENCRYPTION_KEY?: string;
  ERP_INSTALL_ORIGIN?: string;
  LICENSE_VERIFY_PUBLIC_KEY?: string;
};

export function normalizeLicenseDomain(input: unknown): string | null {
  if (typeof input !== "string") return null;
  const host = input.trim().toLowerCase();
  if (host.length > 253 || !host.includes(".") || !/^[a-z0-9.-]+$/.test(host) ||
      !/[a-z]/.test(host.split(".").at(-1)!) ||
      host.split(".").some(label => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))) return null;
  try { return new URL("https://" + host).hostname === host ? host : null; }
  catch { return null; }
}

// Losing a signing secret must not lock the owner out of their ERP. The
// authority flag alone on a different hostname never exempts a customer.
export function isLicenseAuthority(env: LicenseEnv, request?: Request): boolean {
  return env.MASTER_INSTALLATION === "true" && env.STAFF_WEBAUTHN_ORIGIN === authority &&
    (!env.ERP_INSTALL_ORIGIN || env.ERP_INSTALL_ORIGIN === authority) &&
    (!request || new URL(request.url).origin === authority);
}
export function signingReady(env: LicenseEnv): boolean {
  return typeof env.LICENSE_SIGNING_SECRET === "string" && /^[\x21-\x7e]{32,512}$/.test(env.LICENSE_SIGNING_SECRET);
}

export async function readLicenseJSON(request: Request | Response, limit = 4096): Promise<Record<string,unknown>> {
  const contentType = request.headers.get("Content-Type")?.split(";")[0].trim().toLowerCase();
  if (contentType !== "application/json" || Number(request.headers.get("Content-Length")) > limit) throw Error("Expected JSON");
  const reader = request.body?.getReader();
  if (!reader) throw Error("Missing body");
  let size = 0, raw = "";
  const decoder = new TextDecoder("utf-8", {fatal:true});
  try {
    for (;;) {
      const next = await reader.read();
      if (next.done) break;
      size += next.value.byteLength;
      if (size > limit) throw Error("Oversize");
      raw += decoder.decode(next.value, {stream:true});
    }
    const body: unknown = JSON.parse(raw + decoder.decode());
    if (!body || Array.isArray(body) || typeof body !== "object") throw Error("Object required");
    return body as Record<string,unknown>;
  } finally { await reader.cancel().catch(()=>{}); reader.releaseLock(); }
}
