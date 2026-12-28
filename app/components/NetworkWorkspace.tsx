import { useNetworkLabel } from "../lib/use-network-label";
import { UnifiedSearchBar } from "./UnifiedSearchBar";
import { useUiLanguage } from "../lib/use-ui-language";
import { buildMikrotikTelemetrySource } from "../lib/mikrotik-telemetry-source";
import { useEffect, useState } from "react";
import type { CSSProperties } from "react";

type CustomerLink = {
  id: number;
  customer_id?: number;
  customer_name?: string;
  ont_status?: string;
  ont_serial?: string;
  ont_id?: string;
  ont_name?: string;
};
type SplitterOutput = CustomerLink & { output_port_number: number; status?: string };
type Splitter = {
  id: number;
  name: string;
  split_ratio: string;
  output_count: number;
  outputs: SplitterOutput[];
  connected_customers: number;
};
type Pon = {
  id: number;
  pon_number: number;
  pon_name?: string;
  status?: string;
  total_customers?: number;
  direct_customers?: CustomerLink[];
  splitters?: Splitter[];
};
type Olt = {
  id: number;
  name: string;
  brand?: string;
  model?: string;
  ip_address?: string;
  status?: string;
  pons: Pon[];
  total_customers: number;
};
type Payload = {
  topology: Olt[];
  stats: { total_olts: number; total_pon_ports: number; total_splitters?: number; total_customers: number };
};

const dashboardGroups = [
  ["summary","Router summary"], ["telemetry","Telemetry & link history"],
  ["ports","Port status & traffic"], ["ping","Router-originated Live Ping"],
] as const;

// Ingest registration IDs and ERP inventory router IDs are different namespaces.
export function isFreshRouterSample(value:unknown,now=Date.now(),maxAge=180000){
  if(typeof value!=="string"||!value.trim())return false;
  const raw=value.trim().replace(" ","T");
  const stamp=Date.parse(/(?:Z|[+-]\d{2}:\d{2})$/i.test(raw)?raw:raw+"Z");
  return Number.isFinite(stamp)&&stamp<=now&&now-stamp<=maxAge;
}
// The status API already filters inventory to active routers and historically
// omits is_active from its projection. Accept that response contract, but reject
// an explicit inactive flag if a newer API supplies one.
export function activeInventoryRouters(data:any){
  return (Array.isArray(data?.erpRouters)?data.erpRouters:[]).filter((r:any)=>r.is_active==null||Number(r.is_active)===1);
}
export function selectedRouterSnapshot(data:any,routerId:string,interfaceData:any,ingestFailed:boolean,interfaceFailed:boolean,now=Date.now()){
  const router=activeInventoryRouters(data).find((r:any)=>String(r.id)===routerId);
  const registrations=router&&!ingestFailed?(data?.routers||[]).filter((r:any)=>Number(r.is_active)===1&&String(r.mikrotik_router_id)===routerId):[];
  const ingestIds=new Set(registrations.map((r:any)=>String(r.id)));
  const sameRouter=(row:any)=>ingestIds.has(String(row.router_id));
  const telemetry=(data?.telemetry||[]).find((row:any)=>sameRouter(row)&&isFreshRouterSample(row.received_at,now))||null;
  const aggregate=(data?.trafficSamples||[]).find((row:any)=>sameRouter(row)&&String(row.interface_name||"").toLowerCase()==="aggregate"&&isFreshRouterSample(row.source_timestamp,now)&&isFreshRouterSample(row.received_at,now))||null;
  const ports=router&&!interfaceFailed&&String(interfaceData?.router?.id)===routerId&&isFreshRouterSample(interfaceData?.polled_at,now)&&Array.isArray(interfaceData?.interfaces)?interfaceData.interfaces:null;
  const mappedIds=new Set((data?.mappings||[]).filter(sameRouter).map((m:any)=>String(m.device_id)));
  const devices=(data?.devices||[]).filter((d:any)=>mappedIds.has(String(d.id))&&String(d.status||"").toLowerCase()!=="archived");
  const count=(kind:string)=>registrations.length?devices.filter((d:any)=>String(d.device_type||d.type||"").toLowerCase()===kind).length:null;
  return {router,telemetry,aggregate,ports,olts:count("olt"),switches:count("switch")};
}

