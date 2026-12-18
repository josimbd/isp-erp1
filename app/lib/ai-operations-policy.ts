/** Narrow ERP operations. This catalog never delegates a shell, command line or account secret. */
const resourceId = (x: unknown): x is string =>
  typeof x === "string" && /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/.test(x);
const commit = (x: unknown): x is string => typeof x === "string" && /^[a-f0-9]{40}$/.test(x);
const branch = (x: unknown): x is string => typeof x === "string" && x.length <= 120 &&
  x.split("/").every(part => resourceId(part));
type Check = (x: unknown) => boolean;
type Descriptor = { module: string; automatic: boolean; args: Record<string, Check> };

export const aiOperations = {
  "host.health":       { module: "server", automatic: true, args: {} },
  "network.status":    { module: "network", automatic: true, args: { device: resourceId } },
  "service.status":    { module: "service", automatic: true, args: { service: resourceId } },
  "service.restart":   { module: "service", automatic: false, args: { service: resourceId } },
  "docker.status":     { module: "docker", automatic: true, args: { workload: resourceId } },
  "docker.restart":    { module: "docker", automatic: false, args: { workload: resourceId } },
  "vm.status":         { module: "vm", automatic: true, args: { workload: resourceId } },
  "vm.start":          { module: "vm", automatic: false, args: { workload: resourceId } },
  "vm.stop":           { module: "vm", automatic: false, args: { workload: resourceId } },
  "qa.status":         { module: "qa", automatic: true, args: { run: resourceId } },
  "qa.start":          { module: "qa", automatic: false, args: { branch, sha: commit } },
  "qa.cancel":         { module: "qa", automatic: false, args: { run: resourceId } },
  "build.prepare":     { module: "release", automatic: false, args: { branch, sha: commit } },
  "deployment.review": { module: "release", automatic: false, args: { release: resourceId, sha: commit } },
  "backup.create":     { module: "backup", automatic: false, args: { approvedPlan: resourceId } },
  "restore.preview":   { module: "backup", automatic: false, args: { archive: resourceId, target: resourceId } },
  "update.stage":      { module: "release", automatic: false, args: { release: resourceId, sha: commit } },
  "update.rollback":   { module: "release", automatic: false, args: { release: resourceId, rollback: resourceId } },
} as const satisfies Record<string, Descriptor>;

export type AIOperation = keyof typeof aiOperations;
export type AIGrantMode = "automatic" | "approval_required" | "blocked";
export const aiClientKinds = ["chatgpt", "dot", "codex", "compatible"] as const;
export type AIClientKind = typeof aiClientKinds[number];
export type AIGrant = {
  tenant: string; server: string; account: string;
  operation: AIOperation; mode: AIGrantMode;
};
export type AIPrincipal = { id: string; active: boolean; expiresAt: number; credentialRevision: string };
export type AIClient = AIPrincipal & { kind: AIClientKind; label: string; credentialHash: string; grants: AIGrant[] };
export const aiPresets = {
  "observe-host": ["host.health", "network.status", "service.status", "vm.status", "docker.status"],
  "review-qa": ["qa.status", "qa.start", "qa.cancel", "build.prepare", "deployment.review"],
  "recovery-operator": ["backup.create", "restore.preview", "update.stage", "update.rollback"],
} as const satisfies Record<string, readonly AIOperation[]>;

export const isAIOperation = (value: unknown): value is AIOperation =>
  typeof value === "string" && Object.hasOwn(aiOperations, value);
export const isAIOperationResource = resourceId;
export const isAIGrantMode = (x: unknown): x is AIGrantMode =>
  x === "automatic" || x === "approval_required" || x === "blocked";

export function validAIGrant(grant: AIGrant): boolean {
  return resourceId(grant.tenant) && resourceId(grant.server) && resourceId(grant.account) &&
    isAIOperation(grant.operation) && isAIGrantMode(grant.mode) &&
    (grant.mode !== "automatic" || aiOperations[grant.operation].automatic);
}

export type AIOperationIntent = Pick<AIGrant, "tenant" | "server" | "account" | "operation"> & {
  id: string; args: Record<string, string>;
};
const strictObject = (x: unknown): x is Record<string, unknown> =>
  x !== null && typeof x === "object" && !Array.isArray(x) && Object.getPrototypeOf(x) === Object.prototype;

export function normalizeAIOperationIntent(value: unknown): AIOperationIntent | null {
  if (!strictObject(value) || Object.keys(value).length !== 6 || !resourceId(value.id) ||
      !resourceId(value.tenant) || !resourceId(value.server) || !resourceId(value.account) ||
      !isAIOperation(value.operation) || !strictObject(value.args)) return null;
  const descriptor: Descriptor = aiOperations[value.operation];
  const args = value.args;
  const fields = Object.keys(descriptor.args).sort();
  if (Object.keys(args).length !== fields.length || fields.some(key =>
    !Object.hasOwn(args, key) || typeof args[key] !== "string" || !descriptor.args[key](args[key]))) return null;
  return { id: value.id, tenant: value.tenant, server: value.server, account: value.account,
    operation: value.operation, args: Object.fromEntries(fields.map(key => [key, args[key] as string])) };
}

/** Policy evaluation alone never executes anything. The existing module gates still apply. */
export function authorizeAIOperation(input: unknown, context: {
  gatewayEnabled: boolean;
  emergencyStopped: boolean;
  now: number;
  tenant: string;
  client: AIPrincipal;
  grants: readonly AIGrant[];
  /** Authoritative resource lookup, never copied from the claimed arguments. */
  target: { tenant: string; server: string; account: string; admitted: boolean } | null;
}): { decision: "blocked" | "approval_required" | "automatic"; intent?: AIOperationIntent } {
  const intent = normalizeAIOperationIntent(input);
  const { client, grants, target } = context;
  if (context.gatewayEnabled !== true || context.emergencyStopped !== false || !intent ||
      !Number.isSafeInteger(context.now) || !Number.isSafeInteger(client.expiresAt) ||
      client.expiresAt <= context.now || client.active !== true || !resourceId(client.id) ||
      !resourceId(client.credentialRevision) || intent.tenant !== context.tenant || !target ||
      target.admitted !== true || target.tenant !== intent.tenant ||
      target.server !== intent.server || target.account !== intent.account) return { decision: "blocked" };
  const matching = grants.filter(g => g.tenant === intent.tenant && g.server === intent.server &&
    g.account === intent.account && g.operation === intent.operation);
  if (matching.length !== 1 || !validAIGrant(matching[0]) || matching[0].mode === "blocked") {
    return { decision: "blocked" };
  }
  return { decision: matching[0].mode, intent };
}
