// Where one shared sign-in page may send each account. Order decides the first
// page for staff whose role does not include the Dashboard.
export const STAFF_START_PAGES=["/customers","/billing/list","/support","/modules/accounting","/modules/inventory","/network","/modules/hr-payroll"] as const;
const allowed=new Set<string>(["/","/network/nms","/client","/pop/list","/my-profile","/internet-expired",...STAFF_START_PAGES]);
export const landingPath=(next:unknown)=>typeof next==="string"&&allowed.has(next)?next:"/";
