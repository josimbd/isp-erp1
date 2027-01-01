import { hasPermission, type StaffSession, type AuthEnv } from "./auth.server";
import { installationTenant } from "./installation-identity.server";
import { headquarters } from "./package-network.server";
import { customerPackages } from "./customer-onboarding-options.server";
import { billingChoicesSql, choicesSql, configurationChoices } from "./configuration-options";
import { encryptPppoeSecret, decryptPppoeSecret } from "./pppoe-secret.server";
import { defaults, presetNames, extendedPresets, presetChoiceCategories, validPresetDate, validPresetMonth, tags, type Presets, type PresetChoice } from "./client-workflow";
type EnvWithKey = AuthEnv & { PPPOE_ENCRYPTION_KEY?: string };
export async function presetOwner(db: D1Database, actor: StaffSession) {
  return (
    hasPermission(actor, "customers.form.manage") &&
    (await headquarters(db, actor)) &&
    !(await db
      .prepare("SELECT 1 FROM staff_branch_scopes WHERE staff_id=? UNION ALL SELECT 1 FROM staff_direct_pop_scopes WHERE staff_id=? LIMIT 1")
      .bind(actor.staffId,actor.staffId)
      .first())
  );
}
export function canSync(actor: StaffSession) {
  return [
    "network.mikrotik.manage",
    "customers.view",
    "customers.update",
    "billing.view",
  ].every((key) => hasPermission(actor, key));
}
export async function readPresets(env: EnvWithKey) {
  const db = env.DB;
  if (
    !(await db
      .prepare(
        "SELECT 1 FROM sqlite_master WHERE type='table' AND name='client_form_presets'",
      )
      .first())
  )
    return null;
  const tenant = await installationTenant(env);
  const row = await db
    .prepare(
      "SELECT config_json,revision,secret_ciphertext IS NOT NULL AS saved FROM client_form_presets WHERE tenant_id=?",
    )
    .bind(tenant)
    .first<{ config_json: string; revision: number; saved: number }>();
  return row
    ? ({
        ...defaults,
        ...JSON.parse(row.config_json),
        revision: row.revision,
        fixedSaved: !!row.saved,
      } as Presets)
    : defaults;
}
export async function entryPresets(env: EnvWithKey) {
  const p = await readPresets(env);
  if (!p?.revision) return null;
  const { sync, template, fixedSaved, ...publicValues } = p;
  let next = "";
  if (p.enabled.code) {
    const n = await env.DB.prepare(
      `SELECT substr(client_code,length(?1)+1) AS digits FROM customers WHERE lower(substr(client_code,1,length(?1)))=lower(?1) AND substr(client_code,length(?1)+1)<>'' AND substr(client_code,length(?1)+1) NOT GLOB '*[^0-9]*' ORDER BY CAST(digits AS INTEGER) DESC, length(digits) DESC LIMIT 1`,
    )
      .bind(p.prefix)
      .first<{ digits: string }>();
    const digits = n?.digits ?? "";
    const seq = Math.max(p.sequence, Number(digits) + 1);
    if (Number.isSafeInteger(seq)) next = p.prefix + String(seq).padStart(digits.length, "0");
  }
  return { ...publicValues, next };
}
export async function fixedPassword(env: EnvWithKey, form: FormData) {
  const p = await readPresets(env);
  if (
    !p ||
    !p.enabled.password ||
    p.rule !== "fixed" ||
    p.revision !== Number(form.get("preset_revision"))
  )
    throw Error("Review the current password preset.");
  const row = await env.DB.prepare(
    "SELECT secret_ciphertext FROM client_form_presets WHERE tenant_id=? AND revision=?",
  )
    .bind(await installationTenant(env), p.revision)
    .first<{ secret_ciphertext: string }>();
  if (!row?.secret_ciphertext) throw Error("No saved default.");
  return decryptPppoeSecret(row.secret_ciphertext, env.PPPOE_ENCRYPTION_KEY);
}
export async function presetOptions(env: EnvWithKey, actor: StaffSession) {
  const db = env.DB;
  if (!(await presetOwner(db, actor))) return null;
  const p = await readPresets(env);
  if (!p) return null;
  const [packages, zones, statuses, options] = await Promise.all([
    customerPackages(db, actor),
    db
      .prepare(
        "SELECT id,name FROM config_options WHERE category='zone' AND status='active' ORDER BY name",
      )
      .all<{ id: number; name: string }>(),
    db.prepare(billingChoicesSql).all<{ value: string; label: string }>(),
    db.prepare(choicesSql).all<{category:string;name:string;code:string|null;status:string}>(),
  ]);
  const allow = canSync(actor);
  return {
    p: allow ? p : { ...p, template: "", sync: false },
    allow,
    packages: packages.results.map(({ id, name }) => ({ id, name })),
    zones: zones.results,
    statuses: statuses.results,
    choices:Object.fromEntries(Object.entries(presetChoiceCategories).map(([key,category])=>[key,configurationChoices(options.results,category)])) as Record<PresetChoice,{value:string;label:string}[]>,
  };
}
export async function savePresets(
  env: EnvWithKey,
  actor: StaffSession,
  f: FormData,
) {
  const data = await presetOptions(env, actor);
  if (!data) throw new Response("Access denied", { status: 403 });
  const original = await readPresets(env),
    get = (key: string) => String(f.get(key) ?? "").trim();
  if (!original || Number(get("revision")) !== original.revision)
    return { error: "Settings changed. Reload before saving." };
  const extended=f.get("extended_presets")==="1";
  const enabled = Object.fromEntries(
    presetNames.map(k=>[k,!extended&&extendedPresets.some(field=>field===k)?original.enabled[k]===true:f.has("on_"+k)]),
  );
  const p: Presets = {
    ...original,
    enabled,
    clean: f.has("clean"),
    sequence: Number(get("sequence")),
    prefix: get("prefix"),
    pattern: get("pattern"),
    loginPrefix: get("loginPrefix"),
    rule: get("rule"),
    email: get("email"),
    status: get("status"),
    package: get("package"),
    zone: get("zone"),
    ...(extended?Object.fromEntries(extendedPresets.map(key=>[key,get(key)])):{}),
    ...(data.allow ? { sync: f.has("sync"), template: get("template") } : {}),
  };
  if (
    !Number.isSafeInteger(p.sequence) ||
    p.sequence < 0 ||
    p.sequence > Number.MAX_SAFE_INTEGER - 1 ||
    ![p.prefix, p.loginPrefix].every((s) => /^[\w.-]{0,32}$/.test(s)) ||
    !["prefix", "mobile", "name"].includes(p.pattern) ||
    !["fixed", "mobile", "random"].includes(p.rule)
  )
    return { error: "Check the sequence, prefixes and PPPoE rules." };
  if (
    (enabled.email &&
      (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(p.email) || p.email.length > 254)) ||
    (enabled.zone && !data.zones.some((z) => String(z.id) === p.zone)) ||
    (enabled.package &&
      !data.packages.some((z) => String(z.id) === p.package)) ||
    (enabled.status && !data.statuses.some((z) => z.value === p.status))
  )
    return { error: "Select valid active defaults for each enabled field." };
  if(extended&&(
    Object.entries(presetChoiceCategories).some(([key])=>enabled[key]&&!data.choices[key as PresetChoice].some(choice=>choice.value===p[key as PresetChoice]))||
    (enabled.activationDate&&p.activationDate!=="today"&&!validPresetDate(p.activationDate))||
    (enabled.billingMonth&&p.billingMonth!=="current"&&!validPresetMonth(p.billingMonth))
  ))return {error:"Select valid active location, client and date presets."};
  if (
    (p.sync && !p.template) ||
    p.template.length > 256 ||
    /[{}\x00-\x1f]/.test(
      p.template.replace(/\{([a-z_]+)\}/g, (raw, key) =>
        tags.includes(key) ? "" : raw,
      ),
    )
  )
    return { error: "Check the comment template and available tags." };
  const password = get("fixed");
  if (
    password.length > 256 ||
    (enabled.password && p.rule === "fixed" && !password && !p.fixedSaved)
  )
    return { error: "Enter the default password." };
  let cipher: string | null = null;
  if (password && p.rule === "fixed") {
    try {
      cipher = await encryptPppoeSecret(password, env.PPPOE_ENCRYPTION_KEY);
    } catch {
      return { error: "PPPoE encryption is unavailable." };
    }
  }
  const db = env.DB,
    tenant = await installationTenant(env);
  const [write] = await db.batch([
    db
      .prepare(
        `INSERT INTO client_form_presets(tenant_id,revision,config_json,secret_ciphertext,updated_by)
        SELECT ?,1,?,?,s.id FROM staff s WHERE s.id=? AND s.is_active=1 AND s.role IN ('admin','super_admin')
        AND NOT EXISTS(SELECT 1 FROM enterprise_staff_scopes WHERE staff_id=s.id)
        AND NOT EXISTS(SELECT 1 FROM staff_branch_scopes WHERE staff_id=s.id)
        AND NOT EXISTS(SELECT 1 FROM staff_direct_pop_scopes WHERE staff_id=s.id)
        AND (?=0 OR EXISTS(SELECT 1 FROM client_form_presets WHERE tenant_id=? AND revision=?))
        ON CONFLICT(tenant_id) DO UPDATE SET revision=revision+1,config_json=excluded.config_json,secret_ciphertext=coalesce(excluded.secret_ciphertext,secret_ciphertext),updated_by=excluded.updated_by WHERE revision=?`,
      )
      .bind(tenant, JSON.stringify(p), cipher, actor.staffId, p.revision,tenant,p.revision,p.revision),
    db
      .prepare(
        "INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,after_json) SELECT ?,'client.presets.updated','customers','presets',? WHERE changes()=1",
      )
      .bind(
        actor.staffId,
        JSON.stringify({ revision: p.revision + 1, enabled, sync: p.sync }),
      ),
  ]);
  return {
    error: write.meta.changes ? "" : "Settings changed. Reload before saving.",
  };
}
