import {useUiLanguage} from "../lib/use-ui-language";
import type {SkeletonKind} from "../lib/ui-loading";

/** Decorative geometry only: no fabricated records or role-specific fields. */
export function LoadingSkeleton({kind = "list", overlay = false}: {kind?: SkeletonKind; overlay?: boolean}) {
  const {t} = useUiLanguage();
  return <div className={"erp-loading-skeleton" + (overlay ? " erp-loading-skeleton-overlay" : "")}
    data-loading-kind={kind} role="status" aria-busy="true">
    <span className="erp-loading-caption">{t("Loading…")}</span>
    <div className="erp-loading-skeleton-body" aria-hidden="true">
      <span className="erp-loading-ghost erp-loading-title"/>
      {kind === "dashboard" ? <div className="erp-loading-card-grid">{Array.from({length: 4}, (_, index) => <div className="erp-loading-card" key={index}><span className="erp-loading-ghost"/><span className="erp-loading-ghost"/></div>)}</div>
        : <div className="erp-loading-list">{Array.from({length: 5}, (_, index) => <div className="erp-loading-row" key={index}><span className="erp-loading-ghost"/><span className="erp-loading-ghost"/><span className="erp-loading-ghost"/></div>)}</div>}
    </div>
  </div>;
}
