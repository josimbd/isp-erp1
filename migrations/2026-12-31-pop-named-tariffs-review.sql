-- Review-only additive catalog. No backfill, customer/ledger mutation or
-- settlement change. Financial authority remains package_tariff_rates.
CREATE TABLE IF NOT EXISTS pop_named_tariff_revisions (
 tenant_id TEXT NOT NULL,
 tariff_id TEXT NOT NULL,
 revision INTEGER NOT NULL CHECK(typeof(revision)='integer' AND revision>0),
 name TEXT NOT NULL CHECK(length(trim(name)) BETWEEN 1 AND 120),
 tariff_type TEXT NOT NULL CHECK(tariff_type IN ('custom','date_to_date')),
 apply_minimum INTEGER NOT NULL CHECK(apply_minimum IN (0,1)),
 changed_by INTEGER NOT NULL,
 changed_by_name TEXT NOT NULL CHECK(length(changed_by_name)>0),
 changed_at_ms INTEGER NOT NULL CHECK(typeof(changed_at_ms)='integer' AND changed_at_ms>0),
 pops_json TEXT NOT NULL CHECK(json_valid(pops_json) AND json_type(pops_json)='array' AND json_array_length(pops_json) BETWEEN 1 AND 20),
 packages_json TEXT NOT NULL CHECK(json_valid(packages_json) AND json_type(packages_json)='array' AND json_array_length(packages_json) BETWEEN 1 AND 20),
 expected_rates_json TEXT NOT NULL CHECK(json_valid(expected_rates_json) AND json_type(expected_rates_json)='array'),
 PRIMARY KEY(tenant_id,tariff_id,revision),
 CHECK(json_array_length(pops_json)*json_array_length(packages_json)<=50)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS pop_named_tariff_revision_history ON pop_named_tariff_revisions(tenant_id,changed_at_ms DESC);
-- The immutable revision receipt and canonical rate changes are one D1
-- statement, not a read/then independent multi-write. Existing rates not
-- explicitly selected by this revision are retained.
CREATE TRIGGER IF NOT EXISTS pop_named_tariff_revision_guard
BEFORE INSERT ON pop_named_tariff_revisions
BEGIN
 SELECT CASE WHEN EXISTS(SELECT 1 FROM pop_named_tariff_revisions WHERE tenant_id<>NEW.tenant_id)
 OR EXISTS(SELECT 1 FROM reseller_wallet_installation WHERE singleton=1 AND tenant_id<>NEW.tenant_id)
 OR NOT EXISTS(SELECT 1 FROM staff s LEFT JOIN hrm_staff_account_controls c ON c.staff_id=s.id WHERE s.id=NEW.changed_by
  AND s.name=NEW.changed_by_name AND s.role IN ('admin','super_admin') AND s.is_active=1 AND COALESCE(c.login_enabled,1)=1
  AND NOT EXISTS(SELECT 1 FROM enterprise_staff_scopes WHERE staff_id=s.id)
  AND NOT EXISTS(SELECT 1 FROM staff_branch_scopes WHERE staff_id=s.id)
  AND NOT EXISTS(SELECT 1 FROM staff_direct_pop_scopes WHERE staff_id=s.id))
 THEN RAISE(ABORT,'named tariff administrator or installation unavailable') END;
 SELECT CASE WHEN NEW.revision<>COALESCE((SELECT MAX(revision)+1 FROM pop_named_tariff_revisions WHERE tenant_id=NEW.tenant_id AND tariff_id=NEW.tariff_id),1)
 OR NEW.changed_at_ms<=COALESCE((SELECT MAX(changed_at_ms) FROM pop_named_tariff_revisions WHERE tenant_id=NEW.tenant_id AND tariff_id=NEW.tariff_id),0)
 THEN RAISE(ABORT,'named tariff revision changed') END;
 SELECT CASE WHEN EXISTS(SELECT 1 FROM pop_named_tariff_revisions x WHERE x.tenant_id=NEW.tenant_id AND x.tariff_id<>NEW.tariff_id
 AND x.revision=(SELECT MAX(y.revision) FROM pop_named_tariff_revisions y WHERE y.tenant_id=x.tenant_id AND y.tariff_id=x.tariff_id)
 AND (lower(x.name)=lower(NEW.name) OR (
   EXISTS(SELECT 1 FROM json_each(x.pops_json) xp JOIN json_each(NEW.pops_json) np ON json_extract(xp.value,'$.id')=json_extract(np.value,'$.id'))
   AND EXISTS(SELECT 1 FROM json_each(x.packages_json) xk JOIN json_each(NEW.packages_json) nk ON json_extract(xk.value,'$.packageId')=json_extract(nk.value,'$.packageId'))
  ))) THEN RAISE(ABORT,'named tariff name or POP package already assigned') END;
 SELECT CASE WHEN EXISTS(SELECT 1 FROM json_each(NEW.pops_json) p
   WHERE typeof(json_extract(p.value,'$.id'))<>'integer'
    OR NOT EXISTS(SELECT 1 FROM pops v WHERE v.id=json_extract(p.value,'$.id') AND v.status='active' AND v.archived_at IS NULL AND v.name=json_extract(p.value,'$.name')))
 OR (SELECT COUNT(DISTINCT json_extract(value,'$.id')) FROM json_each(NEW.pops_json))<>json_array_length(NEW.pops_json)
 OR EXISTS(SELECT 1 FROM json_each(NEW.packages_json) p
   WHERE typeof(json_extract(p.value,'$.packageId'))<>'integer'
   OR typeof(json_extract(p.value,'$.serverId'))<>'integer'
   OR NOT EXISTS(SELECT 1 FROM packages v WHERE v.id=json_extract(p.value,'$.packageId') AND v.is_active=1 AND v.name=json_extract(p.value,'$.packageName'))
   OR NOT EXISTS(SELECT 1 FROM erp_mikrotik_routers r WHERE r.id=json_extract(p.value,'$.serverId') AND r.is_active=1 AND r.name=json_extract(p.value,'$.serverName')
       AND NOT EXISTS(SELECT 1 FROM mikrotik_managed_routers owner WHERE owner.router_id=r.id AND owner.tenant_id IS NOT NEW.tenant_id))
   OR json_extract(p.value,'$.protocol') NOT IN ('pppoe','hotspot','static-ip','dhcp','ipoe')
   OR json_extract(p.value,'$.protocol') IS NULL
   OR (json_extract(p.value,'$.protocol')='pppoe' AND NOT EXISTS(
       SELECT 1 FROM mikrotik_ppp_profiles f WHERE f.router_id=json_extract(p.value,'$.serverId') AND f.profile_name=json_extract(p.value,'$.profile')))
   OR (json_extract(p.value,'$.protocol')<>'pppoe' AND json_extract(p.value,'$.profile') IS NOT NULL)
   OR typeof(json_extract(p.value,'$.validityDays'))<>'integer'
   OR json_extract(p.value,'$.validityDays') NOT BETWEEN 1 AND 3650
   OR (NEW.tariff_type='date_to_date' AND json_extract(p.value,'$.validityDays') IS NOT CAST(strftime('%d',NEW.changed_at_ms/1000,'unixepoch','+6 hours','start of month','+1 month','-1 day') AS INTEGER))
   OR typeof(json_extract(p.value,'$.minimumDays'))<>'integer'
   OR json_extract(p.value,'$.minimumDays') NOT BETWEEN 0 AND json_extract(p.value,'$.validityDays')
   OR (NEW.apply_minimum=1 AND json_extract(p.value,'$.minimumDays')<1)
   OR typeof(json_extract(p.value,'$.monthlyMinor'))<>'integer'
   OR typeof(json_extract(p.value,'$.buyMinor'))<>'integer'
   OR typeof(json_extract(p.value,'$.sellMinor'))<>'integer'
   OR json_extract(p.value,'$.monthlyMinor') NOT BETWEEN 0 AND 10000000000
   OR json_extract(p.value,'$.buyMinor') NOT BETWEEN 0 AND 10000000000
   OR json_extract(p.value,'$.sellMinor') NOT BETWEEN max(1,json_extract(p.value,'$.buyMinor')) AND 10000000000)
 OR (SELECT COUNT(DISTINCT json_extract(value,'$.packageId')) FROM json_each(NEW.packages_json))<>json_array_length(NEW.packages_json)
 OR EXISTS(SELECT 1 FROM json_each(NEW.pops_json) a CROSS JOIN json_each(NEW.packages_json) b
  JOIN pops p ON p.id=json_extract(a.value,'$.id') JOIN erp_mikrotik_routers r ON r.id=json_extract(b.value,'$.serverId')
  WHERE (r.pop_id IS NOT NULL AND r.pop_id IS NOT p.id)
    OR (r.branch_id IS NOT NULL AND r.branch_id IS NOT p.branch_id))
 THEN RAISE(ABORT,'named tariff catalog or scope changed') END;
 -- Reject a concurrent matrix write, including inherited source rows, since
 -- the preview enumerated every selected POP, its branch and global fallback.
 SELECT CASE WHEN EXISTS(SELECT 1 FROM json_each(NEW.expected_rates_json) x
  LEFT JOIN package_tariff_rates r ON r.package_id=json_extract(x.value,'$.packageId') AND r.scope=json_extract(x.value,'$.scope')
  WHERE (CASE WHEN r.package_id IS NULL THEN NULL ELSE json_array(r.monthly_minor,r.buy_minor,r.sell_minor,r.use_global) END)
   IS NOT json_extract(x.value,'$.rate'))
 OR EXISTS(SELECT 1 FROM json_each(NEW.pops_json) a CROSS JOIN json_each(NEW.packages_json) b JOIN pops p ON p.id=json_extract(a.value,'$.id')
  WHERE NOT EXISTS(SELECT 1 FROM json_each(NEW.expected_rates_json) x WHERE json_extract(x.value,'$.packageId')=json_extract(b.value,'$.packageId')
    AND json_extract(x.value,'$.scope')='pop:'||p.id)
   OR NOT EXISTS(SELECT 1 FROM json_each(NEW.expected_rates_json) x WHERE json_extract(x.value,'$.packageId')=json_extract(b.value,'$.packageId')
    AND json_extract(x.value,'$.scope')='global')
   OR (p.branch_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM json_each(NEW.expected_rates_json) x WHERE json_extract(x.value,'$.packageId')=json_extract(b.value,'$.packageId')
    AND json_extract(x.value,'$.scope')='branch:'||p.branch_id)))
 THEN RAISE(ABORT,'named tariff rates changed; review again') END;