export default function NetworkWorkspace({ view }: { view: "diagram" | "setup" | "live" }) {
  const networkLabel = useNetworkLabel();
  const { t } = useUiLanguage();
  const isMikroTikView = view !== "diagram";
const [data, setData] = useState<Payload | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [monitoring, setMonitoring] = useState<any>(null);
  const [monitorError, setMonitorError] = useState("");
  const [ingestData, setIngestData] = useState<any>(null);
  const [ingestRouter, setIngestRouter] = useState("");
  const [ingestDevices, setIngestDevices] = useState<number[]>([]);
  const [ingestToken, setIngestToken] = useState("");
  const [existingSenderToken,setExistingSenderToken]=useState("");
  const [showIngestToken, setShowIngestToken] = useState(false);
  const [ingestBusy, setIngestBusy] = useState(false);
  const [ingestError,setIngestError]=useState("");
  const [ingestMessage, setIngestMessage] = useState("");
  const [interfaceRouter, setInterfaceRouter] = useState("");
  const [interfaceData, setInterfaceData] = useState<any>(null);
  const [interfaceError, setInterfaceError] = useState("");
  const [interfaceLoading, setInterfaceLoading] = useState(false);
  const [interfaceRefresh, setInterfaceRefresh] = useState(0);
  const [dashboardSections,setDashboardSections]=useState<string[]>(dashboardGroups.map(([id])=>id));
  const [portFilter,setPortFilter]=useState("all");
  const [portSearch,setPortSearch]=useState("");

  useEffect(() => {
    if (view === "diagram") return;
    let active = true;
    const refresh = async () => {
      try {
        const r = await fetch("/api/network-ingest/status", { headers: { Accept: "application/json" }, cache: "no-store" });
        const j = await r.json() as Record<string, any>;
        if (!r.ok || !j.success) throw new Error(j.error || t("Telemetry setup load failed"));
        if (active) { setIngestData(j); setIngestError(""); }
      } catch (e) {
        if (active) setIngestError(e instanceof Error ? e.message : t("Telemetry setup unavailable"));
      }
    };
    void refresh();
    const timer = window.setInterval(refresh, 30000);
    return () => { active = false; window.clearInterval(timer); };
  }, [view]);

  const issueIngestToken = async () => {
    if (!ingestRouter) { setIngestMessage(t("Select a MikroTik router first.")); return; }
    setIngestBusy(true); setExistingSenderToken(""); setIngestToken(""); setIngestMessage("");
    try {
      const r = await fetch("/api/network-ingest/credentials", { method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json" }, body: JSON.stringify({ router_id: Number(ingestRouter), device_ids: ingestDevices }) });
      const j = await r.json() as Record<string, any>;
      if (!r.ok || !j.success) throw new Error(j.error || t("Could not generate the token."));
      setIngestToken(j.token);
      setIngestMessage(t("Token generated. Copy it now and store it in the router's secure script; it will not be shown again."));
      const refresh = await fetch("/api/network-ingest/status", { cache: "no-store" });
      const data = await refresh.json() as Record<string, any>; if (data.success) setIngestData(data);
    } catch (e) { setIngestMessage(e instanceof Error ? e.message : t("Could not generate the token.")); }
    finally { setIngestBusy(false); }
  };

  // Existing telemetry routers do not need a new token to view the update template.
  // Select the sole registered router automatically; preserve explicit selections otherwise.
  const selectIngestRouter = (id: string) => {
    setIngestRouter(id);
    setExistingSenderToken("");
    setIngestToken("");
    setShowIngestToken(false);
    setIngestDevices((ingestData?.mappings||[]).filter((m:any)=>String(m.router_id)===id).map((m:any)=>Number(m.device_id)));
  };
  useEffect(() => {
    if (view !== "setup") return;
    const activeRouters=(ingestData?.routers||[]).filter((r:any)=>Number(r.is_active)===1);
    const wanted=new URLSearchParams(window.location.search).get("router_id");
    const initial=wanted?activeRouters.find((r:any)=>String(r.id)===wanted):activeRouters.length===1?activeRouters[0]:null;
    if(!ingestRouter&&initial) {
      const id=String(initial.id);
      setIngestRouter(id);
      setIngestDevices((ingestData?.mappings||[]).filter((m:any)=>String(m.router_id)===id).map((m:any)=>Number(m.device_id)));
    }
  },[ingestData,ingestRouter,view]);
  useEffect(() => {
    if (view !== "live") return;
    const activeRouters=activeInventoryRouters(ingestData);
    if(activeRouters.length&&!activeRouters.some((r:any)=>String(r.id)===interfaceRouter)) setInterfaceRouter(String(activeRouters[0].id));
    if(ingestData&&!activeRouters.length&&interfaceRouter) setInterfaceRouter("");
  },[ingestData,interfaceRouter,view]);

  useEffect(() => {
    if (view !== "live") return;
    if(!interfaceRouter){setInterfaceData(null);return;}
    let active=true;
    const poll=async()=>{
      setInterfaceLoading(true);
      try{
        const r=await fetch("/api/mikrotik/interfaces?router_id="+encodeURIComponent(interfaceRouter),{headers:{Accept:"application/json"},cache:"no-store"});
        const j=await r.json() as Record<string, any>;
        if(!r.ok||!j.success)throw new Error(j.error||"Interface polling failed");
        if(active){setInterfaceData(j);setInterfaceError("");}
      }catch(e){if(active)setInterfaceError(e instanceof Error?e.message:t("Router interface data unavailable"));}
      finally{if(active)setInterfaceLoading(false);}
    };
    void poll();
    const timer=window.setInterval(poll,60000);
    return()=>{active=false;window.clearInterval(timer);};
  },[interfaceRouter,interfaceRefresh,view]);

  useEffect(() => {
    if (view !== "diagram") return;
    let active = true;
    fetch("/api/network-topology", { headers: { Accept: "application/json" }, cache: "no-store" })
      .then(async (r) => {
        const j = await r.json() as Record<string, any>;
        if (!r.ok || !j.success) throw new Error(j.message || t("Topology load failed"));
        if (active) setData(j.data);
      })
      .catch((e) => { if (active) setError(e instanceof Error ? e.message : t("Data could not be loaded")); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [view]);

  // Gateway and device ping must come from the live API-SSL monitor.
  // HTTPS telemetry heartbeat/token status is a separate channel and must not
  // decide whether Router-originated Ping is shown as live or unavailable.
  useEffect(() => {
    if (view !== "live") return;
    let active = true;
    const refreshMonitoring = async () => {
      try {
        const r = await fetch("/api/network-monitoring", {
          headers: { Accept: "application/json" },
          cache: "no-store"
        });
        const j = await r.json() as {success?:boolean; mode?:string; targets?:unknown[]; checked_at?:string; error?:string};
        if (!r.ok || !j.success) throw new Error(j.error || "Live RouterOS monitoring unavailable.");
        if (active) {
          setMonitoring({
            mode: j.mode === "paused" ? "paused" : j.mode === "unavailable" ? "unavailable" : j.mode === "live" && Array.isArray(j.targets) && j.targets.length ? "live" : "unconfigured",
            checked_at: j.checked_at || null,
            targets: Array.isArray(j.targets) ? j.targets : []
          });
          setMonitorError("");
        }
      } catch (e) {
        if (active) {
          setMonitorError(e instanceof Error ? e.message : "Live RouterOS monitoring unavailable.");
          setMonitoring(null);
        }
      }
    };
    void refreshMonitoring();
    const timer = window.setInterval(refreshMonitoring, 30000);
    return () => { active = false; window.clearInterval(timer); };
  }, [view]);

  const [ingestRosVersion, setIngestRosVersion] = useState<"7"|"6">("7");
  const readySenderToken=ingestToken||(/^[0-9a-f]{64}$/i.test(existingSenderToken)?existingSenderToken:"");
  const currentRouterToken = readySenderToken || "REUSE_EXISTING_LEGACY_TELEMETRY_TOKEN_FROM_ROUTER_SCRIPT";
  const ingestScript = ingestRouter
    ? buildMikrotikTelemetrySource(window.location.origin + "/api/network-ingest/" + ingestRouter, currentRouterToken, ingestRosVersion)
    : "";
  const card: CSSProperties = { background: "#fff", border: "1px solid #e5eaf2", borderRadius: 14, padding: 16 };
  const statusColor = (s?: string) => {
    const v = (s || "unknown").toLowerCase();
    return v === "online" || v === "active" || v === "connected" ? "#15966b"
      : v === "offline" || v === "inactive" || v === "disconnected" ? "#dc5656" : "#8792a6";
  };
  const selected=selectedRouterSnapshot(ingestData,interfaceRouter,interfaceData,Boolean(ingestError),Boolean(interfaceError));
  const latestAggregateTraffic=selected.aggregate;
  const shown=(id:string)=>dashboardSections.includes(id);
  const visiblePorts=(selected.ports||[]).filter((p:any)=>(portFilter==="all"||p.status===portFilter)&&(!portSearch.trim()||String(p.name||"").toLowerCase().includes(portSearch.trim().toLowerCase())));
  const measured=(value:unknown)=>typeof value==="number"&&Number.isFinite(value)&&value>=0;
  const formatAggregateRate = (bps: unknown) => {
    if(bps==null||bps==="")return "—";
    const value = Number(bps);
    if (!Number.isFinite(value) || value < 0) return "—";
    if (value >= 1_000_000_000) return (value / 1_000_000_000).toFixed(2) + " Gbps";
    if (value >= 1_000_000) return (value / 1_000_000).toFixed(2) + " Mbps";
    if (value >= 1_000) return (value / 1_000).toFixed(2) + " Kbps";
    return value.toFixed(0) + " bps";
  };  const customerPill = (c: CustomerLink, key: string) => (
    <span className="nt-customer" key={key}>
      <i className="nt-dot" style={{ background: statusColor(c.ont_status) }} />
      {c.customer_name || c.ont_name || t("Customer")}
      {c.ont_serial ? " · " + c.ont_serial : ""}
      {" · " + (c.ont_status || t("Unknown"))}
    </span>
  );

  // This is observed ingestion evidence, not confirmation that a new script is installed.
  // pingHistory is sorted by ERP receipt time, newest first, and limited to 100 rows.
  const latestPingByRouter = new Map<number, any>();
  for (const sample of (ingestData?.pingHistory || [])) {
    const routerId = Number(sample.router_id);
    if (!latestPingByRouter.has(routerId)) latestPingByRouter.set(routerId, sample);
  }
  const parseReceivedAtUtc = (value: unknown) => {
    const raw = String(value || "").trim();
    const iso = raw.replace(" ", "T");
    const normalized = /(?:Z|[+-][0-9]{2}:[0-9]{2})$/i.test(iso) ? iso : iso + "Z";
    const timestamp = Date.parse(normalized);
    return Number.isFinite(timestamp) ? timestamp : null;
  };
  const latestRouterPingEvidence = Array.from(latestPingByRouter.values()).map((sample: any) => {
    const receivedTime = parseReceivedAtUtc(sample.received_at);
    const fresh = receivedTime !== null && Date.now() >= receivedTime && Date.now() - receivedTime <= 180000;
    const sourceRecorded = Boolean(String(sample.source_ip || "").trim());
    const gatewayRecorded = Boolean(String(sample.gateway_ip || "").trim());
    const destAddress = String(sample.destination_ip || sample.target_address || "").trim();
    const destinationRecorded = /^(?:\d{1,3}\.){3}\d{1,3}$/.test(destAddress) && destAddress.split(".").every(part => Number(part) <= 255);
    return { sample, fresh, sourceRecorded, gatewayRecorded, destinationRecorded, verified: fresh && sourceRecorded && gatewayRecorded && destinationRecorded };
  });

  return <div className="nt-workspace" style={{ color: "var(--jos-ink,#17233d)" }}>
    <style>{`.nt-grid{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:12px;margin:18px 0}.nt-stat{background:#fff;border:1px solid #e5eaf2;border-radius:12px;padding:15px}.nt-flow{display:flex;align-items:center;justify-content:center;gap:10px;flex-wrap:wrap;padding:20px 8px}.nt-node{min-width:130px;text-align:center;border:1px solid #dce5f1;border-radius:12px;padding:14px;background:#f8faff}.nt-arrow{font-size:22px;color:#8090a8}.nt-olt{border:1px solid #dce5f1;border-radius:13px;padding:15px;margin-top:14px;background:#fff}.nt-pon{background:#f7f9fd;border:1px solid #e5eaf2;border-radius:10px;padding:12px;margin-top:10px}.nt-splitter{background:#fff;border:1px dashed #cbd5e1;border-radius:9px;padding:10px;margin:10px 0 0 12px}.nt-customer{display:inline-flex;gap:6px;align-items:center;background:#fff;border:1px solid #e5eaf2;border-radius:20px;padding:6px 9px;margin:5px 5px 0 0;font-size:12px}.nt-dot{width:8px;height:8px;border-radius:50%;display:inline-block}@media(max-width:760px){.nt-grid{grid-template-columns:repeat(2,minmax(0,1fr)}}@media(max-width:600px){.nt-flow{gap:6px}.nt-node{min-width:100px;padding:10px;font-size:12px}.nt-arrow{font-size:16px}}`}</style>

    {isMikroTikView ? (
      <header style={{display:"flex",justifyContent:"space-between",alignItems:"center",gap:12,flexWrap:"wrap",marginBottom:14}}>
        <div><div style={{fontSize:12,color:"#78869d"}}>{t("NETWORK OPERATIONS")}</div><h1 style={{fontSize:25,margin:"3px 0 5px"}}>{t(view==="setup"?"Router Telemetry Setup":"Live Telemetry & Ping")}</h1>{view==="live"&&<p style={{margin:0,color:"#78869d"}}>{t("CGNAT HTTPS telemetry · router status, ping history, ports and live traffic")}</p>}</div>
        <button onClick={() => location.reload()} style={{ padding: "10px 14px", border: "1px solid #dce4ef", background: "#fff", borderRadius: 9 }}>↻ {t("Refresh")}</button>
      </header>
    ) : (
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
        <div><h1 style={{ fontSize: 25, margin: "0 0 5px" }}>{t("Network Diagram")}</h1><p style={{ margin: 0, color: "#78869d" }}>{t("OLT → PON → Splitter → ONU → Customer topology")}</p></div>
        <a href="/network/ip-management" style={{ padding: "10px 14px", border: "1px solid #dce4ef", background: "#fff", borderRadius: 9, textDecoration: "none", color: "#941b81", fontWeight: 650 }}>{t("IP Management")}</a>
        <a href="/modules/network" style={{padding:"10px 14px",border:"1px solid #b7daca",background:"#eaf8f1",borderRadius:9,textDecoration:"none",color:"#08664d",fontWeight:700}}>{t("OLT / Switch Auto Discovery & CRUD")}</a>
        <button onClick={() => location.reload()} style={{ padding: "10px 14px", border: "1px solid #dce4ef", background: "#fff", borderRadius: 9 }}>↻ {t("Refresh")}</button>
      </div>
    )}
    {isMikroTikView&&ingestError&&<p role="alert">{ingestError}</p>}
    {view==="setup"&&<section id="mikrotik-agent-setup" style={{ ...card, marginTop: 16, scrollMarginTop: 18 }}>
      <h2 style={{fontSize:18,margin:"0 0 5px"}}>{t("Cloudflare HTTPS Telemetry Setup")}</h2>
      <p style={{fontSize:12,color:"#78869d",margin:"0 0 12px"}}>{t("CGNAT/Private IP support: The router sends heartbeat and device status to Cloudflare over HTTPS. No inbound UDP or public router port is required.")}</p>
      <p><a href="/modules/mikrotik">{t("Add or edit a MikroTik router")}</a></p>
      <label style={{fontSize:12,fontWeight:650}}>{t("MikroTik Router")}
        <select disabled={ingestBusy} value={ingestRouter} onChange={e=>selectIngestRouter(e.target.value)} style={{display:"block",width:"100%",padding:10,marginTop:5,border:"1px solid #dce4ef",borderRadius:8}}>
          <option value="">{t("Select router")}</option>
          {(ingestData?.routers||[]).filter((r:any)=>r.is_active).map((r:any)=><option key={r.id} value={r.id}>{r.name} · HTTPS</option>)}
        </select>
      </label>
      <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",gap:8,marginTop:14,flexWrap:"wrap"}}>
        <strong style={{fontSize:13}}>{t("Registered Routers")} ({(ingestData?.routers||[]).filter((r:any)=>r.is_active).length})</strong>
        <span style={{fontSize:11,color:"#78869d"}}>{t("Each router has its own ID and token")}</span>
      </div>
      {(ingestData?.routers||[]).length > 0 ? <div style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(220px,1fr))",gap:8,marginTop:10}}>
        {(ingestData?.routers||[]).filter((r:any)=>r.is_active).map((r:any)=>{
          const seen = r.last_seen_at ? Date.parse(r.last_seen_at + (String(r.last_seen_at).endsWith("Z") ? "" : "Z")) : NaN;
          const fresh = Number.isFinite(seen) && Date.now() - seen <= 180000;
          return <div key={r.id} style={{border:"1px solid #e5eaf2",borderRadius:9,padding:10,background:"#fbfdff"}}>
            <div style={{display:"flex",justifyContent:"space-between",gap:8,alignItems:"center"}}>
              <strong style={{fontSize:12}}>{r.name} <span style={{fontWeight:500,color:"#8792a6"}}>#{r.id}</span></strong>
              <span style={{fontSize:10,fontWeight:700,color:fresh?"#15966b":"#b7791f"}}>{fresh?t("HEARTBEAT OK"):r.last_seen_at?t("STALE"):t("WAITING")}</span>
            </div>
            <div style={{fontSize:11,color:"#78869d",marginTop:5}}>{r.last_seen_at ? <>{t("Last heartbeat")}: {new Date(seen).toLocaleString()}</> : t("No heartbeat has been received yet")}</div>
             <button type="button" disabled={ingestBusy||ingestRouter===String(r.id)} onClick={()=>selectIngestRouter(String(r.id))} style={{fontSize:11,marginTop:8,border:"1px solid #cbd5e1",borderRadius:6,padding:"6px 9px",background:"#fff",fontWeight:700,color:"#155e75",opacity:ingestRouter===String(r.id)?0.7:1}}>{ingestRouter===String(r.id)?t("Selected — Script below"):t("Select Router · View Script (No Token Rotation)")}</button>
          </div>;
        })}
      </div> : null}
      <div style={{marginTop:12}}><strong style={{fontSize:13}}>{t("Which device status should this router send?")}</strong>
        <div style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(210px,1fr))",gap:6,marginTop:8,maxHeight:190,overflowY:"auto"}}>
          {(ingestData?.devices||[]).map((d:any)=><label key={d.id} style={{fontSize:12,display:"flex",gap:7,alignItems:"center",padding:7,border:"1px solid #e5eaf2",borderRadius:8}}>
            <input type="checkbox" checked={ingestDevices.includes(d.id)} onChange={e=>setIngestDevices(old=>e.target.checked?[...old,d.id]:old.filter(x=>x!==d.id))}/>
            <span>{d.name} <small style={{color:"#8792a6"}}>({d.type}{d.ip_address?" · "+d.ip_address:""})</small></span>
          </label>)}
          {!ingestData?.devices?.length ? <span style={{fontSize:12,color:"#8792a6"}}>{t("No network devices are registered.")}</span> : null}
        </div>
      </div>
      <button disabled={ingestBusy||!ingestRouter} onClick={issueIngestToken} style={{marginTop:12,padding:"10px 14px",border:0,borderRadius:8,background:"#941b81",color:"#fff",fontWeight:650,opacity:(ingestBusy||!ingestRouter)?0.55:1}}>{ingestBusy?t("Generating token…"):t("Generate / Rotate Router Token")}</button>
      {ingestMessage ? <p role="status" style={{fontSize:12,color:ingestToken?"#15803d":"#b45309"}}>{t(ingestMessage)}</p> : null}
      {ingestToken ? <div style={{marginTop:8,padding:10,border:"1px solid #f0d28a",borderRadius:8,background:"#fffbeb"}}>
        <strong style={{fontSize:12}}>{t("One-time Router Token")}</strong>
        <div style={{display:"flex",alignItems:"center",gap:8,marginTop:7}}>
          <code style={{display:"block",flex:1,minWidth:0,overflowWrap:"anywhere",fontSize:11,margin:0}}>{showIngestToken ? ingestToken : "•".repeat(Math.min(ingestToken.length, 32))}</code>
          <button type="button" onClick={()=>setShowIngestToken(value=>!value)} aria-label={showIngestToken ? t("Hide router token") : t("Show router token")} title={showIngestToken ? t("Hide token") : t("Show token")} style={{flexShrink:0,width:38,height:34,border:"1px solid #d6b96d",borderRadius:7,background:"#fff",cursor:"pointer",fontSize:17}}>{<svg aria-hidden="true" width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M2 12s3.7-7 10-7 10 7 10 7-3.7 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="2.5"/>{showIngestToken&&<path d="M3 3 21 21"/>}</svg>}</button>
        </div>
        <button onClick={()=>navigator.clipboard.writeText(ingestToken)} style={{marginTop:8,padding:"7px 10px",border:"1px solid #d6b96d",borderRadius:7,background:"#fff"}}>{t("Copy Token")}</button>
      </div> : null}
      <p style={{fontSize:11,color:"#8792a6",marginBottom:0}}>{t("Tokens are not stored as plaintext in D1. Rotating a token immediately invalidates the previous token.")}</p>
      {ingestRouter ? <div style={{marginTop:14,padding:12,border:"1px solid #dce5ef",borderRadius:9,background:"#f8fafc"}}>
        <div style={{display:"flex",gap:10,alignItems:"center",flexWrap:"wrap",justifyContent:"space-between"}}>
          <strong style={{fontSize:13}}>{networkLabel("RouterOS HTTPS Push Script")} {ingestToken?t("(New Token)"):t("(Reuse Existing Token — No Rotation)")}</strong>
          <select aria-label={t("RouterOS version")} value={ingestRosVersion} onChange={e=>setIngestRosVersion(e.target.value as "6"|"7")} style={{padding:8,border:"1px solid #dce4ef",borderRadius:7,background:"#fff"}}>
            <option value="7">RouterOS v7</option><option value="6">RouterOS v6</option>
          </select>
        </div>
        <p style={{fontSize:11,color:"#64748b"}}>{t("This script reports router identity/model, RouterOS version, uptime, CPU/RAM, ICMP probes to Google/Facebook/YouTube/WhatsApp/IMO/Cloudflare, and interface UP/DOWN status. It also reports gateway, source, and destination IPs. Deploying ERP does not change scripts already running on the router. Keep the router clock synchronized to Bangladesh time (+06:00) with NTP. Share scripts containing a token only with trusted RouterOS administrators.")}</p>
        {!ingestToken?<div role="note" style={{padding:10,background:"#fff7ed",border:"1px solid #fed7aa",borderRadius:8,fontSize:12,color:"#7c2d12",marginBottom:9}}><strong>{t("Use the combined installer when Router Agent is active.")}</strong> {t("MikroTik Management → 1-Line Installer sets up PPPoE and read-only monitoring together. This Network Map token/script flow is only for legacy standalone telemetry; never paste the josmt_ Router Agent key here.")}</div>:null}
        {!ingestToken&&<label style={{display:"grid",gap:4,marginBottom:8}}>{t("Existing HTTPS sender token (local script only)")}
          <input name="local-sender-credential" type="password" autoComplete="off" spellCheck={false} maxLength={64} value={existingSenderToken}
            onChange={e=>setExistingSenderToken(e.target.value.trim())}/></label>}
        {existingSenderToken&&!readySenderToken&&<p role="alert">{t("Enter the 64 hexadecimal characters from this router’s HTTPS sender.")}</p>}
        <pre style={{whiteSpace:"pre-wrap",overflowWrap:"anywhere",maxHeight:320,overflowY:"auto",padding:10,background:"#0f172a",color:"#e2e8f0",borderRadius:8,fontSize:11}}>{readySenderToken&&!showIngestToken?ingestScript.replace(readySenderToken,"••••••••"):ingestScript}</pre>
        <button disabled={!!existingSenderToken&&!readySenderToken} onClick={()=>navigator.clipboard.writeText(ingestScript)} style={{padding:"8px 12px",border:"1px solid #cbd5e1",borderRadius:7,background:"#fff",fontWeight:650}}>{readySenderToken?t("Copy RouterOS Script"):t("Copy Script Template (Token Placeholder)")}</button>
        <p style={{fontSize:11,color:"#9a6700",marginBottom:0}}>{t("Keep the existing 30-second scheduler unchanged; do not create a second scheduler. RouterOS does not install new code automatically. Back up the existing script, preserve its token and endpoint, then update and test it manually. After running it, verify the new gateway, source, and destination IPs in Packet Loss History → Live Evidence. Do not disable certificate validation. Ping results show ICMP reachability and do not guarantee that an application or service is fully available.")}</p>
      </div> : null}
    </section>}

    {view==="live" ? <>
    <style>{`.nt-workspace [hidden]{display:none!important}.nt-router-controls{display:flex;align-items:center;gap:12px;flex-wrap:wrap;padding:12px;border:1px solid var(--jos-line,#dce5ef);border-radius:9px;background:var(--jos-paper,#fff)}.nt-router-controls select,.nt-router-controls input:not([type=checkbox]),.nt-router-controls button{max-width:100%;padding:7px;border:1px solid var(--jos-line,#dce5ef);border-radius:6px;background:var(--jos-paper,#fff);color:var(--jos-ink,#17233d)}.nt-router-controls details label{display:flex;align-items:center;gap:6px;margin:7px 0}.nt-summary-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(140px,100%),1fr));gap:9px;margin:10px 0}.nt-summary-grid>div{padding:12px;border:1px solid var(--jos-line,#dce5ef);border-radius:9px;background:var(--jos-paper,#fff)}.nt-summary-grid strong{font-size:20px;display:block;margin-top:5px}.nt-port-strip{display:flex;flex-wrap:wrap;gap:6px;margin:10px 0}.nt-port-strip span{border:1px solid var(--jos-line,#dce5ef);border-top:4px solid #8792a6;border-radius:5px;padding:6px;overflow-wrap:anywhere}.nt-port-strip span[data-status=up]{border-top-color:#15966b}.nt-port-strip span[data-status=down]{border-top-color:#dc5656}`}</style>
    <div className="nt-router-controls">
      <label>{t("Router")} <select value={interfaceRouter} onChange={e=>{setInterfaceRouter(e.target.value);setInterfaceData(null);setInterfaceError("");}}>
        <option value="">{t("Select connected MikroTik")}</option>{activeInventoryRouters(ingestData).map((r:any)=><option key={r.id} value={r.id}>{r.name}</option>)}
      </select></label>
      <button type="button" onClick={()=>{setInterfaceData(null);setInterfaceError("");setInterfaceRefresh(v=>v+1);}} disabled={!interfaceRouter||interfaceLoading}>↻ {t("Refresh ports")}</button>
      <details><summary>{t("Customize View & Columns")}</summary>
        {dashboardGroups.map(([id,label])=><label key={id}><input type="checkbox" checked={shown(id)} onChange={e=>setDashboardSections(old=>e.target.checked?[...old,id]:old.filter(k=>k!==id))}/>{t(label)}</label>)}
        <button type="button" onClick={()=>setDashboardSections(dashboardGroups.map(([id])=>id))}>{t("Reset")}</button>
      </details>
    </div>
    <section hidden={!shown("summary")} aria-label={t("Router summary")}>
      <h2 style={{fontSize:18}}>{t("Router summary")} {selected.router?.name||""}</h2>
      <div className="nt-summary-grid">{[
        [t("Observed ports"),selected.ports?.length??"—"],
        [networkLabel("UP / DOWN"),selected.ports?selected.ports.filter((p:any)=>p.status==="up").length+" / "+selected.ports.filter((p:any)=>p.status==="down").length:"—"],
        [t("Mapped visible OLTs"),selected.olts??"—"],
        [t("Mapped visible switches"),selected.switches??"—"],
        [t("CPU"),measured(selected.telemetry?.cpu_load)?selected.telemetry.cpu_load+"%":"—"],
        [t("Aggregate RX"),formatAggregateRate(latestAggregateTraffic?.rx_bps)],
        [t("Aggregate TX"),formatAggregateRate(latestAggregateTraffic?.tx_bps)],
      ].map(([label,value])=><div key={label}><small>{label}</small><strong>{value}</strong></div>)}</div>
      <small>{t("Counts use returned interface observations and permitted device mappings, not a full inventory scan.")}</small>
      {selected.ports?.length>0&&<div className="nt-port-strip" aria-label={t("Port status")}>{selected.ports.map((p:any)=><span key={p.name} data-status={p.status}>{p.name} · {t(String(p.status||"unknown").toUpperCase())}</span>)}</div>}
    </section>
    <section hidden={!shown("telemetry")} id="mikrotik-operations" style={{ ...card, marginTop: 16, scrollMarginTop: 18 }}>
      <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",gap:10,flexWrap:"wrap"}}>
        <div><h2 style={{fontSize:18,margin:"0 0 4px"}}>{t("MikroTik Live Telemetry & Link Status")}</h2><p style={{fontSize:12,color:"#78869d",margin:0}}>{t("CGNAT HTTPS push · refreshes every 30 seconds")}</p></div>
        <span style={{fontSize:11,color:"#64748b"}}>{(ingestData?.telemetry||[]).length} {t("router snapshots")}</span>
      </div>
      {(ingestData?.telemetry||[]).length ? <div style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(220px,1fr))",gap:9,marginTop:12}}>
        {(ingestData?.telemetry||[]).map((r:any)=><div key={r.router_id} style={{border:"1px solid #e5eaf2",borderRadius:10,padding:11,background:"#fbfdff"}}>
          <div style={{display:"flex",justifyContent:"space-between",gap:8}}><strong style={{fontSize:13}}>{r.identity||r.router_name}</strong><span style={{fontSize:10,color:isFreshRouterSample(r.received_at)&&!ingestError?"#15966b":"#8792a6",fontWeight:700}}>{t(isFreshRouterSample(r.received_at)&&!ingestError?"LIVE DATA":"STALE SAMPLE")}</span></div>
          <div style={{fontSize:11,color:"#64748b",marginTop:5}}>{r.board_name||t("Model pending")} · RouterOS {r.routeros_version||"—"}</div>
          <div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:6,marginTop:8,fontSize:11}}>
            <span>{t("CPU: ")}<b>{r.cpu_load==null?"—":r.cpu_load+"%"}</b></span><span>{t("Uptime: ")}<b>{r.uptime||"—"}</b></span>
            <span>{t("Free RAM: ")}<b>{r.free_memory!=null?Math.round(Number(r.free_memory)/1048576)+" MB":"—"}</b></span>
            <span>{t("Total RAM: ")}<b>{r.total_memory!=null?Math.round(Number(r.total_memory)/1048576)+" MB":"—"}</b></span>
          </div>
          <div style={{fontSize:10,color:"#94a3b8",marginTop:7}}>{t("Updated: ")}{parseReceivedAtUtc(r.received_at)!==null?new Date(parseReceivedAtUtc(r.received_at)!).toLocaleString():"—"}</div>
        </div>)}
      </div> : <p style={{fontSize:12,color:"#8792a6",marginTop:10}}>{t("No router telemetry has been received yet. Live data will appear after the generated script is run in RouterOS; demo data is not shown.")}</p>}
      <h3 style={{fontSize:14,margin:"16px 0 8px"}}>{t("Internet target ping from MikroTik")}</h3>
      {(monitoring?.targets||[]).length ? <div style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(130px,1fr))",gap:7}}>
        {(monitoring.targets||[]).map((p:any,i:number)=><div key={p.source_router_id+"-"+p.address+"-"+i} style={{border:"1px solid #e5eaf2",borderRadius:8,padding:9}}>
          <div style={{fontSize:12,fontWeight:700}}>{p.name}</div>
          <div style={{fontSize:11,fontWeight:700,color:p.online===true?"#15966b":p.online===false?"#dc5656":"#64748b",marginTop:4}}>{p.online===true?t("ONLINE"):p.online===false?t("OFFLINE"):t("UNKNOWN")}</div>
          <div style={{fontSize:10,color:"#64748b"}}>{p.latency_ms!=null?Number(p.latency_ms).toFixed(1)+" ms":t("Latency unavailable")} · {t("loss")} {p.packet_loss!=null?Number(p.packet_loss).toFixed(0)+"%":"—"}</div>
          <div style={{fontSize:10,color:"#94a3b8"}}>{p.source_router||t("API-SSL Router")} · {p.address||t("Address unavailable")}</div>
        </div>)}
      </div> : <p style={{fontSize:12,color:"#8792a6"}}>{monitorError||t("No API-SSL live ping data is available yet. Check the router monitoring connection; older HTTPS telemetry samples are not presented as live ping data.")}</p>}
      <h3 style={{fontSize:14,margin:"16px 0 8px"}}>{t("Ping Source IP / Gateway Verification")}</h3>
       <p style={{fontSize:11,color:"#64748b",margin:"0 0 8px"}}>{t("Read-only evidence from the most recently received ping sample for each router (latest 100 stored history records). VERIFIED means a sample received within 3 minutes contains actual Gateway IP, Source IP and Destination IP. ERP code deployment does not update an installed MikroTik script. Missing values are never guessed.")}</p>
       {latestRouterPingEvidence.length ? <div style={{overflowX:"auto",border:"1px solid #e5eaf2",borderRadius:9}}>
         <table style={{width:"100%",borderCollapse:"collapse",fontSize:11,minWidth:850}}>
           <thead><tr style={{background:"#f6f9fc",textAlign:"left"}}>{["Router","Evidence","Source IP","Destination IP","Gateway","ERP Received (UTC)","Event ID"].map(h=><th key={h} style={{padding:9,borderBottom:"1px solid #e5eaf2"}}>{networkLabel(h)}</th>)}</tr></thead>
           <tbody>{latestRouterPingEvidence.map(({sample,fresh,sourceRecorded,gatewayRecorded,destinationRecorded,verified})=><tr key={"proof-"+sample.router_id}>
             <td style={{padding:9,borderBottom:"1px solid #eef2f7"}}>{sample.router_name||t("Router")+" #"+sample.router_id}</td>
             <td style={{padding:9,borderBottom:"1px solid #eef2f7",fontWeight:700,color:verified?"#15803d":"#b45309"}}>{verified?t("VERIFIED"):fresh?(sourceRecorded||gatewayRecorded||destinationRecorded?t("PARTIAL METADATA"):t("METADATA MISSING")):t("STALE SAMPLE")}</td>
             <td style={{padding:9,borderBottom:"1px solid #eef2f7"}}>{sample.source_ip||t("Not recorded")}</td>
             <td style={{padding:9,borderBottom:"1px solid #eef2f7"}}>{sample.destination_ip||sample.target_address||t("Not recorded")}</td>

             <td style={{padding:9,borderBottom:"1px solid #eef2f7"}}>{sample.gateway_ip||t("Not recorded")}</td>
             <td style={{padding:9,borderBottom:"1px solid #eef2f7"}}>{sample.received_at||"—"}</td>
             <td style={{padding:9,borderBottom:"1px solid #eef2f7",fontFamily:"monospace",wordBreak:"break-all"}}>{sample.event_id||"—"}</td>
           </tr>)}</tbody>
         </table>
       </div> : <p style={{fontSize:12,color:"#8792a6"}}>{t("No stored ping sample is visible. The installed MikroTik script and authenticated ingestion need verification; no router data is fabricated.")}</p>}
       <h3 style={{fontSize:14,margin:"16px 0 8px"}}>{t("Packet Loss Events (1% or higher)")}</h3>
      <div style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(150px,1fr))",gap:8,margin:"10px 0"}}>
        {Object.values((ingestData?.pingHistory||[]).filter((p:any)=>Number.isFinite(Number(p.packet_loss))&&Number(p.packet_loss)>=1).reduce((acc:any,p:any)=>{
          const key=String(p.target_label||p.target_key||"Unknown");
          if(!acc[key])acc[key]={name:key,count:0,total:0,max:0,latest:""};
          acc[key].count++;acc[key].total+=Number(p.packet_loss);acc[key].max=Math.max(acc[key].max,Number(p.packet_loss));
          if(String(p.source_timestamp||"")>acc[key].latest)acc[key].latest=String(p.source_timestamp||"");
          return acc;
        },{})).map((s:any)=><div key={s.name} style={{border:"1px solid #e5eaf2",borderRadius:8,padding:10}}>
          <b style={{fontSize:12}}>{s.name}</b>
          <div style={{fontSize:11,marginTop:4}}>{t("Events: ")}{s.count} · {t("Max: ")}{s.max.toFixed(1)}% · {t("Avg: ")}{(s.total/s.count).toFixed(1)}%</div>
          <div style={{fontSize:10,color:"#64748b"}}>{t("Latest: ")}{s.latest||t("Unknown")}</div>
        </div>)}
      </div>

      <p style={{fontSize:11,color:"#64748b",margin:"0 0 8px"}}>{t("Showing matching records from the latest telemetry batch only. This is not yet the lifetime report. Source IP, hop path and hop-specific loss require separately verified router measurements; missing values are not inferred. PDF verification is not yet available.")}</p>
      {(ingestData?.pingHistory||[]).filter((p:any)=>Number.isFinite(Number(p.packet_loss))&&Number(p.packet_loss)>=1).length ? <div style={{overflowX:"auto",border:"1px solid #e5eaf2",borderRadius:9}}>
        <table style={{width:"100%",borderCollapse:"collapse",fontSize:11,minWidth:900}}>
          <thead><tr style={{background:"#f6f9fc",textAlign:"left"}}>{["Router","Target / Destination IP","Loss","Source IP","Gateway IP","Event Time","Received Time","Event ID"].map(h=><th key={h} style={{padding:9,borderBottom:"1px solid #e5eaf2"}}>{networkLabel(h)}</th>)}</tr></thead>
          <tbody>{(ingestData?.pingHistory||[]).filter((p:any)=>Number.isFinite(Number(p.packet_loss))&&Number(p.packet_loss)>=1).map((p:any)=><tr key={"loss-"+p.router_id+"-"+p.event_id}>
            <td style={{padding:9,borderBottom:"1px solid #eef2f7"}}>{p.router_name||"—"}</td>
            <td style={{padding:9,borderBottom:"1px solid #eef2f7"}}>{p.target_label||p.target_key||"—"}<div style={{color:"#64748b"}}>{p.target_address||t("Unknown")}</div></td>
            <td style={{padding:9,borderBottom:"1px solid #eef2f7",fontWeight:700,color:Number(p.packet_loss)>=50?"#b91c1c":"#b45309"}}>{Number(p.packet_loss).toFixed(1)}%</td>
            <td style={{padding:9,borderBottom:"1px solid #eef2f7"}}>{p.source_ip||t("Not recorded")}</td>
            <td style={{padding:9,borderBottom:"1px solid #eef2f7"}}>{p.gateway_ip||t("Not recorded")}</td>


            <td style={{padding:9,borderBottom:"1px solid #eef2f7"}}>{p.source_timestamp||"—"}</td>
            <td style={{padding:9,borderBottom:"1px solid #eef2f7"}}>{p.received_at||"—"}</td>
            <td style={{padding:9,borderBottom:"1px solid #eef2f7",fontFamily:"monospace",wordBreak:"break-all"}}>{p.event_id||"—"}</td>
          </tr>)}</tbody>
        </table>
      </div> : <p style={{fontSize:12,color:"#8792a6"}}>{t("Latest loaded samples contain no packet loss events of 1% or higher.")}</p>}
      <h3 style={{fontSize:14,margin:"16px 0 8px"}}>{t("Ping Telemetry Sample History / Raw Data")}</h3>
      <p style={{fontSize:11,color:"#64748b",margin:"0 0 8px"}}>{t("Check the router, router source time, ERP receive time, and unique event ID for each record. LEGACY FIXED-IP records are results from older fixed-IP tests; they remain stored but must not be treated as current DNS-resolved live-target results. Raw payloads do not contain a Bearer token.")}</p>
      {(ingestData?.pingHistory||[]).length ? <div style={{overflowX:"auto",border:"1px solid #e5eaf2",borderRadius:9}}>
        <table style={{width:"100%",borderCollapse:"collapse",fontSize:11,minWidth:900}}>
          <thead><tr style={{background:"#f6f9fc",textAlign:"left"}}>{["Router Name","Target","Result","Latency","Source Timestamp","Received Time","Event ID","Raw Data"].map(h=><th key={h} style={{padding:9,borderBottom:"1px solid #e5eaf2",whiteSpace:"nowrap"}}>{networkLabel(h)}</th>)}</tr></thead>
          <tbody>{(ingestData.pingHistory||[]).map((p:any)=><tr key={p.router_id+"-"+p.event_id}>
            <td style={{padding:9,borderBottom:"1px solid #eef2f7",fontWeight:700}}>{p.router_name}</td>
            <td style={{padding:9,borderBottom:"1px solid #eef2f7"}}>{p.target_label}{["8.8.8.8","157.240.1.35","142.250.72.14","1.1.1.1"].includes(String(p.target_address||"")) ? <div style={{display:"inline-block",marginLeft:5,padding:"2px 5px",borderRadius:5,background:"#fff4df",color:"#9a6700",fontSize:9,fontWeight:700}}>{t("LEGACY FIXED-IP")}</div> : null}<div style={{color:"#94a3b8"}}>{p.target_address||"—"}</div></td>
            <td style={{padding:9,borderBottom:"1px solid #eef2f7",color:p.status==="online"?"#15966b":"#dc5656",fontWeight:700}}>{t(String(p.status||"").toUpperCase())}</td>
            <td style={{padding:9,borderBottom:"1px solid #eef2f7",whiteSpace:"nowrap"}}>{p.latency_ms==null?"—":Number(p.latency_ms).toFixed(2)+" ms"} · {p.packet_loss==null?"—":Number(p.packet_loss).toFixed(0)+"% "+t("loss")}</td>
            <td style={{padding:9,borderBottom:"1px solid #eef2f7",whiteSpace:"nowrap"}}>{p.source_timestamp||"—"}</td>
            <td style={{padding:9,borderBottom:"1px solid #eef2f7",whiteSpace:"nowrap"}}>{p.received_at||"—"}</td>
            <td style={{padding:9,borderBottom:"1px solid #eef2f7",fontFamily:"monospace",maxWidth:150,wordBreak:"break-all"}}>{p.event_id}</td>
            <td style={{padding:9,borderBottom:"1px solid #eef2f7"}}><details><summary style={{cursor:"pointer",color:"#087eae",fontWeight:700}}>{t("View JSON")}</summary><pre style={{whiteSpace:"pre-wrap",wordBreak:"break-word",maxWidth:360,fontSize:10,background:"#f6f9fc",padding:8,borderRadius:6}}>{p.raw_payload||t("Raw payload not captured for this older sample.")}</pre></details></td>
          </tr>)}</tbody>
        </table>
      </div> : <p style={{fontSize:12,color:"#8792a6"}}>{t("No ping history is available yet. Samples and raw JSON will appear when new telemetry events arrive. Older samples do not have raw payloads.")}</p>}
      <h3 style={{fontSize:14,margin:"16px 0 8px"}}>{networkLabel("Interface UP / DOWN")}</h3>
      {(ingestData?.linkStates||[]).length ? <div style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(170px,1fr))",gap:7}}>
        {(ingestData?.linkStates||[]).map((l:any)=><div key={l.router_id+"-"+l.interface_name} style={{border:"1px solid #e5eaf2",borderRadius:8,padding:9}}>
          <div style={{display:"flex",justifyContent:"space-between",gap:6}}><b style={{fontSize:12}}>{l.interface_name}</b><b style={{fontSize:11,color:l.status==="up"?"#15966b":"#dc5656"}}>{t(l.status.toUpperCase())}</b></div>
          <div style={{fontSize:10,color:"#64748b"}}>{l.router_name} · {l.link_type}</div>
          <div style={{fontSize:10,color:"#94a3b8"}}>{t("Changed: ")}{l.last_changed_at}</div>
        </div>)}
      </div> : <p style={{fontSize:12,color:"#8792a6"}}>{t("No interface status is available yet.")}</p>}
      <h3 style={{fontSize:14,margin:"16px 0 8px"}}>{t("Recent Link Events")}</h3>
      {(ingestData?.linkEvents||[]).length ? <div style={{display:"grid",gap:5}}>
        {(ingestData?.linkEvents||[]).slice(0,12).map((e:any)=><div key={e.id} style={{display:"flex",justifyContent:"space-between",gap:8,borderBottom:"1px solid #eef2f7",padding:"6px 0",fontSize:11}}>
          <span><b>{e.router_name}</b> · {e.interface_name} · {e.link_type}</span><b style={{color:e.status==="up"?"#15966b":"#dc5656"}}>{t(e.status.toUpperCase())}</b>
          <span style={{color:"#94a3b8"}}>{e.source_timestamp}</span>
        </div>)}
      </div> : <p style={{fontSize:12,color:"#8792a6"}}>{t("No link events.")}</p>}
      <p style={{fontSize:10,color:"#94a3b8",marginBottom:0}}>{t("The WAN interface and gateway reachability are tracked separately from the default route; running states for other interfaces are also shown.")}</p>
    </section>

    <section hidden={!shown("ports")} style={{ ...card, marginTop: 16 }}>
      <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",gap:10,flexWrap:"wrap"}}>
        <div><h2 style={{fontSize:18,margin:"0 0 4px"}}>{t("Router Port Status & Live Traffic")}</h2><p style={{fontSize:12,color:"#78869d",margin:0}}>{t("Existing API-SSL connection · read-only polling · 60s refresh")}</p></div>
        <span style={{fontSize:11,color:interfaceLoading?"#b7791f":selected.ports||latestAggregateTraffic?"#15966b":"#8792a6",fontWeight:700}}>{interfaceLoading?t("POLLING…"):selected.ports?t("LIVE API"):latestAggregateTraffic?t("HTTPS TELEMETRY"):t("NOT CONNECTED")}</span>
      </div>
      <p style={{fontSize:12,color:"var(--jos-muted,#64748b)"}}>{t("Router")} · {selected.router?.name||"—"} {selected.router?.host?selected.router.host+":"+selected.router.port:""}</p>
      {interfaceError?<p role="status" style={{fontSize:12,color:"#b45309",marginTop:10}}>{interfaceError}. {t("Check API-SSL reachability and read-only interface permission.")}</p>:null}
      {!selected.ports?.length && latestAggregateTraffic ? <div style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(150px,1fr))",gap:8,marginTop:12}}>
        <div style={{background:"#f0fdfa",border:"1px solid #ccebe4",borderRadius:9,padding:11}}><div style={{fontSize:11,color:"#64748b"}}>{t("Aggregate RX")}</div><strong style={{fontSize:19,color:"#087f83"}}>{formatAggregateRate(latestAggregateTraffic.rx_bps)}</strong></div>
        <div style={{background:"#f5f3ff",border:"1px solid #e5ddff",borderRadius:9,padding:11}}><div style={{fontSize:11,color:"#64748b"}}>{t("Aggregate TX")}</div><strong style={{fontSize:19,color:"#6d28d9"}}>{formatAggregateRate(latestAggregateTraffic.tx_bps)}</strong></div>
        <div style={{background:"#f8fafc",border:"1px solid #e5eaf2",borderRadius:9,padding:11}}><div style={{fontSize:11,color:"#64748b"}}>{t("Telemetry Source")}</div><strong style={{fontSize:14}}>{latestAggregateTraffic.router_name}</strong><div style={{fontSize:10,color:"#94a3b8"}}>{latestAggregateTraffic.source_timestamp}</div></div>
      </div> : null}

      {selected.ports?.length>0&&<div className="nt-router-controls"><UnifiedSearchBar aria-label={t("Search ports")} placeholder={t("Search ports")} value={portSearch} onQuery={value => setPortSearch(value)} /><label>{t("Status")} <select value={portFilter} onChange={e=>setPortFilter(e.target.value)}>{["all","up","down","disabled"].map(k=><option key={k} value={k}>{t(k.toUpperCase())}</option>)}</select></label></div>}
      {selected.ports?.length?<div style={{overflowX:"auto",marginTop:12,border:"1px solid #e5eaf2",borderRadius:9}}>
        <table style={{width:"100%",borderCollapse:"collapse",fontSize:11,minWidth:720}}>
          <thead><tr style={{background:"#f6f9fc",textAlign:"left"}}>{["Port / Interface","Type","Status","RX","TX","RX pps","TX pps","Last Link Up"].map(h=><th key={h} style={{padding:9,borderBottom:"1px solid #e5eaf2",whiteSpace:"nowrap"}}>{networkLabel(h)}</th>)}</tr></thead>
          <tbody>{visiblePorts.map((p:any)=><tr key={p.name}>
            <td style={{padding:9,borderBottom:"1px solid #eef2f7",fontWeight:700}}>{p.name}<div style={{fontSize:9,color:"#94a3b8",fontWeight:400}}>{p.mac_address||""}</div></td>
            <td style={{padding:9,borderBottom:"1px solid #eef2f7"}}>{p.type}</td>
            <td style={{padding:9,borderBottom:"1px solid #eef2f7",fontWeight:700,color:p.status==="up"?"#15966b":p.status==="disabled"?"#8792a6":"#dc5656"}}>{t(p.status.toUpperCase())}</td>
            <td style={{padding:9,borderBottom:"1px solid #eef2f7",whiteSpace:"nowrap"}}>{p.rx_bps==null?"—":formatAggregateRate(Number(p.rx_bps))}</td>
            <td style={{padding:9,borderBottom:"1px solid #eef2f7",whiteSpace:"nowrap"}}>{p.tx_bps==null?"—":formatAggregateRate(Number(p.tx_bps))}</td>
            <td style={{padding:9,borderBottom:"1px solid #eef2f7"}}>{p.rx_pps==null?"—":Number(p.rx_pps).toFixed(0)}</td>
            <td style={{padding:9,borderBottom:"1px solid #eef2f7"}}>{p.tx_pps==null?"—":Number(p.tx_pps).toFixed(0)}</td>
            <td style={{padding:9,borderBottom:"1px solid #eef2f7",whiteSpace:"nowrap"}}>{p.last_link_up||"—"}</td>
          </tr>)}</tbody>
        </table>{visiblePorts.length===0&&<p role="status">{t("No matching ports")}</p>}
      </div>:interfaceRouter&&!interfaceLoading&&!interfaceError?<p style={{fontSize:12,color:"#8792a6",marginTop:10}}>{interfaceData?.paused?t("Interface monitoring is off for this router."):t("No interface data has been received from this router yet.")}</p>:!interfaceRouter?<p style={{fontSize:12,color:"#8792a6",marginTop:10}}>{t("To show port-by-port traffic and API-SSL interface details, the router must first be registered in ERP's MikroTik Servers inventory with API-SSL credentials. Until then, aggregate RX/TX from existing HTTPS telemetry is shown above. No router configuration is changed.")}</p>:null}      <p style={{fontSize:10,color:"#94a3b8",marginBottom:0}}>{t("This is read-only RouterOS API polling. No configuration, port enable/disable, routing, or firewall commands are run.")}</p>
    </section>

    <section hidden={!shown("ping")} style={{ ...card, marginTop: 16 }}>
      <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",gap:10,flexWrap:"wrap"}}>
        <div><h2 style={{fontSize:18,margin:"0 0 4px"}}>{t("Router-originated Live Ping")}</h2><p style={{fontSize:12,color:"#78869d",margin:0}}>{t("ICMP probes run from your connected MikroTik router · refreshes every 30 seconds")}</p></div>
        <span style={{fontSize:11,fontWeight:700,color:monitoring?.mode==="live"?"#15966b":"#8792a6"}}>{monitoring?.mode==="live"?t("● LIVE ROUTER PROBES"):monitoring?.mode==="paused"?t("Ping collection is off"):monitoring?.mode==="unavailable"?t("● PROBES UNAVAILABLE"):t("● NOT CONNECTED")}</span>
      </div>
      {monitorError ? <p role="alert" style={{color:"#c24141",fontSize:13}}>{monitorError}</p> : null}
      {monitoring?.mode==="unconfigured" ? <p style={{fontSize:13,color:"#64748b",marginBottom:0}}>{t("No HTTPS ping telemetry sample has been received from this router yet. Even if the router heartbeat is active, no demo result is shown until ping samples arrive.")}</p> : null}
      {monitoring?.mode==="live"||monitoring?.mode==="unavailable" ? <div style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(210px,1fr))",gap:10,marginTop:14}}>
        {(monitoring.targets||[]).map((p:any,i:number)=><div key={p.source_router_id+"-"+p.address+"-"+i} style={{border:"1px solid #e5eaf2",borderRadius:11,padding:12,background:"#fbfdff"}}>
          <div style={{display:"flex",justifyContent:"space-between",gap:8}}><strong style={{fontSize:13}}>{p.name}</strong><span style={{fontSize:11,fontWeight:700,color:p.online===true?"#15966b":p.online===false?"#dc5656":"#64748b"}}>{p.online===true?t("ONLINE"):p.online===false?t("OFFLINE"):t("UNKNOWN")}</span></div>
          <div style={{fontSize:11,color:"#78869d",marginTop:4}}>{p.address} {t("· via")} {p.source_router}</div>
          <div style={{display:"flex",gap:12,flexWrap:"wrap",fontSize:12,marginTop:10}}><span><b>{p.latency_ms==null?"—":p.latency_ms+" ms"}</b> {t("latency")}</span><span><b>{p.packet_loss==null?"—":p.packet_loss+"%"}</b> {t("loss")}</span></div>
        </div>)}
      </div> : null}
      {monitoring?.checked_at ? <p style={{fontSize:10,color:"#8792a6",margin:"12px 0 0"}}>{t("Last checked: ")}{new Date(monitoring.checked_at).toLocaleString()}</p> : null}
    </section>
    </> : null}

    {!isMikroTikView ? <>
    <div className="nt-grid">
      {[
        { l: t("Registered OLT"), v: data?.stats.total_olts ?? "—" },
        { l: t("PON Ports"), v: data?.stats.total_pon_ports ?? "—" },
        { l: t("Splitters"), v: data?.stats.total_splitters ?? "—" },
        { l: t("Mapped Customers"), v: data?.stats.total_customers ?? "—" }
      ].map((x) => <div className="nt-stat" key={x.l}><div style={{ fontSize: 12, color: "#78869d" }}>{x.l}</div><strong style={{ fontSize: 25 }}>{x.v}</strong></div>)}
    </div>

    <section style={card}>
      <h2 style={{ fontSize: 16, margin: "0 0 8px" }}>{t("Logical Network Flow")}</h2>
      <div className="nt-flow">
        {["Internet / Upstream", "Core MikroTik", "OLT", "PON", "Splitter", "ONU", "Customer"].map((x, i) => (
          <span key={x} style={{ display: "contents" }}>
            <div className="nt-node"><strong>{t(x)}</strong><div style={{ fontSize: 10, color: "#8792a6", marginTop: 5 }}>{t(["Provider link", "Router / PPPoE", "Optical line", "PON port", "Fiber distribution", "Optical terminal", "Subscriber"][i])}</div></div>
            {i < 6 && <span className="nt-arrow">→</span>}
          </span>
        ))}
      </div>
      <p style={{ fontSize: 11, color: "#8792a6", margin: "0 0 4px" }}>{t("Logical layout; actual device/link status is shown only when recorded by a connected monitoring source.")}</p>
    </section>

    <section id="olt-topology-details" style={{ marginTop: 16, scrollMarginTop: 18 }}>
      <h2 style={{ fontSize: 17 }}>{t("Registered OLT Topology")}</h2>
      {loading ? <p>{t("Network data loading...")}</p> : error ? <p style={{ color: "#c24141" }}>{error}</p>
        : !data?.topology.length ? <div style={card}><strong>{t("No OLTs are registered yet")}</strong><p style={{ color: "#78869d", fontSize: 13 }}>{t("After you add an OLT, its PON ports, splitters, and customer mappings will appear here. Live status is shown only when connected to a real device.")}</p></div>
        : data.topology.map((olt) => <article className="nt-olt" key={olt.id}>
          <div style={{ display: "flex", justifyContent: "space-between", gap: 10, flexWrap: "wrap" }}>
            <div><strong>{olt.name}</strong><div style={{ fontSize: 12, color: "#78869d", marginTop: 4 }}>{[olt.brand, olt.model, olt.ip_address].filter(Boolean).join(" · ") || t("Device details not configured")}</div></div>
            <span style={{ fontSize: 12, color: statusColor(olt.status), fontWeight: 700 }}><i className="nt-dot" style={{ background: statusColor(olt.status), marginRight: 6 }} />{olt.status || t("Unknown")}</span>
          </div>
          {olt.pons?.length ? olt.pons.map((pon) => <div className="nt-pon" key={pon.id}>
            <div style={{ display: "flex", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
              <strong>{pon.pon_name || t("PON ") + pon.pon_number}</strong><span style={{ fontSize: 12, color: "#78869d" }}>{pon.total_customers || 0} {t("mapped customers")}</span>
            </div>
            {pon.splitters?.length ? pon.splitters.map((splitter) => <div className="nt-splitter" key={splitter.id}>
              <div style={{ display: "flex", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
                <strong>{splitter.name}</strong><span style={{ fontSize: 12, color: "#78869d" }}>{splitter.split_ratio} · {splitter.connected_customers}/{splitter.output_count}{t(" outputs connected")}</span>
              </div>
              {splitter.outputs?.length ? <div>{splitter.outputs.map((output) => (
                <span className="nt-customer" key={output.id}>
                  <i className="nt-dot" style={{ background: statusColor(output.status || output.ont_status) }} />
                  {t("Port")+" "}{output.output_port_number}: {output.customer_name || t("Customer")}
                  {output.ont_serial ? " · " + output.ont_serial : ""}
                  {" · " + (output.status || output.ont_status || t("Unknown"))}
                </span>
              ))}</div> : <p style={{ fontSize: 12, color: "#8792a6", margin: "7px 0 0" }}>{t("No customer mapped to splitter outputs.")}</p>}
            </div>) : null}
            {pon.direct_customers?.length ? <div style={{ marginTop: 8 }}><div style={{ fontSize: 12, color: "#78869d" }}>{t("Direct PON mappings")}</div>{pon.direct_customers.map((c) => customerPill(c, "direct-" + c.id))}</div> : null}
            {!pon.splitters?.length && !pon.direct_customers?.length ? <p style={{ fontSize: 12, color: "#8792a6", margin: "8px 0 0" }}>{t("No splitter or customer mapping exists for this PON.")}</p> : null}
          </div>) : <p style={{ fontSize: 12, color: "#8792a6" }}>{t("No PON ports have been added yet.")}</p>}
        </article>)}
    </section>
    </> : null}
  </div>;
}
