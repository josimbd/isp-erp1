import * as SecureStore from 'expo-secure-store';
import { Platform } from 'react-native';

// The bundled web/PWA shell may be served by a different authorized ERP installation.
// Never send browser logins or recovery requests to the native build's configured host.
// SSR and insecure browser origins cannot initiate authenticated API traffic.
export const ERP_ORIGIN = Platform.OS === 'web'
  ? (typeof window !== 'undefined' && window.location.protocol === 'https:' ? window.location.origin : '')
  : (process.env.EXPO_PUBLIC_ERP_ORIGIN || '').replace(/\/$/, '');
const SESSION_KEY = 'jupiter-mobile-session-v1';
export type ActorKind = 'staff' | 'client';
export type MobileIdentity = { kind: ActorKind; name: string; role: string; permissions: string[]; customerCode?: string; staffId?: number };
type StoredSession = { kind: ActorKind; token: string; origin: string };

/** Serialize native secure-storage operations. A delayed clear from an old
 * session must not erase a newer login token saved in the meantime. */
let secureStoreTail: Promise<void> = Promise.resolve();
function secureStoreOperation<T>(operation: () => Promise<T>): Promise<T> {
  const current = secureStoreTail.then(operation, operation);
  secureStoreTail = current.then(() => undefined, () => undefined);
  return current;
}
async function readSession(): Promise<StoredSession | null> {
  if (Platform.OS === 'web') return null;
  // A new build may point at a different authorized installation. Never
  // infer the origin of an old unbound token or send it to that installation.
  apiTarget('/api/mobile/session');
  return secureStoreOperation(async () => {
    const raw = await SecureStore.getItemAsync(SESSION_KEY);
    if (!raw) return null;
    try {
      const value = JSON.parse(raw) as StoredSession;
      if (value?.origin === ERP_ORIGIN && (value?.kind === 'staff' || value?.kind === 'client') && typeof value.token === 'string' && /^[0-9a-f]{64}$/i.test(value.token)) return value;
      await SecureStore.deleteItemAsync(SESSION_KEY); return null;
    } catch { await SecureStore.deleteItemAsync(SESSION_KEY); return null; }
  });
}
// Dedicated installation credential. Never store listener or receiver keys in
// AsyncStorage, logs, app configuration, or a customer's session.
const MFS_ENROLLMENT_KEY = 'mfs-listener-enrollment-v1';
export const ENABLE_MFS_SMS_LISTENER = process.env.EXPO_PUBLIC_ENABLE_MFS_SMS_LISTENER === 'true';
// The existing API client is reused, but this opt-in feature refuses the
// legacy fallback ERP domain: an explicit installation origin is mandatory.
export function canEnrollMfsDevice(identity: MobileIdentity | null) {
  const configured=(process.env.EXPO_PUBLIC_ERP_ORIGIN||'').replace(/\/$/,'');
  let secure=false;try{const u=new URL(configured);secure=u.protocol==='https:'&&u.origin===configured&&configured===ERP_ORIGIN;}catch{}
  return ENABLE_MFS_SMS_LISTENER&&Platform.OS==='android'&&secure&&identity?.kind==='staff'&&['admin','super_admin'].includes(identity.role)&&Number.isSafeInteger(identity.staffId)&&(identity.permissions.includes('*')||(identity.permissions.includes('payment.configure')&&identity.permissions.includes('payments.settlement.settings')));
}
type MfsEnrollment={origin:string;staffId:number;deviceUuid:string;deviceToken:string};
const validMfsEnrollment=(x:unknown):x is MfsEnrollment=>{
  if(!x||typeof x!=='object')return false;
  const v=x as MfsEnrollment;
  return v.origin===ERP_ORIGIN&&Number.isSafeInteger(v.staffId)&&v.staffId>0&&typeof v.deviceUuid==='string'&&/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(v.deviceUuid)&&typeof v.deviceToken==='string'&&/^[0-9a-f]{64}$/.test(v.deviceToken);
};
export async function readMfsEnrollment(identity:MobileIdentity){
  if(!canEnrollMfsDevice(identity))return null;
  const raw=await SecureStore.getItemAsync(MFS_ENROLLMENT_KEY);
  if(!raw)return null;
  try{const v:unknown=JSON.parse(raw);if(validMfsEnrollment(v)&&v.staffId===identity.staffId)return v;}catch{}
  await SecureStore.deleteItemAsync(MFS_ENROLLMENT_KEY);
  return null;
}
export async function saveMfsEnrollment(identity:MobileIdentity,deviceUuid:unknown,deviceToken:unknown){
  if(!canEnrollMfsDevice(identity))throw Error('Listener enrollment is unavailable');
  const v={origin:ERP_ORIGIN,staffId:identity.staffId,deviceUuid,deviceToken};
  if(!validMfsEnrollment(v))throw Error('Invalid enrollment response');
  await SecureStore.setItemAsync(MFS_ENROLLMENT_KEY,JSON.stringify(v));
  return v;
}
export async function clearMfsEnrollment(){if(Platform.OS==='android')await SecureStore.deleteItemAsync(MFS_ENROLLMENT_KEY);}
export async function clearMobileSession() {
  if (Platform.OS !== 'web') await secureStoreOperation(async () => {
    try { await clearMfsEnrollment(); } finally { await SecureStore.deleteItemAsync(SESSION_KEY); }
  });
}
/** Only the build-configured ERP origin is trusted here. Tenant registration
 * must separately authorize any future runtime origin before storing sessions.
 * Validate before reading SecureStore or sending credentials. */
