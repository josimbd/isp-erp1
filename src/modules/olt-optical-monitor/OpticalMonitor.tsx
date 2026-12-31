import {useEffect,useMemo,useState} from "react";
import {Form,Link,useNavigation,useRevalidator} from "react-router";
import type {Sample,OpticalMonitorProps} from "../../../app/lib/olt-optical-monitor-contract";
import {isFresh} from "./freshness";
const time = (value: string | null | undefined) => {
  if (!value) return "—";
  const normalized = value.replace(" ", "T");
  const parsed = new Date(/(?:Z|[+-]\d{2}:\d{2})$/.test(normalized) ? normalized : normalized + "Z");
  return Number.isFinite(parsed.getTime()) ? parsed.toLocaleString("en-GB", { timeZone: "Asia/Dhaka", day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false }) : "—";
};
const power = (v: number | null) => v === null || v === undefined ? "—" : Number(v).toFixed(2) + " dBm";
const pane: React.CSSProperties = { padding: 16, background: "#fff", border: "1px solid #dae5ee", borderRadius: 12 };
const cell: React.CSSProperties = { padding: "10px 9px", borderBottom: "1px solid #e5edf3" };

const readingKey=(s:Sample)=>JSON.stringify([s.device_id,s.sample_type,s.item_key]);
type History=Map<string,Sample[]>;
function PowerTrend({history,field,t}:{history?:Sample[];field:"rx_power_dbm"|"tx_power_dbm";t:OpticalMonitorProps["t"]}){
  if(!history||history.length<2)return null;
  const values=history.map(s=>s[field]);
  if(!values.every((v):v is number=>v!==null&&Number.isFinite(v)))return null;
  const low=Math.min(...values),high=Math.max(...values);
  const points=values.map((v,i)=>[2+68*i/(values.length-1),high===low?9:16-14*(v-low)/(high-low)].join(",")).join(" ");
  return <svg role="img" aria-label={t(field==="rx_power_dbm"?"RX Power":"TX Power")+" "+values.join(", ")+" dBm"} width="72" height="18" viewBox="0 0 72 18" style={{display:"block"}}>
    <polyline points={points} stroke="currentColor" strokeWidth="1.5" fill="none"/>
  </svg>;
}
export default function OltSnmpMonitoring({data,t,Search:UnifiedSearchBar,Text:UiText,useRefresh:useStaffListRefresh,createStream:liveState,policy:ECOM_OLT_POLICY}:OpticalMonitorProps) {
  const {viewer, olts, samples, relations, q,weakReport } = data;
  const stream=useMemo(()=>liveState<Sample[],never>(),[viewer]);
  const [state,setState]=useState<{source:Sample[],history:History}>();
  useEffect(()=>{
    let prior:History=new Map();
    const detach=stream.on("OLT_TELEMETRY_UPDATED","UI_PORTAL",({samples:source})=>{
      const history:History=new Map();
      for(const item of source){
        if(!item.fresh)continue;
        const key=readingKey(item),points=prior.get(key)??[],last=points.at(-1);
        const gap=last?Date.parse(item.source_timestamp)-Date.parse(last.source_timestamp):Infinity;
        history.set(key,gap===0?points:gap>0&&gap<=120000?[...points.slice(-11),item]:[item]);
      }
      prior=history;
      setState({source,history});
    });
    return ()=>{detach()};
  },[stream]);
  useEffect(()=>{void stream.optics(samples)},[stream,samples]);
  // Suppress old samples immediately on any new loader response, even before effects run.
  const history=state?.source===samples?state.history:undefined;
  const revalidator=useRevalidator(),navigation=useNavigation();
  useStaffListRefresh({revalidator,navigation,root:".j-content",revision:olts,defaultInterval:60_000});
  const map = new Map(olts.map(o => [o.id, o]));
  const routerFor = (deviceId: number) => {
    const links = relations.filter(r => r.device_id === deviceId);
    const assigned = links.filter(r => r.origin === "assigned");
    const seen = links.filter(r => r.origin === "observed");
    const unique = new Set(links.map(r => r.router_id || "unknown:" + r.router_name));
    if (unique.size > 1) return { name: "Conflicting router evidence", origin: "Needs verification" };
    if (assigned.length) return { name: assigned[0].router_name, origin: seen.length ? "Assigned + observed" : "Existing assignment" };
    if (seen.length) return { name: seen[0].router_name, origin: "LLDP/MNDP observed" };
    return { name: "Unmapped", origin: "No verified router evidence" };
  };
  // Preserve the original search terms and any operator-assigned router name.
  const routerLabel = ({name, origin}: ReturnType<typeof routerFor>) =>
    origin === "Needs verification" || origin === "No verified router evidence" ? t(name) : name;
  const matches = (s: Sample) => !q ||
    [map.get(s.device_id)?.name, s.item_key, s.pon_key, s.status, routerFor(s.device_id).name].some(x => String(x || "").toLowerCase().includes(q));
  const pons = samples.filter(s => s.sample_type === "pon" && matches(s));
  const onus = samples.filter(s => s.sample_type === "onu" && matches(s));
  const live = onus.filter(s => s.fresh);
  const alerts=live.filter(s=>{
    const device=map.get(s.device_id);
    return device?.optical_alerts && (s.status==="los" || s.status==="offline" ||
      (s.status==="online" && s.rx_power_dbm!==null && device.rx_threshold!==null && s.rx_power_dbm<=device.rx_threshold));
  });
  const stats = {
    online: live.filter(s => s.status === "online").length,
    offline: live.filter(s => s.status === "offline").length,
    los: live.filter(s => s.status === "los").length,
    ponUp: pons.filter(s => s.fresh && s.status === "up").length
  };
  if(weakReport)return <main className="os-page os-box" style={{display:"grid",gap:12}}>
    <header style={{display:"flex",flexWrap:"wrap",gap:12,justifyContent:"space-between"}}><div><h1>{t("Weak ONU signal")}</h1><p>{t("Configured optical threshold")} · {weakReport.count??"—"}</p></div><Link to="/network/olt-snmp-monitoring">{t("All ONU records")}</Link></header>
    <Form method="get"><input type="hidden" name="filter" value="weak"/><UnifiedSearchBar name="q" defaultValue={q} placeholder={t("Search Router / OLT / PON / ONU / Status")} maxLength={80}/></Form>
    <div className="os-scroll"><table className="os-table"><thead><tr>{["OLT","PON","ONU ID","Serial / MAC","PPPoE username","RX Power","TX Power","Configured optical threshold","Source time"].map(label=><th key={label}>{t(label)}</th>)}</tr></thead>
      <tbody>{weakReport.rows.map(r=><tr key={JSON.stringify([r.device_id,r.pon,r.onu])}><td><Link to={"/network/olt-switch?device="+encodeURIComponent(r.device_id)}>{r.olt}</Link></td><td>{r.pon??"—"}</td><td>{r.onu}</td><td>{[r.serial,r.mac].filter(Boolean).join(" / ")||"—"}</td><td>{r.pppoe??"—"}</td><td>{power(r.rx)}</td><td>{power(r.tx)}</td><td>{power(r.threshold)}</td><td>{time(r.stamp)} · {r.source}</td></tr>)}</tbody>
    </table></div>{!weakReport.rows.length&&<p>{weakReport.configured===false?t("Configure an optical warning threshold"):weakReport.count==null?t("No fresh readings"):t("No matching records")}</p>}
    <nav>{weakReport.page>0&&<Link to={"?"+new URLSearchParams({filter:"weak",q,page:String(weakReport.page-1)})}>{t("Previous")}</Link>} {weakReport.hasMore&&<Link to={"?"+new URLSearchParams({filter:"weak",q,page:String(weakReport.page+1)})}>{t("Next")}</Link>}</nav>
  </main>;
  return <main style={{ maxWidth: 1370, margin: "0 auto", display: "grid", gap: 15, color: "#16384f" }}>
    <header style={{ display: "flex", justifyContent: "space-between", flexWrap: "wrap", gap: 12 }}>
      <div><div style={{ color: "#087c74", fontSize: 11, letterSpacing: 1.5, fontWeight: 800 }}><UiText value={"ONLINE CLIENT MONITORING / OLT"} /></div>
        <h1 style={{ margin: "6px 0", fontSize: 25 }}><UiText value={"SNMP Read-only PON / ONU Monitoring"} /></h1>
        <p style={{ fontSize: 13, color: "#61768a", margin: 0 }}><UiText value={"Router-wise mapping, verified optical power, LOS and PON status. No OLT or router configuration changes."} /></p></div>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 9, alignItems: "center" }}>
        <button type="button" onClick={() => revalidator.revalidate()} disabled={revalidator.state !== "idle"} style={{ padding: "9px 14px", background: "#164565", color: "white", border: 0, borderRadius: 9, cursor: "pointer" }}><UiText value={"↻ Refresh"} /></button>
        <Link to="/network/olt-dashboard"><UiText value={"OLT Dashboard"} /></Link>
        <Link to="/network/olt-router-discovery"><UiText value={"Router Mapping"} /></Link>
        <Link to="/modules/olts"><UiText value={"OLT Settings"} /></Link>
      </div>
    </header>
    {olts.some(o => /ecom/i.test([o.vendor, o.model, o.name].join(" "))) && <section style={{ ...pane, background: "#fff7ed", fontSize: 12 }}>
      <strong>{t("ECOM OLT monitoring policy")}</strong>: {ECOM_OLT_POLICY.primaryTransport} {t("primary,")} {ECOM_OLT_POLICY.fallbackTransport} {t("fallback,")} {ECOM_OLT_POLICY.onuSyncIntervalMs / 60000}{t("-minute intended sync. This page shows authenticated collector samples only; policy configuration does not establish a live Telnet connection. Stale readings are not live status. For live SNMP fallback, configure the existing")} <code>/api/olt/collector</code> {t("receiver and verify vendor-specific OIDs; without a configured collector and actual samples, no live connection is established.")}
    </section>}
    <section style={{ ...pane, background: "#f0f7fc", fontSize: 12 }}>
      <UiText value={"Only authenticated collector measurements from the last 5 minutes are marked current. Old readings are shown as stale, never treated as live online/offline. Router discovery proves only the recorded neighbor observation; it does not auto-assign a physical uplink."} leadingSpace trailingSpace /></section>
    <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(170px,1fr))", gap: 10 }}>
      {([["Registered OLT",olts.length],["ONU Online (fresh)",stats.online],["ONU Offline (fresh)",stats.offline],["LOS (fresh)",stats.los],["PON Up (fresh)",stats.ponUp]] as const).map(([label,value]) =>
        <div key={label} style={pane}><div style={{ fontSize: 12, color: "#627587" }}>{t(label)}</div><div style={{ fontSize: 29, fontWeight: 800, marginTop: 7 }}>{value}</div></div>)}
    </div>
    <section style={pane}>
      <h2 style={{ margin: "0 0 10px", fontSize: 18 }}><UiText value={"Router-wise OLT status"} /></h2>
      <div style={{ overflowX: "auto" }}><table style={{ width: "100%", minWidth: 680, borderCollapse: "collapse", fontSize: 12 }}>
        <thead><tr style={{ background: "#e8f1f7", textAlign: "left" }}>{["OLT","Router","Mapping evidence","ONU samples (fresh)","Last collected"].map(x => <th key={x} style={cell}>{t(x)}</th>)}</tr></thead>
        <tbody>{olts.map(o => {
          const router = routerFor(o.id);
          const liveCount = samples.filter(s => s.device_id === o.id && s.sample_type === "onu" && s.fresh).length;
          return <tr key={o.id}><td style={cell}><b>{o.name}</b><div style={{ color: "#667b8c" }}>{[o.vendor,o.model,o.branch_name,o.pop_name].filter(Boolean).join(" · ")}</div></td>
            <td style={cell}>{routerLabel(router)}</td><td style={cell}>{t(router.origin)}</td><td style={cell}>{liveCount || "—"}</td><td style={cell}>{time(o.last_success_at)}{!isFresh(o.last_success_at) && <div style={{ color: "#9a5b16" }}><UiText value={"Stale / not connected"} /></div>}</td></tr>;
        })}</tbody></table></div>
    </section>
    {olts.some(d=>d.optical_alerts===1)&&<section style={pane} aria-live="polite"><h2>{t("Active ONU health alerts (")}{alerts.length})</h2>
      {alerts.map(s=><p key={s.device_id+":"+s.item_key}>{map.get(s.device_id)?.name} · {s.pon_key} · {s.item_key} · {s.status?t(s.status):s.status} · {power(s.rx_power_dbm)}</p>)}
    </section>}
    <Form method="get" style={{ display: "flex", flexWrap: "wrap", gap: 9 }}>
      <UnifiedSearchBar name="q" defaultValue={q} placeholder={t("Search Router / OLT / PON / ONU / Status")} maxLength={80} />
    </Form>
    <section style={pane}>
      <h2 style={{ margin: "0 0 12px", fontSize: 18 }}><UiText value={"PON Status ("} />{pons.length}<UiText value={")"} /></h2>
      <div style={{ overflowX: "auto" }}><table style={{ width: "100%", minWidth: 720, borderCollapse: "collapse", fontSize: 12 }}>
        <thead><tr style={{ background: "#e8f1f7", textAlign: "left" }}>{["OLT / Router","PON","SNMP Status","RX Power","TX Power","Source time"].map(x => <th key={x} style={cell}>{t(x)}</th>)}</tr></thead>
        <tbody>{pons.map(s => <tr key={s.device_id + ":" + s.item_key}>
          <td style={cell}>{map.get(s.device_id)?.name}<div style={{ color: "#687b8b" }}>{routerLabel(routerFor(s.device_id))}</div></td>
          <td style={cell}><b>{s.item_key}</b></td>
          <td style={cell}><b style={{ color: !s.fresh ? "#9a6015" : s.status === "up" ? "#08764c" : "#b52a3d" }}>{t(s.fresh ? (s.status || "unknown") : "Stale")}</b>{!s.fresh && <div><UiText value={"Last:"} trailingSpace />{t(s.status || "unknown")}</div>}</td>
          <td style={cell}>{power(s.rx_power_dbm)}<PowerTrend t={t} history={history?.get(readingKey(s))} field="rx_power_dbm"/></td><td style={cell}>{power(s.tx_power_dbm)}<PowerTrend t={t} history={history?.get(readingKey(s))} field="tx_power_dbm"/></td><td style={cell}>{time(s.source_timestamp)}</td>
        </tr>)}
        {!pons.length && <tr><td colSpan={6} style={cell}><UiText value={"No verified PON readings. A vendor-specific PON status OID is required."} /></td></tr>}</tbody></table></div>
    </section>
    <section style={pane}>
      <h2 style={{ margin: "0 0 12px", fontSize: 18 }}><UiText value={"ONU Online / Offline, LOS & Optical Power ("} />{onus.length}<UiText value={")"} /></h2>
      <div style={{ overflowX: "auto" }}><table style={{ width: "100%", minWidth: 860, borderCollapse: "collapse", fontSize: 12 }}>
        <thead><tr style={{ background: "#e8f1f7", textAlign: "left" }}>{["OLT / Router","ONU key / serial","PON","ONU Status","RX Power","TX Power","Distance","Source time"].map(x => <th key={x} style={cell}>{t(x)}</th>)}</tr></thead>
        <tbody>{onus.map(s => <tr key={s.device_id + ":" + s.item_key}>
          <td style={cell}>{map.get(s.device_id)?.name}<div style={{ color: "#687b8b" }}>{routerLabel(routerFor(s.device_id))}</div></td>
          <td style={cell}><b>{s.item_key}</b></td><td style={cell}>{s.pon_key || "—"}</td>
          <td style={cell}><b style={{ color: !s.fresh ? "#a46a18" : s.status === "online" ? "#08764c" : ["los","offline"].includes(s.status || "") ? "#b72c3d" : "#52677a" }}>{t(s.fresh ? (s.status || "unknown") : "Stale")}</b>{!s.fresh && <div><UiText value={"Last:"} trailingSpace />{t(s.status || "unknown")}</div>}</td>
          <td style={cell}>{power(s.rx_power_dbm)}<PowerTrend t={t} history={history?.get(readingKey(s))} field="rx_power_dbm"/></td><td style={cell}>{power(s.tx_power_dbm)}<PowerTrend t={t} history={history?.get(readingKey(s))} field="tx_power_dbm"/></td><td style={cell}>{s.distance_m===null?"—":s.distance_m+" m"}</td><td style={cell}>{time(s.source_timestamp)}</td>
        </tr>)}
        {!onus.length && <tr><td colSpan={8} style={cell}><UiText value={"No verified ONU measurements yet. Register a trusted collector and map vendor/MIB OIDs; missing readings are not interpreted as offline."} /></td></tr>}</tbody></table></div>
      {samples.length >= 5000 && <p style={{ color: "#a06517", fontSize: 12 }}><UiText value={"Showing a bounded set of recent item samples. Narrow your device inventory or use a dedicated paginated history view for larger installations."} /></p>}
    </section>
  </main>;
}
