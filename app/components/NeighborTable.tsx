import {useUiLanguage} from "../lib/use-ui-language";
import type {NeighborPage} from "../lib/mikrotik-neighbors";

export function NeighborTable({data}:{data:NeighborPage}){
  const {t}=useUiLanguage();
  return <section aria-label={t("Connected neighbors")}><h3>{t("Connected neighbors")}</h3>
    {data.agent&&<p>{t("Agent observations from the native neighbor table. Each link shows its last report.")}</p>}
    {data.state?.observed_at && <small>{t("Last observation ·")} {data.state.observed_at} UTC</small>}
    {!data.state ? <p>{t("Awaiting first discovery.")}</p> : !data.state.available ? <p role="status">{t("Neighbor table unavailable on the last poll.")}</p> :
      !data.rows.length && <p>{t("No neighbors reported on this page.")}</p>}
    {!!data.rows.length && <div className="mk-w-table"><table><thead><tr><th>{t("Identity / platform")}</th><th>{t("Local → remote port")}</th><th>IP / MAC</th><th>{t("Protocol")}</th></tr></thead>
    <tbody>{data.rows.map(n=><tr key={n.key}><td>{n.name}<small>{[n.platform,n.board,n.version].filter(Boolean).join(" · ")}</small></td>
    <td>{n.port}{n.seen&&<small>{n.seen} UTC</small>}{n.remotePort && " → "+n.remotePort}</td><td>{[n.address,n.address6,n.mac].filter(Boolean).join(" · ") || "—"}</td><td>{n.protocols.join(", ") || t("Unreported")}</td></tr>)}</tbody></table></div>}
  </section>;
}
