import { createEventBus } from "../../src/core/eventBus";
import { latestInvoiceLabel } from "./onboarding-data.server";
import {
  deviceOverrides,
  effectiveRouterPolicy,
} from "./device-visibility.server";
import { featureEnabled } from "./enterprise-controls.server";
import { installationTenant } from "./installation-identity.server";
import {
  getStaffSession,
  type AuthEnv,
  type StaffSession,
} from "./auth.server";
import {
  canSync,
  presetOwner,
  readPresets,
} from "./onboarding-settings.server";
import { renderComment } from "./client-workflow";
import { linkedCustomerRouter } from "./customer-connection.server";
import { routerMaintenance } from "./router-maintenance.server";
import { writeComment } from "./managed-pppoe-comment.server";
import { validPolicy, orderedPaths } from "./mikrotik-workspace";
import {
  withCustomerDispatch,
  routerFor,
  routerTransportTenant,
  modesFor,
  withRest,
  type CascadeEnv,
  type Rest,
} from "./mikrotik-cascade.server";
type Environment = AuthEnv & CascadeEnv;
export async function syncComment(
  env: Environment,
  actor: StaffSession,
  request: Request,
  id: number,
  revision: number,
) {
  const db = env.DB;
  const audit = (state: string) =>
    db
      .prepare(
        "INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(?,'pppoe.comment.sync','customers','customer',?,?)",
      )
      .bind(actor.staffId, String(id), JSON.stringify({ state, revision }))
      .run();
  const source = async (template: string) => {
    const row = await db
      .prepare(
        `SELECT trim(c.username) username,c.client_code,c.name,coalesce(nullif(c.mobile_number,''),c.phone) mobile,coalesce(nullif(c.present_address,''),c.address) address,c.zone,p.name AS package,c.expire_date expiry_date FROM customers c LEFT JOIN packages p ON p.id=c.package_id WHERE c.id=? AND c.archived_at IS NULL AND lower(c.protocol_type)='pppoe' AND length(trim(c.username))>0 AND NOT EXISTS(SELECT 1 FROM customers x WHERE x.id<>c.id AND x.archived_at IS NULL AND lower(trim(x.username))=lower(trim(c.username)))`,
      )
      .bind(id)
      .first<{ username: string }>();
    return (
      row && {
        ...row,
        billing_status: template.includes("{billing_status}")
          ? await latestInvoiceLabel(db, id)
          : "",
      }
    );
  };
  try {
    if (!canSync(actor) || !(await presetOwner(db, actor))) return "skipped";
    const config = await readPresets(env);
    if (!config?.sync || config.revision !== revision) return "skipped";
    const response = await withCustomerDispatch(db, id, async (lease) => {
      const row = await source(config.template),
        link = await linkedCustomerRouter(db, id);
      if (!row || !link) throw Error("Mapping unavailable");
      const routerId = link.router_id,
        tenant = await routerTransportTenant(env, routerId);
      const router = await routerFor(db, routerId, tenant);
      const rules = () =>
        db
          .prepare(
            "SELECT config_json FROM mikrotik_sync_policy WHERE tenant_id=? AND router_id=?",
          )
          .bind(tenant, routerId)
          .first<{ config_json: string }>();
      const initial = await rules(),
        policy = JSON.parse(initial?.config_json || "null");
      if (
        !router ||
        !validPolicy(policy) ||
        !policy.push ||
        !policy.pull ||
        (await routerMaintenance(db, routerId)).paused
      )
        throw Error("Sync unavailable");
      const visibility = async (role: string) => {
        const disabled = await deviceOverrides(db, tenant, role);
        if (
          disabled.some((key) =>
            ["family.mikrotik", "action.sync"].includes(key),
          ) ||
          !(await featureEnabled(env, "mikrotik_workspace"))
        )
          throw Error("Synchronization disabled");
        return disabled;
      };
      const disabled = await visibility(actor.role);
      const routes = await modesFor(db, routerId, tenant);
      const guard = async () => {
        const fresh = await getStaffSession(env, request, false, {
          throwOnError: true,
        });
        if (
          !fresh ||
          fresh.staffId !== actor.staffId ||
          !canSync(fresh) ||
          JSON.stringify(await visibility(fresh.role)) !==
            JSON.stringify(disabled) ||
          !(await presetOwner(db, fresh)) ||
          (await readPresets(env))?.revision !== revision ||
          (await linkedCustomerRouter(db, id))?.router_id !== routerId ||
          JSON.stringify(await source(config.template)) !==
            JSON.stringify(row) ||
          (await rules())?.config_json !== initial?.config_json ||
          (await routerMaintenance(db, routerId)).paused
        )
          throw Error("Sync conditions changed");
        await lease();
        await audit("attempt");
      };
      const apply = (call: Rest) =>
        writeComment(
          call,
          env,
          { routerId, tenant, customerId: id, username: row.username },
          renderComment(config.template, row),
          guard,
        );
      for (const mode of orderedPaths(effectiveRouterPolicy(policy, disabled), [
        "api_ssl",
        "direct_rest",
        "tunnel_rest",
      ])) {
        if (mode === "api_ssl") {
          const { withNativeApi } = await import("./mikrotik-native.server");
          return Response.json(
            await withNativeApi(env, routerId, apply, {
              mode,
              tenantId: tenant,
              verifyIdentity: true,
            }),
          );
        }
        const route = routes.find((r) => r.mode_key === mode && r.enabled);
        if (route)
          return Response.json(
            await withRest(env, router, route, apply, tenant, {
              verifyIdentity: true,
            }),
          );
      }
      throw Error("No secure route");
    });
    const state = response.ok ? ((await response.json()) as string) : "busy";
    await audit(state);
    return state;
  } catch {
    await audit("unconfirmed").catch(() => {});
    return "unconfirmed";
  }
}
async function automaticComment(
  env: Environment,
  actor: StaffSession,
  request: Request,
  id: number,
) {
  if (!canSync(actor)) return;
  const p = await readPresets(env);
  if (p?.sync) await syncComment(env, actor, request, id, p.revision);
}
export async function syncNext(
  env: Environment,
  actor: StaffSession,
  request: Request,
  f: FormData,
) {
  const cursor = Number(f.get("cursor")),
    revision = Number(f.get("revision")),
    p = await readPresets(env);
  if (
    !Number.isSafeInteger(cursor) ||
    cursor < 0 ||
    !canSync(actor) ||
    !(await presetOwner(env.DB, actor)) ||
    !p?.sync ||
    p.revision !== revision
  )
    throw new Response("Sync unavailable", { status: 403 });
  const row = await env.DB.prepare(
    "SELECT id FROM customers WHERE id>? AND archived_at IS NULL AND lower(protocol_type)='pppoe' ORDER BY id LIMIT 1",
  )
    .bind(cursor)
    .first<{ id: number }>();
  return Response.json(
    row
      ? {
          cursor: row.id,
          state: await syncComment(env, actor, request, row.id, revision),
        }
      : { done: true },
    { headers: { "Cache-Control": "private, no-store" } },
  );
}

export async function afterClientSave(
  env: Environment,
  actor: StaffSession,
  request: Request,
  id: number,
) {
  if (!canSync(actor)) return;
  const tenant = await installationTenant(env);
  const bus = createEventBus(tenant);
  bus.on("CLIENT_UPDATED", "MIKROTIK_API", () =>
    automaticComment(env, actor, request, id),
  );
  await bus.publish(tenant, "CLIENT_UPDATED", {});
}
