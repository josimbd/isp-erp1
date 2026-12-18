export const nodeServices = ["collector", "chr", "messaging-bridge"] as const;
export const nodeServiceStates = ["active", "inactive", "failed", "activating", "deactivating", "reloading", "maintenance", "unknown"] as const;
export type NodeServiceState = (typeof nodeServiceStates)[number];

export const instanceProfiles = ["radius", "syslog", "messaging"] as const;
export const hostOperations = [
  "start",
  "stop",
  "restart",
  "ping",
  "traceroute",
  "port-check",
  "deploy-now",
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
  if (op.startsWith("instance-"))
    return hostOperations.some((s) => s === op) && instanceProfiles.some((s) => s === target);
  return (
    ["vault-sync", "vault-restore-drill", "rotate-logs", "clean-cache"].includes(op) && target === "host"
  );
}

/** Views reuse the existing owner-protected Collector route; not new host operations. */
export function isCollectorWorkloadView(value:unknown):value is "vms"|"docker" {
  return value==="vms"||value==="docker";
}

export const chrArchitectures = ["x86_64", "i386", "aarch64"] as const;
/** Only the pre-existing fixed CHR local process evidence is understood. */
export function reportedChrProcess(value:unknown) {
  if(!value||typeof value!=="object"||Array.isArray(value)||!("chr" in value))return null;
  const chr=value.chr;
  if(!chr||typeof chr!=="object"||Array.isArray(chr)||!("runtime" in chr)||chr.runtime!=="qemu"||!("architecture" in chr))return null;
  const architecture=chrArchitectures.find(candidate=>candidate===chr.architecture);
  return architecture?{runtime:"qemu" as const,architecture}:null;
}
