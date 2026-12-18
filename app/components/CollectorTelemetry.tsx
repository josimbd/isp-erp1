import { useState, type FormEvent } from "react";
import { useUiLanguage } from "../lib/use-ui-language";

const families = [
  ["ping", "Ping"], ["bandwidth", "Bandwidth"], ["nms", "NMS"],
  ["switch", "Switch"], ["btrc", "BTRC"], ["pppoe", "PPPoE accounting"],
] as const;
type Sample = { received_at: string; source: string; event_id: string; payload: unknown };
type Snapshot = { family: string; rows: Sample[] };

const measuredFields = {
  ping: [["latency_ms", "Latency", "ms", 600_000], ["packet_loss", "Packet loss", "%", 100]],
  bandwidth: [["rx_bps", "Receive rate", "bps", 10 ** 12], ["tx_bps", "Transmit rate", "bps", 10 ** 12]],
} as const;
const measuredValue=(payload:unknown,key:string,max:number)=>{
  if(!payload||typeof payload!=="object"||Array.isArray(payload)||!Object.hasOwn(payload,key))return null;
  const value=(payload as Record<string, unknown>)[key];
  return typeof value==="number"&&Number.isFinite(value)&&value>=0&&value<=max?value:null;
};

export default function CollectorTelemetry() {
  const { t } = useUiLanguage();
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const displayed=snapshot?.family==="ping"?measuredFields.ping:snapshot?.family==="bandwidth"?measuredFields.bandwidth:null;
  const number=new Intl.NumberFormat(undefined,{maximumFractionDigits:2});
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);

  async function load(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const family = String(new FormData(event.currentTarget).get("family"));
    setBusy(true);
    setSnapshot(null);
    setMessage("");
    try {
      const result = await fetch("/api/collector/hosts?telemetry=" + encodeURIComponent(family), {
        cache:"no-store",credentials:"same-origin",redirect:"error",
      });
      if (!result.ok) throw Error("Telemetry unavailable");
      const data = await result.json() as Snapshot;
      if (data?.family !== family || !Array.isArray(data.rows)) throw Error("Invalid collector response");
      setSnapshot(data);
    } catch {
      setMessage("Collector telemetry is unavailable.");
    } finally {
      setBusy(false);
    }
  }

  const download = snapshot ? "/api/collector/hosts?telemetry=" + encodeURIComponent(snapshot.family) + "&download=1" : "";
  return <section className="cw-panel" data-section-key="collector-local-telemetry">
    <h3>{t("Collector telemetry")}</h3>
    <form className="cw-form" onSubmit={load}>
      <label className="cw-field">{t("Telemetry family")}
        <select name="family">{families.map(([key, label]) => <option key={key} value={key}>{t(label)}</option>)}</select>
      </label>
      <button className="cw-primary" type="submit" disabled={busy}>{t(busy ? "Loading" : "View latest")}</button>
    </form>
    {message && <p role="status">{t(message)}</p>}
    {snapshot && <>
      <div className="cw-actions">
        <a href={download + "&format=csv"}>{t("Download CSV")}</a>
        <a href={download + "&format=json"}>{t("Download JSON")}</a>
      </div>
      {snapshot.rows.length ? <div className="cw-table-scroll"><table>
        <thead><tr><th>{t("Received at")}</th><th>{t("Source")}</th>{displayed?
          displayed.map(([field,label,unit])=><th key={field}>{t(label)} ({unit})</th>):<th>{t("Sample")}</th>}</tr></thead>
        <tbody>{snapshot.rows.map(row => <tr key={JSON.stringify([row.source, row.event_id])}>
          <td>{row.received_at}</td><td>{row.source}</td>
          {displayed?displayed.map(([field,,unit,max])=>{
            const value=measuredValue(row.payload,field,max);
            return <td data-network-measurement={field} key={field}>{value===null?t("Not reported"):`${number.format(value)} ${unit}`}</td>;
          }):<td><pre>{JSON.stringify(row.payload)}</pre></td>}
        </tr>)}</tbody>
      </table></div> : <p>{t("No samples received.")}</p>}
    </>}
  </section>;
}
