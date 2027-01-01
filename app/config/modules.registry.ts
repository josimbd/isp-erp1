// Existing control-plane saas_module_catalog identifiers. This registry validates
// signed claims; it does not authorize a route or remove files from a source export.
export const moduleKeys=["dashboard","clients","billing","payments","mikrotik","pppoe_monitoring","olt_onu","switch_monitoring","btrc_logs","collector","hrm","accounting","branches","customer_portal","mobile","notifications","ai_support","backup_restore","branding","white_label_app","inventory","support","reseller","fiber","vas"] as const;
export type ModuleKey=typeof moduleKeys[number];
export function isModuleKey(value:unknown):value is ModuleKey{
 return typeof value==="string"&&(moduleKeys as readonly string[]).includes(value);
}