END;
CREATE TRIGGER IF NOT EXISTS pop_named_tariff_revision_apply
AFTER INSERT ON pop_named_tariff_revisions
BEGIN
 INSERT INTO package_tariff_rates(package_id,scope,monthly_minor,buy_minor,sell_minor,use_global)
 SELECT json_extract(b.value,'$.packageId'),'pop:'||json_extract(a.value,'$.id'),
  json_extract(b.value,'$.monthlyMinor'),json_extract(b.value,'$.buyMinor'),json_extract(b.value,'$.sellMinor'),0
 FROM json_each(NEW.pops_json) a CROSS JOIN json_each(NEW.packages_json) b WHERE 1
 ON CONFLICT(package_id,scope) DO UPDATE SET monthly_minor=excluded.monthly_minor,buy_minor=excluded.buy_minor,sell_minor=excluded.sell_minor,use_global=0;
 INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json)
 VALUES(NEW.changed_by,'pop.named_tariff.save','pop','named_tariff',NEW.tariff_id,
  json_object('tenant',NEW.tenant_id,'revision',NEW.revision,'name',NEW.name,'type',NEW.tariff_type,'pops',json(NEW.pops_json),'packages',json(NEW.packages_json),'applyMinimum',NEW.apply_minimum));
END;
CREATE TRIGGER IF NOT EXISTS pop_named_tariff_revision_no_update BEFORE UPDATE ON pop_named_tariff_revisions
BEGIN SELECT RAISE(ABORT,'immutable named tariff revision'); END;
CREATE TRIGGER IF NOT EXISTS pop_named_tariff_revision_no_delete BEFORE DELETE ON pop_named_tariff_revisions
BEGIN SELECT RAISE(ABORT,'immutable named tariff revision'); END;
