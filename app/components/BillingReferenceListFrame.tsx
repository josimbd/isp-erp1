import type { CSSProperties, ReactNode } from "react";
import { Link } from "react-router";
import { connectionButtonTokens, type ConnectionButtonDesign } from "../lib/erp-appearance";

// Omit overrides entirely when this list follows the shared appearance.
export function listConnectionStyle(view?:{connectionButton?:ConnectionButtonDesign|null}){
 return view?.connectionButton ? connectionButtonTokens(view.connectionButton) as CSSProperties : undefined;
}

/** All four independent data routes use this single Billing visual root. */
export type BillingReferenceWorkspace = "billing" | "clients" | "monitoring" | "left";
// The status is presentation metadata only. Existing route loaders own
// filtering, permissions and status semantics; Left keeps its history route.
export function billingReferenceWorkspaceAttrs(workspace:BillingReferenceWorkspace,enabled=true,billingStatus?:string|null){
 return enabled?{"data-billing-reference-workspace":workspace,"data-billing-reference-master":"billing" as const,"data-billing-reference-status":workspace==="left"?"left":billingStatus?.trim().toLowerCase()||"all"}:{};
}


/** The existing customer-create destination, consistently placed on customer lists.
 * Permissions are determined in each route's authenticated loader. */
export function BillingReferenceAddClient({allowed,label}:{allowed:boolean;label:string}){
 return allowed?<Link to="/customers/new" className="billing-reference-add-client" data-menu-key="shared-add-client" aria-label={label}>＋ {label}</Link>:null;
}

/**
 * Canonical Billing List presentation primitives.
 *
 * Every subscriber list uses the same DOM structure for page actions
 * and quick filters. Content, destinations, RBAC, and backend semantics
 * remain owned by each individual route.
 *
 * Do not add finance/network commands here.
 */
export function BillingReferenceActions({children,className=""}:{children:ReactNode;className?:string}){
 return <div className={["bl-head-actions","bl-reference-actions","billing-reference-actions",className].filter(Boolean).join(" ")}>{children}</div>;
}

export function BillingReferenceQuickFilters({label,children,className=""}:{label:string;children:ReactNode;className?:string}){
 return <nav className="bl-quickbar billing-reference-quickbar" aria-label={label}>
  <div className={["bl-quick-pills","billing-reference-pills",className].filter(Boolean).join(" ")}>{children}</div>
 </nav>;
}

export function BillingReferenceFilterControls({children,className=""}:{children:ReactNode;className?:string}){
 return <div className={["bl-filterbar","billing-reference-filterbar",className].filter(Boolean).join(" ")}>{children}</div>;
}
