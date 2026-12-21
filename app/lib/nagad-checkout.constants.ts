// Provider-published endpoint defaults; never store credentials here.
export type NagadMode = "sandbox" | "live";
export const NAGAD_BASE = {
 sandbox: "http://sandbox.mynagad.com:10080/remote-payment-gateway-1.0/api/dfs",
 live: "https://api.mynagad.com/api/dfs",
} as const;
