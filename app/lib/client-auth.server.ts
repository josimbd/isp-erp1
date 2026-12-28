import { hashPassword, verifyPassword, readSessionPair, retrySessionRead, type AuthEnv } from "./auth.server";

export type ClientSession = { customerId: number; name: string; clientCode: string };
const COOKIE_NAME = "jupiter_client_session";
const SESSION_TTL_SECONDS = 60 * 60 * 8;

function randomToken(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(32)), (b) => b.toString(16).padStart(2, "0")).join("");
}
export function readClientSessionToken(request: Request): string | null {
  const authorization = request.headers.get("Authorization") || "";
  const bearer = /^Bearer\s+([0-9a-f]{64})$/i.exec(authorization)?.[1];
  if (bearer) return bearer;
  const cookie = request.headers.get("Cookie") || "";
  const item = cookie.split(";").map((v) => v.trim()).find((v) => v.startsWith(COOKIE_NAME + "="));
  const token = item?.slice(COOKIE_NAME.length + 1);
  return token && /^[0-9a-f]{64}$/i.test(token) ? token : null;
}
export function clientSessionCookie(token: string): string {
  return COOKIE_NAME + "=" + token + "; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=" + SESSION_TTL_SECONDS;
}
export function expiredClientSessionCookie(): string {
  return COOKIE_NAME + "=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0";
}
export async function createClientSession(env: AuthEnv, customerId: number): Promise<string> {
  const token = randomToken();
  await env.CACHE.put("client-auth:session:" + token, JSON.stringify({ customerId }), { expirationTtl: SESSION_TTL_SECONDS });
  return token;
}
async function revokeClientToken(env:AuthEnv,token:string){
  await Promise.all([
    env.CACHE.put("client-auth:revoked:"+token,"1",{expirationTtl:SESSION_TTL_SECONDS}),
    env.CACHE.delete("client-auth:session:"+token),
  ]);
}
export async function destroyClientSession(env: AuthEnv, request: Request): Promise<void> {
  const token = readClientSessionToken(request);
  if (token) await revokeClientToken(env,token);
}
function storedClientSessionId(raw:string):number|null{
  let parsed:unknown;
  try{parsed=JSON.parse(raw);}catch{return null;}
  if(!parsed||typeof parsed!=="object"||Array.isArray(parsed))return null;
  const id=(parsed as {customerId?:unknown}).customerId;
  if(typeof id!=="number"&&typeof id!=="string")return null;
  const customerId=Number(id);
  return Number.isSafeInteger(customerId)&&customerId>0?customerId:null;
}
export async function getClientSession(env: AuthEnv, request: Request, options:{touch?:boolean;throwOnError?:boolean}={}): Promise<ClientSession | null> {
  const token = readClientSessionToken(request);
  if (!token) return null;
  try {
    const raw=await readSessionPair(env.CACHE,"client-auth:session:"+token,"client-auth:revoked:"+token);
    if (!raw) return null;
    const customerId=storedClientSessionId(raw);
    if(customerId===null)return null;
    const row = await retrySessionRead(()=>env.DB.prepare(
      "SELECT c.id, c.name, c.client_code FROM customers c " +
      "JOIN customer_portal_auth a ON a.customer_id=c.id " +
      "WHERE c.id=? AND c.status='active' AND a.is_enabled=1"
    ).bind(customerId).first<{id:number;name:string;client_code:string}>());
    if (!row) {
      await env.CACHE.delete("client-auth:session:" + token);
      return null;
    }
    if(options.touch)await env.CACHE.put("client-auth:session:"+token,raw,{expirationTtl:SESSION_TTL_SECONDS});
    return { customerId: Number(row.id), name: row.name, clientCode: row.client_code };
  } catch (error) {
    if(options.throwOnError)throw error;
    return null;
  }
}
export async function verifyClientCredentials(env: AuthEnv, clientCode: string, password: string): Promise<number | null> {
  const row = await env.DB.prepare(
    "SELECT c.id, a.password_hash, a.password_salt, a.iterations " +
    "FROM customers c JOIN customer_portal_auth a ON a.customer_id=c.id " +
    "WHERE upper(c.client_code)=upper(?) AND c.status='active' AND a.is_enabled=1 LIMIT 1"
  ).bind(clientCode).first<{id:number;password_hash:string;password_salt:string;iterations:number}>();
  if (!row) return null;
  return await verifyPassword(password, row.password_hash, row.password_salt, row.iterations) ? Number(row.id) : null;
}
export async function setClientPassword(env: AuthEnv, customerId: number, password: string): Promise<void> {
  const hashed = await hashPassword(password);
  await env.DB.prepare(
    "INSERT INTO customer_portal_auth (customer_id,password_hash,password_salt,iterations,is_enabled,password_changed_at,updated_at) " +
    "VALUES (?,?,?,?,1,datetime('now'),datetime('now')) " +
    "ON CONFLICT(customer_id) DO UPDATE SET password_hash=excluded.password_hash,password_salt=excluded.password_salt," +
    "iterations=excluded.iterations,is_enabled=1,password_changed_at=datetime('now'),updated_at=datetime('now')"
  ).bind(customerId, hashed.passwordHash, hashed.passwordSalt, hashed.iterations).run();

  // KV does not support prefix deletion, so enumerate this bounded, short-lived session namespace.
  let cursor: string | undefined;
  do {
    const page = await env.CACHE.list({ prefix: "client-auth:session:", cursor });
    for (const key of page.keys) {
      const value = await env.CACHE.get(key.name);
      if (!value) continue;
      const storedId=storedClientSessionId(value);
      if(storedId===null){await env.CACHE.delete(key.name);continue;}
      if(storedId===customerId)await revokeClientToken(env,key.name.slice("client-auth:session:".length));
    }
    cursor = page.list_complete ? undefined : page.cursor;
  } while (cursor);
}
