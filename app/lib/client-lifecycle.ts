/** Keep the existing account and billing fields independent. Personal is not Pending. */
export const clientLifecycleOptions = [
  { value: "pending", label: "Pending" },
  { value: "active", label: "Active" },
  { value: "blocked", label: "Blocked" },
  { value: "inactive", label: "Inactive" },
  { value: "left", label: "Left" },
  { value: "free", label: "Free" },
] as const;
export type ClientLifecycle = typeof clientLifecycleOptions[number]["value"];
export type ClientAccountStatus = "active" | "inactive" | "blocked" | "left";
export type LifecyclePair = { status: string; billing_status: string };
const normalized = (v: unknown) => String(v ?? "").trim().toLowerCase();
export function clientLifecycle(value: unknown): ClientLifecycle | null {
  return clientLifecycleOptions.find(x => x.value === value)?.value ?? null;
}
export function lifecyclePair(row: {status?:unknown;billing_status?:unknown}): LifecyclePair {
  return {status:String(row.status??""),billing_status:String(row.billing_status??"")};
}
export function displayedLifecycle(row: LifecyclePair): ClientLifecycle | null {
  const status = normalized(row.status), billing = normalized(row.billing_status);
  if (status === "left" || billing === "left") return "left";
  if (status === "blocked") return "blocked";
  if (!["active","inactive"].includes(status)) return null;
  if (billing === "pending") return "pending";
  if (status === "inactive" || billing === "inactive") return "inactive";
  if (billing === "free") return "free";
  return billing === "active" ? "active" : null;
}
/** Only an explicit lifecycle choice changes the stored pair. Blocked keeps the billing category. */
export function lifecycleTransition(choice: ClientLifecycle, previous?: LifecyclePair): {status:ClientAccountStatus;billing_status:string} {
  if (choice === "blocked") return {status:"blocked",billing_status:previous?.billing_status || "pending"};
  if (choice === "pending") return {status:"inactive",billing_status:"pending"};
  if (choice === "free") return {status:"active",billing_status:"free"};
  return {status:choice,billing_status:choice};
}
export function lifecycleSnapshot(row: LifecyclePair): string {
  return JSON.stringify([row.status,row.billing_status]);
}
