import { installationTenant } from "./installation-identity.server";
import type { PaymentPolicyEnv } from "./payment-tenant-policy.server";
import type { UiNavigation } from "./ui-types";
import { defaultMenu } from "./ui-catalog";
import {
  billingSidebarMenu,
  branchSuiteMenu,
  adoptMenuDestinations,
  canonicalRoute,
  menuAliases,
  menuNodes,
  networkMenu,
  type MenuAliases,
} from "./sidebar-menu";

// Existing UI revisions and drafts belong to one installation D1. Bind that
// legacy store before adopting any menu into the tenant's versioned settings.
export async function sidebarTenant(env: PaymentPolicyEnv) {
  const tenant = await installationTenant(env);
  if (env.PAYMENT_POLICY_MODE === "owner_standalone") {
    const installed = await env.DB.prepare(
      "SELECT tenant_id FROM tenant_installation_state LIMIT 2",
    )
      .all<{ tenant_id: string }>()
      .then((r) => r.results)
      .catch((error) => {
        if (String(error).includes("no such table: tenant_installation_state"))
          return [];
        throw error;
      });
    if (installed.some((row) => row.tenant_id !== tenant))
      throw new Response("Menu installation mismatch", { status: 403 });
  }
  const key = "ui.sidebar.installation";
  const read = () =>
    env.DB.prepare("SELECT value FROM settings WHERE key=?")
      .bind(key)
      .first<string>("value");
  let owner = await read();
  if (owner === null) {
    await env.DB.prepare(
      "INSERT OR IGNORE INTO settings(key,value) VALUES(?,?)",
    )
      .bind(key, tenant)
      .run();
    owner = await read();
  }
  if (owner !== tenant)
    throw new Response("Menu installation mismatch", { status: 403 });
  return tenant;
}

export type MenuState = { navigation: UiNavigation; aliases: MenuAliases };
type Slot = `revision.${number}` | `draft.${number}.${number}`;
export function storageKey(tenant: string, slot: Slot | "revision.") {
  return "ui.sidebar." + tenant + "." + slot;
}
export function menuState(
  navigation: UiNavigation,
  aliases: MenuAliases = {},
): MenuState {
  const defaults=defaultMenu();
  const items=billingSidebarMenu(networkMenu(branchSuiteMenu(adoptMenuDestinations(navigation.items,defaults,aliases),defaults),defaults));
  return {navigation:{...navigation,items},aliases:menuAliases(items,menuAliases(navigation.items,aliases))};
}
export async function readMenu(
  db: D1Database,
  tenant: string,
  slot: Slot,
  legacy: UiNavigation,
): Promise<MenuState> {
  const json = await db
    .prepare("SELECT value FROM settings WHERE key=?")
    .bind(storageKey(tenant, slot))
    .first<string>("value");
  return savedMenu(json,legacy);
}
export function savedMenu(json:string|null,legacy:UiNavigation):MenuState{
  if(!json)return menuState(legacy);
  const saved=JSON.parse(json) as MenuState;
  return menuState(saved.navigation,saved.aliases);
}

export function draftMenuWrite(
  db: D1Database,
  tenant: string,
  actor: number,
  version: number,
  state: MenuState,
  document: string,
) {
  return db
    .prepare(
      `INSERT INTO settings(key,value) SELECT ?,? WHERE changes()=1 AND EXISTS(
     SELECT 1 FROM erp_ui_drafts WHERE actor_id=? AND version=? AND config_json=?)
     ON CONFLICT(key) DO UPDATE SET value=excluded.value`,
    )
    .bind(
      storageKey(tenant, `draft.${actor}.${version}`),
      JSON.stringify(state),
      actor,
      version,
      document,
    );
}

export function revisionMenuWrite(
  db: D1Database,
  tenant: string,
  requestId: string,
  state: MenuState,
) {
  return db
    .prepare(
      "INSERT INTO settings(key,value) SELECT ?||id,? FROM erp_ui_revisions WHERE request_id=?",
    )
    .bind(
      "ui.sidebar." + tenant + ".revision.",
      JSON.stringify(state),
      requestId,
    );
}

// Old D1 triggers retain business and record-linked keys in immutable UI
// revisions. Keep those identities in the legacy document; only the unique
// tenant menu above is edited, exported and rendered.
export function revisionNavigation(
  navigation: UiNavigation,
  previous: UiNavigation,
) {
  const keys = new Set(menuNodes(navigation.items).map((n) => n.key));
  const byRoute = new Map(
    menuNodes(navigation.items).map((n) => [n.routeKey, n]),
  );
  const retained = menuNodes(previous.items).flatMap((n) => {
    const target = n.routeKey && byRoute.get(canonicalRoute(n.routeKey));
    if (!target || keys.has(n.key)) return [];
    keys.add(n.key);
    return [{ ...n, visible: target.visible, children: [] }];
  });
  return { ...navigation, items: [...navigation.items, ...retained] };
}
