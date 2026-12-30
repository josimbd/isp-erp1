import * as Location from 'expo-location';
import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { AppState, Platform } from 'react-native';
import { onStaffSessionExpired, apiRequest, clearMobileSession, saveMobileSession, storedActorKind, type ActorKind, type MobileIdentity } from '@/lib/api';

type LoginInput = { identifier: string; password: string; recoveryCode?: string };
type AuthValue = { identity: MobileIdentity | null; loading: boolean; error: string; login(input: LoginInput): Promise<void>; logout(): Promise<void> };
const AuthContext = createContext<AuthValue | null>(null);
const asJson = async (response: Response) => response.json().catch(() => ({})) as Promise<any>;
async function locationPayload() {
  const existing = await Location.getForegroundPermissionsAsync();
  const permission = existing.granted || !existing.canAskAgain ? existing : await Location.requestForegroundPermissionsAsync();
  if (!permission.granted) throw new Error('Location permission is required to sign in to JupiterBD ERP.');
  const position = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Balanced });
  return { latitude: position.coords.latitude, longitude: position.coords.longitude, accuracy: position.coords.accuracy };
}
class ExpiredSession extends Error {}
async function loadIdentity(kind: ActorKind): Promise<MobileIdentity> {
  const response = await apiRequest(kind === 'staff' ? '/api/mobile/session' : '/api/client/me');
  const body = await asJson(response);
  if (response.status===401) throw new ExpiredSession(body.error||'Session expired. Please sign in again.');
  if (!response.ok || !body.success) throw new Error(body.error||'Could not verify this session. Please retry.');
  if (kind === 'staff') return { kind, name: body.user.name, role: body.user.role, staffId: body.user.staffId, permissions: body.permissions || [] };
  return { kind, name: body.customer.name, role: 'client', customerCode: body.customer.customerCode, permissions: ['client.portal.self'] };
}
export function AuthProvider({ children }: React.PropsWithChildren) {
  const [identity, setIdentity] = useState<MobileIdentity | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const restore = useCallback(async () => {
    try {
      const kind = await storedActorKind();
      if (kind) setIdentity(await loadIdentity(kind));
      else if (Platform.OS === 'web') {
        try { setIdentity(await loadIdentity('staff')); }
        catch(error) { if(!(error instanceof ExpiredSession))throw error;setIdentity(await loadIdentity('client')); }
      }
    } catch (error) {
      if(error instanceof ExpiredSession){await clearMobileSession();setIdentity(null);}
      else setError('Could not verify this session. Please retry.');
    }
    finally { setLoading(false); }
  }, []);
  useEffect(()=>onStaffSessionExpired(()=>{
    setIdentity(current=>current?.kind==='staff'?null:current);
  }),[]);
  useEffect(() => { const timer=setTimeout(()=>void restore(),0); return ()=>clearTimeout(timer); }, [restore]);
  useEffect(() => {
    if (!identity) return;
    const kind=identity.kind;
    let cancelled = false;
    let checkpointInFlight = false;
    const endSession = async (message: string) => {
      if (cancelled) return;
      await clearMobileSession();
      if (cancelled) return;
      setError(message);
      setIdentity(null);
    };
    const rejectExpiredSession = async (response: Response) => {
      if(response.status===401&&response.headers.get('X-Jupiter-Staff-Session')==='expired')return true;
      if (response.status !== 401 && response.status !== 403) return false;
      const body = await asJson(response);
      if(body.should_logout!==true)return false;
      await endSession(typeof body.error === 'string' ? body.error : 'Staff session expired. Please sign in again.');
      return true;
    };
    const checkpoint = async () => {
      // Foreground only: no background location collection or geofence bypass.
      if (kind!=='staff'||Platform.OS==='web'||cancelled || checkpointInFlight || AppState.currentState !== 'active') return;
      checkpointInFlight = true;
      try {
        const status = await apiRequest('/api/session-location');
        if (cancelled || await rejectExpiredSession(status)) return;
        if (!status.ok) return; // Network/server errors must not extend the session.
        const body = await asJson(status);
        if (cancelled || body.success !== true || body.required !== true) return;
        const permission = await Location.getForegroundPermissionsAsync();
        if (cancelled) return;
        if (!permission.granted) return;
        const position = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Balanced });
        if (cancelled || AppState.currentState !== 'active') return;
        // Preserve the GPS fix timestamp; stale cached fixes must not become fresh proof.
        const capturedAt = Number(position.timestamp);
        if (!Number.isFinite(capturedAt) || Math.abs(Date.now() - capturedAt) > 30_000) return;
        const response = await apiRequest('/api/session-location', {
          method: 'POST',
          body: JSON.stringify({
            latitude: position.coords.latitude,
            longitude: position.coords.longitude,
            accuracy: position.coords.accuracy,
            captured_at: capturedAt,
          }),
        });
        await rejectExpiredSession(response);
      } catch { /* A missed GPS fix cannot refresh the server's 60-second location TTL. */ }
      finally { checkpointInFlight = false; }
    };
    // Server location proof expires after 60 s; checkpoint every 25 s while foregrounded.
    void checkpoint();
    const timer = setInterval(() => { void checkpoint(); }, 25_000);
    // Retain the existing activity heartbeat; GPS checks are not a replacement.
    const heartbeat = async () => {
      if (cancelled || AppState.currentState !== 'active') return;
      try {
        const path=kind==='client'?'/api/client/session-heartbeat':'/api/session-heartbeat';
        const response = await apiRequest(path, { method: 'POST' });
        if (!cancelled) await rejectExpiredSession(response);
      } catch { /* Transient connectivity loss does not erase the local session. */ }
    };
    void heartbeat();
    const heartbeatTimer = setInterval(() => { void heartbeat(); }, 4 * 60 * 1000);
    const subscription = AppState.addEventListener('change', state => {
      if (state === 'active') {void heartbeat();void checkpoint();}
    });
    return () => { cancelled = true; clearInterval(timer); clearInterval(heartbeatTimer); subscription.remove(); };
  }, [identity?.kind, identity?.staffId]);
  const login = useCallback(async ({ identifier, password, recoveryCode }: LoginInput) => {
    setError('');
    const needsFix = await apiRequest('/api/portal/login')
      .then(async r => !r.ok || (await asJson(r))?.locationRequired !== false)
      .catch(() => true);
    const submit = (location?: Awaited<ReturnType<typeof locationPayload>>) => apiRequest('/api/mobile/unified-login', {
      method: 'POST',
      body: JSON.stringify({ identifier: identifier.trim(), password, ...location, ...(recoveryCode?{mfa:{method:"recovery",code:recoveryCode.trim()}}:{}) }),
    });
    let response = await submit(needsFix ? await locationPayload() : undefined);
    let body = await asJson(response);
    if (!needsFix && (response.status === 400 || response.status === 428) && body.locationRequired === true) {
      response = await submit(await locationPayload());
      body = await asJson(response);
    }
    if (!response.ok || !body.success) throw new Error(body.error || 'Sign in failed.');
    if (body.kind !== 'staff' && body.kind !== 'client') throw new Error('ERP returned an invalid account type.');
    const kind: ActorKind = body.kind;
    await saveMobileSession(kind, body.mobileToken);
    try {
      const verifiedIdentity = await loadIdentity(kind);
      setIdentity(verifiedIdentity);
    } catch (error) {
      // A successful login response is not enough: never retain an unusable
      // token if the follow-up authenticated identity check fails.
      await clearMobileSession();
      setIdentity(null);
      throw error;
    }
  }, []);
  const logout = useCallback(async () => {
    const kind = identity?.kind;
    if (kind) {
      try { await apiRequest(kind === 'staff' ? '/api/logout' : '/api/client/logout', { method: 'POST' }); } catch { /* local sign-out must still complete */ }
    }
    await clearMobileSession();
    setIdentity(null);
  }, [identity]);
  const value = useMemo(() => ({ identity, loading, error, login: async (input: LoginInput) => { try { await login(input); } catch (e) { const message = e instanceof Error ? e.message : 'Sign in failed.'; setError(message); throw e; } }, logout }), [identity, loading, error, login, logout]);
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}
export function useAuth() { const value = useContext(AuthContext); if (!value) throw new Error('AuthProvider missing'); return value; }