function apiTarget(path: string): string {
  if (typeof path !== 'string' || !/^\/api\/(?:[A-Za-z0-9_-]+\/)*[A-Za-z0-9_-]+(?:\?.*)?$/.test(path) || /[\u0000-\u001f\u007f\\#]/.test(path)) {
    throw new Error('Invalid ERP API path.');
  }
  // React Native's built-in URL implementation does not expose every WHATWG
  // property on all supported versions. Validate the authority without relying
  // on those getters; the transport still validates the actual host and TLS.
  const origin = /^https:\/\/(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*|\[[0-9a-f:.]*:[0-9a-f:.]+\])(?::([0-9]{1,5}))?$/i.exec(ERP_ORIGIN);
  if (!origin || origin[0] !== ERP_ORIGIN || (origin[1] && (Number(origin[1]) < 1 || Number(origin[1]) > 65535))) {
    throw new Error('ERP API requires a configured HTTPS origin.');
  }
  return `${ERP_ORIGIN}${path}`;
}
const expiredListeners=new Set<()=>void>();
export function onStaffSessionExpired(listener:()=>void){
  expiredListeners.add(listener);
  return ()=>{expiredListeners.delete(listener);};
}
export async function apiRequest(path: string, init: RequestInit = {}) {
  const target = apiTarget(path);
  const headers = new Headers(init.headers);
  if (init.body && !(init.body instanceof FormData) && !headers.has('Content-Type')) headers.set('Content-Type', 'application/json');
  const native = Platform.OS !== 'web';
  if (native) {
    // Native identity comes only from the origin-bound SecureStore session.
    // Do not fall back to a stale caller bearer or a prior actor's cookie jar.
    headers.delete('Authorization');
    headers.delete('Cookie');
    headers.set('Origin', ERP_ORIGIN);
    headers.set('X-Jupiter-Mobile', '1');
    const session=await readSession();
    if (session) headers.set('Authorization', `Bearer ${session.token}`);
  }
  // Require direct responses; actual native redirect handling also needs device QA.
  const response=await fetch(target, { ...init, headers, credentials: native ? 'omit' : 'include', redirect: 'error', cache: 'no-store' });
  if(response.status===401&&response.headers.get('X-Jupiter-Staff-Session')==='expired'){
    // A delayed error from a prior bearer must never erase a newer sign-in.
    const expired=!native||await secureStoreOperation(async()=>{
      const raw=await SecureStore.getItemAsync(SESSION_KEY);
      if(!raw)return false;
      const current=JSON.parse(raw) as StoredSession;
      if(current.origin!==ERP_ORIGIN||current.kind!=='staff'||headers.get('Authorization')!=='Bearer '+current.token)return false;
      try{await clearMfsEnrollment();}finally{await SecureStore.deleteItemAsync(SESSION_KEY);}
      return true;
    });
    if(expired)for(const listener of expiredListeners)listener();
  }
  return response;
}
export async function saveMobileSession(kind: ActorKind, token: unknown) {
  if (Platform.OS === 'web') return;
  if (kind !== 'staff' && kind !== 'client') throw new Error('ERP returned an invalid account type.');
  if (typeof token !== 'string' || !/^[0-9a-f]{64}$/i.test(token)) throw new Error('ERP did not establish a secure mobile session.');
  apiTarget('/api/mobile/session');
  await secureStoreOperation(() => SecureStore.setItemAsync(SESSION_KEY, JSON.stringify({ kind, token, origin: ERP_ORIGIN } satisfies StoredSession)));
}
export async function storedActorKind(): Promise<ActorKind | null> { return (await readSession())?.kind || null; }
