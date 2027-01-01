import { useMemo, useState, type CSSProperties, type Ref } from "react";
import { useUiLanguage } from "../lib/use-ui-language";
import { packageMatches, packageSpeedOrder } from "../lib/client-workflow";
import { Chips } from "./ClientWorkflow";

type PackageOption = { id: number; name: string; speed_mbps?: number | null; price?: number | null };

export function PackagePicker({ packages, popular = [], value, required, onPick, selectRef, style }: {
  packages: PackageOption[];
  popular?: number[];
  value: string;
  required: boolean;
  onPick: (id: string) => void;
  selectRef?: Ref<HTMLSelectElement>;
  style?: CSSProperties;
}) {
  const { t } = useUiLanguage();
  const [query, setQuery] = useState("");
  const ordered = useMemo(() => packageSpeedOrder(packages), [packages]);
  const shown = ordered.filter(item => String(item.id) === value || packageMatches(item, query));
  const quick = popular.map(id => packages.find(item => item.id === id)).filter((item): item is PackageOption => !!item);
  const label = (item: PackageOption) => [item.name, item.speed_mbps ? item.speed_mbps + " Mbps" : "", item.price != null ? "৳" + item.price : ""].filter(Boolean).join(" · ");
  function search(next: string) {
    setQuery(next);
    const hits = ordered.filter(item => packageMatches(item, next));
    if (next.trim() && hits.length === 1 && String(hits[0].id) !== value) onPick(String(hits[0].id));
  }
  return <div className="client-package-picker">
    {ordered.length > 6 && <input type="search" className="client-package-search" aria-label={t("Search package")}
      placeholder={t("Search package by name, speed or price")} value={query} style={style}
      onChange={event => search(event.currentTarget.value)}
      onKeyDown={event => { if (event.key === "Enter") event.preventDefault(); }}/>}
    <select required={required} name="package_id" value={value} ref={selectRef} style={style}
      onChange={event => onPick(event.currentTarget.value)}>
      <option value="">{t("Select Package")}</option>
      {shown.map(item => <option key={item.id} value={item.id}>{label(item)}</option>)}
    </select>
    {query.trim() && shown.every(item => String(item.id) === value) && !ordered.some(item => packageMatches(item, query)) &&
      <small role="status">{t("No matching package")}</small>}
    {quick.length > 0 && <div className="client-package-quick">
      <small>{t("Most used")}</small>
      <Chips items={quick.map(item => ({ value: String(item.id), label: item.name }))} active={value} onPick={onPick}/>
    </div>}
  </div>;
}
