import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { sendRecoveryCode, type RecoveryEnv } from "../lib/recovery-code.server";
import {
  getStaffSession,
  hashPassword,
  verifyPassword,
  digestHex,
  isSameOrigin,
  type AuthEnv,
} from "../lib/auth.server";
import {readSessionToken,reserveStaffLoginQuota} from "../lib/auth.server";
import {configuredPasskeyScope,readPasskeyRequirement,passkeyUserHandle,issueNativeChallenge,enrollNativePasskey,type RegistrationWire} from "../lib/staff-webauthn.server";
import {beginTotp,confirmTotp,removeTotp,totpEnabled,verifyTotp} from "../lib/totp.server";
import {finishTelegramLink,startTelegramLink,telegramBot,telegramChat,unlinkTelegram} from "../lib/telegram-link.server";
import { permittedStaffDocumentAction } from "../lib/hrm-staff-document-access.server";
import { normalizeBangladeshMobile } from "../lib/customer-onboarding-otp.server";
import { STAFF_DOCUMENT_MAX_BYTES } from "../lib/hrm-staff-document-utils";
import { action as uploadDocument } from "./api.hrm.staff-documents";

type ProfileEnv = AuthEnv & {
  CUSTOMER_DOCUMENTS?: R2Bucket;
  RESEND_API_KEY?: string;
  EMAIL_FROM?: string;
  SMS_GATEWAY_URL?: string;
  SMS_GATEWAY_TOKEN?: string;
};
const reply = (value: object, status = 200) =>
  Response.json(value, {
    status,
    headers: {
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
const fail = (error: string, status = 400) => reply({ error }, status);
const isDate = (s: string) =>
  /^\d{4}-\d{2}-\d{2}$/.test(s) &&
  Number.isFinite(Date.parse(s)) &&
  new Date(s).toISOString().slice(0, 10) === s;
const audit = (
  db: D1Database,
  id: number,
  event: string,
  condition = "1",
  ...values: (number | string)[]
) =>
  db
    .prepare(
      "INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id) SELECT ?,?,'account','staff',? WHERE " +
        condition,
    )
    .bind(id, event, String(id), ...values);
const scopedAuth =
  "EXISTS(SELECT 1 FROM staff_auth WHERE staff_id=? AND password_hash=?)";
type Identity = {
  id: number;
  name: string;
  email: string;
  phone: string | null;
  role: string;
  hire_date: string | null;
  login_id: string | null;
  first_name: string | null;
  last_name: string | null;
  birth_date: string | null;
  address: string | null;
  is_active: number;
};
export async function loader({ request, context }: LoaderFunctionArgs) {
  const env = context.cloudflare.env as ProfileEnv,
    session = await getStaffSession(env, request);
  if (!session) return fail("Please sign in again.", 401);
  const id = session.staffId,
    search = new URL(request.url).searchParams,
    history = search.get("history");
  if (history !== null) {
    if (!["activity", "login"].includes(history))
      return fail("Invalid history.");
    const after = search.get("before") || "",
      from = search.get("from") || "",
      to = search.get("to") || "";
    if (
      (after &&
        (!/^[1-9]\d*$/.test(after) || !Number.isSafeInteger(Number(after)))) ||
      (from && !isDate(from)) ||
      (to && !isDate(to)) ||
      (from && to && from > to)
    )
      return fail("Invalid date range.");
    const source =
      history === "login"
        ? "SELECT id,created_at,event_type AS event,ip_address AS detail,user_agent AS context FROM staff_login_activity WHERE actor_type='staff' AND staff_id=?"
        : "SELECT id,created_at,action AS event,module AS detail,entity_type AS context FROM erp_audit_logs WHERE actor_staff_id=?";
    const rows = (
      await env.DB.prepare(
        source +
          " AND (?='' OR id<?) AND (?='' OR date(created_at,'+6 hours')>=?) AND (?='' OR date(created_at,'+6 hours')<=?) ORDER BY id DESC LIMIT 51",
      )
        .bind(id, after, Number(after), from, from, to, to)
        .all<{ id: number }>()
    ).results;
    return reply({
      rows: rows.slice(0, 50),
      next: rows.length > 50 ? rows[49].id : null,
    });
  }
  const personal = await env.DB.prepare(
    "SELECT s.id,s.name,s.email,s.phone,s.role,s.is_active,s.hire_date,c.login_id,p.first_name,p.last_name,p.birth_date,p.address FROM staff s LEFT JOIN hrm_staff_account_controls c ON c.staff_id=s.id LEFT JOIN staff_self_profiles p ON p.staff_id=s.id WHERE s.id=?",
  )
    .bind(id)
    .first<Identity>();
  if (!personal) return fail("Staff profile unavailable.", 404);
  const photo = permittedStaffDocumentAction(session, id, "view")
    ? await env.DB.prepare(
        "SELECT id FROM hrm_staff_documents WHERE staff_id=? AND document_type='photo' AND content_type IN ('image/jpeg','image/png','image/webp') ORDER BY created_at DESC,id DESC LIMIT 1",
      )
        .bind(id)
        .first<{ id: number }>()
    : null;
  const login = await env.DB.prepare(
    "SELECT ip_address FROM staff_login_activity WHERE staff_id=? AND actor_type='staff' AND event_type='login' ORDER BY id DESC LIMIT 1",
  )
    .bind(id)
    .first<{ ip_address: string }>();
  const parts = personal.name.trim().split(/\s+/),
    consistent =
      [personal.first_name, personal.last_name].filter(Boolean).join(" ") ===
      personal.name;
  return reply({
    profile: {
      ...personal,
      first_name: consistent ? personal.first_name : parts[0],
      last_name: consistent ? personal.last_name : parts.slice(1).join(" "),
      photoId: photo?.id ?? null,
      lastIp: login?.ip_address ?? null,
      canUploadPhoto: permittedStaffDocumentAction(session, id, "upload"),
    },
  });
}
async function sendCode(
  env: ProfileEnv,
  channel: string,
  to: string,
  code: string,
) {
  // The code proves this exact contact, so it never falls over to the other one.
  return sendRecoveryCode(env, channel === "email" ? { email: to } : { mobile: to }, code, "Your profile verification code (5 minutes) is");
}
export async function action(args: ActionFunctionArgs) {
  const { request, context } = args;
  if (request.method !== "POST" || !isSameOrigin(request))
    return fail("Invalid request.", 403);
  const env = context.cloudflare.env as ProfileEnv,
    session = await getStaffSession(env, request);
  if (!session) return fail("Please sign in again.", 401);
  if (
    Number(request.headers.get("Content-Length")) >
    STAFF_DOCUMENT_MAX_BYTES + 110000
  )
    return fail("Upload exceeds 8 MB.", 413);
  const form = await request.formData().catch(() => null);
  if (!form) return fail("Invalid form.");
  const get = (k: string) =>
    typeof form.get(k) === "string" ? String(form.get(k)) : "";
  const intent = get("intent"),
    id = session.staffId,
    db = env.DB;
  if (intent === "passkey_begin" || intent === "passkey_finish") {
    const scope=configuredPasskeyScope(env,id,request),token=readSessionToken(request);
    if(!scope||!token)return fail("Passkey enrollment is not configured on this verified origin.",503);
    const password=get("current_password");
    if(!password||password.length>256)return fail("Current password required.",400);
    try {
      const state=await readPasskeyRequirement(env,id);
      if(!state.schemaReady||state.required)return fail("A passkey is already enrolled or setup is unavailable. Use the authorized account recovery procedure.",409);
      const ip=request.headers.get("CF-Connecting-IP")||"unknown";
      const allowed=await reserveStaffLoginQuota(env,await digestHex("passkey-enroll|"+id+"|"+ip),await digestHex(ip));
      if(allowed!==true)return fail("Too many attempts. Try again in 15 minutes.",429);
      const auth=await db.prepare("SELECT password_hash,password_salt,iterations FROM staff_auth WHERE staff_id=?").bind(id).first<{password_hash:string;password_salt:string;iterations:number}>();
      if(!auth||!await verifyPassword(password,auth.password_hash,auth.password_salt,auth.iterations))return fail("Current password is incorrect.",403);
      const sessionDigest=await digestHex(token);
      if(intent==="passkey_begin"){
        const challenge=await issueNativeChallenge(db,scope,"register",auth.password_hash,sessionDigest);
        return reply({success:true,challenge,rpId:scope.rpId,userHandle:await passkeyUserHandle(scope),userName:session.email||String(id)});
      }
      const challenge=get("challenge"),raw=get("registration");
      if(!challenge||!raw||raw.length>30000)return fail("Invalid passkey registration.",400);
      const codes=await enrollNativePasskey(db,scope,auth.password_hash,sessionDigest,challenge,JSON.parse(raw) as RegistrationWire);
      // Codes are shown once and never stored in plaintext. The enrollment
      // transaction advances the account revocation fence for older sessions.
      return reply({success:true,recoveryCodes:codes,signIn:true});
    }catch{return fail("Passkey setup failed or changed. Do not retry a successful enrollment; use the account recovery procedure if needed.",409);}
  }
  if (intent.startsWith("totp_")) {
    const own=await totpEnabled(env,id);
    if(intent==="totp_status")return reply({success:true,enabled:own,superAdmin:session.role==="super_admin",telegramReady:!!await telegramBot(env),telegramLinked:!!await telegramChat(env,id)});
    if(intent==="totp_telegram_confirm")return await finishTelegramLink(env,id).catch(()=>false)?reply({success:true}):fail("Telegram has not seen your Start yet. Press Start in the bot, then try again.",400);
    const password=get("current_password");
    if(!password||password.length>256)return fail("Current password required.",400);
    const ip=request.headers.get("CF-Connecting-IP")||"unknown";
    if(await reserveStaffLoginQuota(env,await digestHex("totp|"+id+"|"+ip),await digestHex(ip))===false)return fail("Too many attempts. Try again in 15 minutes.",429);
    const auth=await db.prepare("SELECT password_hash,password_salt,iterations FROM staff_auth WHERE staff_id=?").bind(id).first<{password_hash:string;password_salt:string;iterations:number}>();
    if(!auth||!await verifyPassword(password,auth.password_hash,auth.password_salt,auth.iterations))return fail("Current password is incorrect.",403);
    if(intent==="totp_telegram_link"){
      const link=await startTelegramLink(env,id);
      return link?reply({success:true,link}):fail("The administrator has not added a Telegram bot yet.",503);
    }
    if(intent==="totp_telegram_unlink"){await unlinkTelegram(env,id);return reply({success:true});}
    if(intent==="totp_begin"){
      const setup=await beginTotp(env,id,session.email||String(id));
      return setup?reply({success:true,...setup}):fail(own?"2FA is already on.":"2FA needs the server's encryption key. Ask the administrator.",own?409:503);
    }
    if(intent==="totp_confirm"){
      const codes=await confirmTotp(env,id,get("code").trim());
      return codes?reply({success:true,backupCodes:codes}):fail("That code did not match. Check the app and try again.",400);
    }
    if(intent==="totp_remove"){
      if(!own||!await verifyTotp(env,id,get("code")))return fail("Enter a current app code or an unused backup code.",403);
      await removeTotp(env,id,id);
      return reply({success:true});
    }
    // A colleague lost the phone and the backup codes: only the Super Admin may switch theirs off.
    if(intent==="totp_reset_staff"){
      if(session.role!=="super_admin")return fail("Only the Super Admin can do this.",403);
      if(own&&!await verifyTotp(env,id,get("code")))return fail("Enter your own current app code.",403);
      const target=await db.prepare("SELECT s.id FROM staff s LEFT JOIN hrm_staff_account_controls c ON c.staff_id=s.id WHERE lower(COALESCE(c.login_id,s.email))=? LIMIT 1").bind(get("login_id").trim().toLowerCase()).first<{id:number}>();
      if(!target||target.id===id||!await totpEnabled(env,target.id))return fail("No other staff member with 2FA on has that login ID.",404);
      await removeTotp(env,id,target.id);
      return reply({success:true});
    }
    return fail("Invalid form.");
  }
  if (intent === "photo") {
    if (!permittedStaffDocumentAction(session, id, "upload"))
      return fail("Photo upload permission required.", 403);
    const photo = form.get("file");
    if (
      !(photo instanceof File) ||
      !["image/jpeg", "image/png", "image/webp"].includes(photo.type) ||
      photo.size > STAFF_DOCUMENT_MAX_BYTES
    )
      return fail("Choose a JPEG, PNG or WebP photo up to 8 MB.");
    const body = new FormData();
    body.set("staff_id", String(id));
    body.set("document_type", "photo");
    body.set("title", "Profile photo");
    body.set("file", photo);
    const headers = new Headers(request.headers);
    headers.delete("Content-Length");
    headers.delete("Content-Type");
    return uploadDocument({
      ...args,
      request: new Request(request.url, { method: "POST", headers, body }),
    });
  }
  if (intent === "personal") {
    const first = get("first_name").trim(),
      last = get("last_name").trim(),
      dob = get("birth_date"),
      address = get("address").trim();
    if (
      !first ||
      first.length > 80 ||
      last.length > 80 ||
      address.length > 480 ||
      (dob &&
        (!isDate(dob) ||
          dob > new Date(Date.now() + 21600000).toISOString().slice(0, 10)))
    )
      return fail("Check the name, birth date and address.");
    await db.batch([
      db
        .prepare("UPDATE staff SET name=? WHERE id=?")
        .bind([first, last].filter(Boolean).join(" "), id),
      db
        .prepare(
          "INSERT INTO staff_self_profiles(staff_id,first_name,last_name,birth_date,address) VALUES(?,?,?,?,?) ON CONFLICT(staff_id) DO UPDATE SET first_name=excluded.first_name,last_name=excluded.last_name,birth_date=excluded.birth_date,address=excluded.address",
        )
        .bind(id, first, last, dob, address),
      audit(db, id, "profile.personal.update"),
    ]);
    return reply({ success: true });
  }
  if (!["password", "login_id", "send", "confirm"].includes(intent))
    return fail("Unknown profile action.");
  const channel = get("channel");
  if (!["password", "login_id"].includes(intent) && !["email", "mobile"].includes(channel))
    return fail("Choose email or mobile.");
  const auth = await db
    .prepare(
      "SELECT password_hash,password_salt,iterations FROM staff_auth WHERE staff_id=?",
    )
    .bind(id)
    .first<{
      password_hash: string;
      password_salt: string;
      iterations: number;
    }>();
  if (!auth) return fail("Account credentials unavailable.", 403);
  if (intent !== "confirm") {
    const throttle = "profile:verify:" + id,
      attempts = Number((await env.CACHE.get(throttle)) || 0);
    if (attempts >= 6)
      return fail("Too many attempts. Try again in 15 minutes.", 429);
    const password = get("current_password");
    if (
      !password ||
      password.length > 256 ||
      !(await verifyPassword(
        password,
        auth.password_hash,
        auth.password_salt,
        auth.iterations,
      ))
    ) {
      await env.CACHE.put(throttle, String(attempts + 1), {
        expirationTtl: 900,
      });
      return fail("Current password is incorrect.", 403);
    }
    await env.CACHE.delete(throttle);
  }
  if (intent === "login_id") {
    if (session.role !== "admin" && session.role !== "super_admin")
      return fail("Only an administrator can change their own Login ID.", 403);
    const loginId = get("login_id").trim().toLowerCase();
    if (!/^[a-z][a-z0-9._-]{3,31}$/.test(loginId) || ["admin","root","system","support","superadmin"].includes(loginId))
      return fail("Login ID must start with a letter and have 4–32 letters, numbers, dots, underscores or hyphens.");
    const taken = await db
      .prepare("SELECT 1 FROM staff WHERE id<>? AND lower(email)=? UNION ALL SELECT 1 FROM hrm_staff_account_controls WHERE staff_id<>? AND lower(login_id)=? UNION ALL SELECT 1 FROM customers WHERE lower(trim(portal_username))=? LIMIT 1")
      .bind(id, loginId, id, loginId, loginId)
      .first();
    if (taken) return fail("This Login ID is already in use.", 409);
    await db.batch([
      db
        .prepare(
          "INSERT INTO hrm_staff_account_controls(staff_id,login_id,revoked_after_ms,changed_by) VALUES(?,?,?,?) ON CONFLICT(staff_id) DO UPDATE SET login_id=excluded.login_id,revoked_after_ms=max(COALESCE(revoked_after_ms,0),excluded.revoked_after_ms),changed_by=excluded.changed_by,changed_at=datetime('now')",
        )
        .bind(id, loginId, Date.now(), id),
      audit(db, id, "profile.login_id.change"),
    ]);
    return reply({ success: true, signIn: true });
  }
  if (intent === "password") {
    const next = get("new_password");
    if (
      next.length < 12 ||
      next.length > 256 ||
      next !== get("confirm_password") ||
      next === get("current_password")
    )
      return fail(
        "Enter a different password of at least 12 characters and confirm it.",
      );
    const h = await hashPassword(next);
    const changed = await db.batch([
      db
        .prepare(
          "UPDATE staff_auth SET password_hash=?,password_salt=?,iterations=? WHERE staff_id=? AND password_hash=?",
        )
        .bind(
          h.passwordHash,
          h.passwordSalt,
          h.iterations,
          id,
          auth.password_hash,
        ),
      db
        .prepare(
          "INSERT INTO hrm_staff_account_controls(staff_id,revoked_after_ms,password_created_at,changed_by) SELECT ?,?,datetime('now'),? WHERE " +
            scopedAuth +
            " ON CONFLICT(staff_id) DO UPDATE SET revoked_after_ms=max(revoked_after_ms,excluded.revoked_after_ms),password_created_at=excluded.password_created_at,password_reset_required=0,changed_by=excluded.changed_by,changed_at=datetime('now')",
        )
        .bind(id, Date.now(), id, id, h.passwordHash),
      db
        .prepare(
          "UPDATE staff_password_resets SET used_at=datetime('now') WHERE staff_id=? AND used_at IS NULL AND " +
            scopedAuth,
        )
        .bind(id, id, h.passwordHash),
      audit(db, id, "profile.password.change", scopedAuth, id, h.passwordHash),
    ]);
    return changed[0].meta.changes
      ? reply({ success: true, signIn: true })
      : fail("Account changed. Sign in again.", 409);
  }
  const raw = get("destination").trim(),
    destination =
      channel === "email" ? raw.toLowerCase() : normalizeBangladeshMobile(raw);
  if (
    !destination ||
    (channel === "email" &&
      (destination.length > 254 ||
        !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(destination))) ||
    (channel === "mobile" && !/^[+\d ()-]+$/.test(raw))
  )
    return fail("Enter a valid email or Bangladesh mobile number.");
  const phoneDigits = channel === "mobile" ? destination.slice(-10) : "";
  const conflict =
    channel === "email"
      ? "SELECT 1 FROM staff s LEFT JOIN hrm_staff_account_controls c ON c.staff_id=s.id WHERE s.id<>? AND (lower(s.email)=? OR lower(c.login_id)=?)"
      : "SELECT 1 FROM staff WHERE id<>? AND substr(replace(replace(replace(replace(replace(phone,' ',''),'-',''),'+',''),'(',''),')',''),-10)=?";
  const bindings =
    channel === "email" ? [id, destination, destination] : [id, phoneDigits];
  if (
    await db
      .prepare(conflict + " LIMIT 1")
      .bind(...bindings)
      .first()
  )
    return fail("This contact is already in use.", 409);
  const now = Date.now();
  if (intent === "send") {
    const nonce = crypto.randomUUID(),
      code = String(
        crypto.getRandomValues(new Uint32Array(1))[0] % 1000000,
      ).padStart(6, "0");
    const hash = await digestHex(
      [id, channel, destination, nonce, auth.password_hash, code].join("|"),
    );
    const reserve = await db
      .prepare(
        "INSERT INTO staff_contact_changes(staff_id,channel,destination,nonce,code_hash,expires_at,attempts) VALUES(?,?,?,?,?,?,0) ON CONFLICT(staff_id,channel) DO UPDATE SET destination=excluded.destination,nonce=excluded.nonce,code_hash=excluded.code_hash,expires_at=excluded.expires_at,attempts=0 WHERE staff_contact_changes.expires_at<=?",
      )
      .bind(id, channel, destination, nonce, hash, now + 300000, now + 240000)
      .run();
    if (!reserve.meta.changes)
      return fail("Wait one minute before requesting a new code.", 429);
    if (!(await sendCode(env, channel, destination, code).catch(() => false))) {
      await db
        .prepare(
          "DELETE FROM staff_contact_changes WHERE staff_id=? AND channel=? AND nonce=?",
        )
        .bind(id, channel, nonce)
        .run();
      return fail(
        "The verification code could not be delivered. Check the delivery settings.",
        503,
      );
    }
    return reply({ success: true, sent: true });
  }
  const code = get("code");
  if (!/^\d{6}$/.test(code)) return fail("Enter the six-digit code.");
  const challenge = await db
    .prepare(
      "UPDATE staff_contact_changes SET attempts=attempts+1 WHERE staff_id=? AND channel=? AND destination=? AND expires_at>? AND attempts<5 RETURNING nonce,code_hash",
    )
    .bind(id, channel, destination, now)
    .first<{ nonce: string; code_hash: string }>();
  if (
    !challenge ||
    (await digestHex(
      [
        id,
        channel,
        destination,
        challenge.nonce,
        auth.password_hash,
        code,
      ].join("|"),
    )) !== challenge.code_hash
  )
    return fail("Invalid or expired verification code.");
  const once = await db
    .prepare(
      "DELETE FROM staff_contact_changes WHERE staff_id=? AND channel=? AND nonce=? AND expires_at>? RETURNING nonce",
    )
    .bind(id, channel, challenge.nonce, Date.now())
    .first();
  if (!once) return fail("Request a new verification code.", 409);
  const column = channel === "email" ? "email" : "phone";
  const result = await db.batch([
    db
      .prepare(
        "UPDATE staff SET " +
          column +
          "=? WHERE id=? AND " +
          scopedAuth +
          " AND NOT EXISTS(" +
          conflict +
          ")",
      )
      .bind(destination, id, id, auth.password_hash, ...bindings),
    audit(db, id, "profile." + channel + ".change", "changes()=1"),
    db
      .prepare(
        "UPDATE staff_password_resets SET used_at=datetime('now') WHERE staff_id=? AND used_at IS NULL AND changes()=1",
      )
      .bind(id),
  ]);
  return result[0].meta.changes
    ? reply({ success: true })
    : fail("Account changed. Request a new code.", 409);
}
