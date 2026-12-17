/** Shared billing-status presentation and validation. Existing database values are not migrated. */
/** The staff exception list uses saved Billing Status, not PPPoE presence or account lifecycle. */
export const INACTIVE_PENDING_CLIENT_BILLING_SQL = "lower(trim(COALESCE(c.billing_status,''))) IN ('inactive','pending')";
export const BILLING_STATUSES = ["pending","left", "free", "personal", "inactive", "active"] as const;
export type BillingStatus = (typeof BILLING_STATUSES)[number];

export const BILLING_STATUS_DETAILS: Record<BillingStatus, {label:string; labelBn:string; descriptionBn:string; color:string}> = {
  pending: {label:"Pending",labelBn:"অপেক্ষমাণ",descriptionBn:"বিলিং প্রক্রিয়াধীন।",color:"amber"},
  left: {label:"Left",labelBn:"সংযোগ ছেড়েছেন",descriptionBn:"গ্রাহক সংযোগ ছেড়ে দিয়েছেন। পুনরায় সংযোগ না দেওয়া পর্যন্ত নতুন বিলিং বন্ধ।",color:"red"},
  free: {label:"Free",labelBn:"বিনামূল্যে",descriptionBn:"বিনামূল্যের সংযোগ; নিয়মিত মাসিক বিল প্রযোজ্য নয়।",color:"purple"},
  personal: {label:"Personal",labelBn:"ব্যক্তিগত",descriptionBn:"ব্যক্তিগত ব্যবহার; প্রযোজ্য প্যাকেজ ও বিদ্যমান বিলিং নিয়ম অনুসরণ করবে।",color:"blue"},
  inactive: {label:"Inactive",labelBn:"নিষ্ক্রিয়",descriptionBn:"সাময়িক নিষ্ক্রিয়; নতুন বিলিংয়ের সিদ্ধান্ত বিদ্যমান নিয়ম অনুযায়ী হবে।",color:"amber"},
  active: {label:"Active",labelBn:"সক্রিয়",descriptionBn:"নিয়মিত বিলিংয়ের আওতাভুক্ত সক্রিয় গ্রাহক।",color:"green"}
};

export function normalizeBillingStatus(value: unknown): BillingStatus | null {
  const normalized = String(value ?? "").trim().toLowerCase();
  return (BILLING_STATUSES as readonly string[]).includes(normalized) ? normalized as BillingStatus : null;
}
export function billingStatusLabel(value: unknown, bangla = false): string {
  const status = normalizeBillingStatus(value);
  if (!status) return String(value ?? "—");
  return bangla ? BILLING_STATUS_DETAILS[status].labelBn : BILLING_STATUS_DETAILS[status].label;
}
export function isNonBillableStatus(value: unknown): boolean {
  const status = normalizeBillingStatus(value);
  return status === "free" || status === "left";
}

/** Old staff bookmarks used account status for the same visible list filter.
 * Keep account blocks independent, and never reinterpret a Left link as All. */
export function directoryStatusFilters(params: URLSearchParams) {
  const read=(key:string)=>(params.get(key)||"").trim().toLowerCase().slice(0,100);
  const legacy=read("customer_status")||read("status");
  const view=read("client_view"), selected=normalizeBillingStatus(view);
  if(view&&view!=="all"&&!selected)throw new Response("Invalid client view",{status:400});
  const billing=legacy==="left"||selected==="left"?"left":
    read("billing_status")||selected||(view==="all"?"":normalizeBillingStatus(legacy)||"");
  const account=["blocked","deactivated","waiver"].includes(legacy)?legacy:"";
  return {billing,account};
}

/** Saved statuses can outlive their setup option. Keep them searchable without
 * turning a filter choice into a newly assignable status. */
export function directoryStatusOptions(options:readonly {value:string;label:string}[],bangla=false) {
  const labels=new Map<string,string>();
  for(const option of options) {
    const value=String(option.value??"").trim().toLowerCase();
    if(value&&value!=="left")labels.set(value,option.label||billingStatusLabel(value,bangla));
  }
  for(const value of BILLING_STATUSES) {
    if(value!=="left"&&!labels.has(value))labels.set(value,billingStatusLabel(value,bangla));
  }
  return Array.from(labels,([value,label])=>({value,label}));
}
