export const nodeServices = ["collector", "chr", "messaging-bridge"] as const;
export const instanceProfiles = ["radius", "syslog", "messaging"] as const;
export const hostOperations = [
  "start",
  "stop",
  "restart",
  "ping",
  "traceroute",
  "port-check",
  "deploy-now",
  "payment-proxy-install",
  "instance-create",
  "instance-start",
  "instance-stop",
  "instance-remove",
  "vault-sync",
  "vault-restore-drill",
  "rotate-logs",
  "clean-cache",
] as const;
export type HostOperation = (typeof hostOperations)[number];
export const hostCapabilities = [...hostOperations, "inspector-snmp-read"] as const;
export function validAction(op: string, target: string): boolean {
  if (["start", "stop", "restart"].includes(op)) return nodeServices.some((s) => s === target);
  if (["ping", "traceroute", "port-check"].includes(op)) return /^[1-9]\d{0,9}$/.test(target);
  if (op === "deploy-now") return target === "host";
  if (op === "payment-proxy-install") return target === "payment-proxy";
  if (op.startsWith("instance-"))
    return hostOperations.some((s) => s === op) && instanceProfiles.some((s) => s === target);
  return (
    ["vault-sync", "vault-restore-drill", "rotate-logs", "clean-cache"].includes(op) && target === "host"
  );
}
