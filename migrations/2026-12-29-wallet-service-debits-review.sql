-- Opt-in extension of the existing wallet ledger; no backfill or default fee.
CREATE TABLE IF NOT EXISTS wallet_service_debit_policy (
 wallet_id INTEGER PRIMARY KEY REFERENCES reseller_wallets(id),
 tenant_id TEXT NOT NULL REFERENCES reseller_wallet_installation(tenant_id),
 enabled INTEGER NOT NULL DEFAULT 0 CHECK(enabled IN (0,1)),
 revision INTEGER NOT NULL DEFAULT 1 CHECK(revision>0),
 updated_by INTEGER NOT NULL REFERENCES staff(id),
 buy_mode TEXT NOT NULL DEFAULT 'package' CHECK(buy_mode IN ('package','fixed','percent')),
 buy_value INTEGER NOT NULL DEFAULT 0 CHECK(typeof(buy_value)='integer' AND buy_value>=0 AND
  ((buy_mode='package' AND buy_value=0) OR (buy_mode='fixed' AND buy_value<=10000000000) OR (buy_mode='percent' AND buy_value<=10000)))
);
CREATE TRIGGER IF NOT EXISTS wallet_service_debit_policy_insert
BEFORE INSERT ON wallet_service_debit_policy
BEGIN
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM reseller_wallets w WHERE w.id=NEW.wallet_id AND w.tenant_id=NEW.tenant_id AND
  (w.scope GLOB 'pop:*' OR w.scope GLOB 'reseller:*') AND (NEW.enabled=0 OR w.enabled=1))
  THEN RAISE(ABORT,'wallet service policy unavailable') END;
 SELECT CASE WHEN NEW.enabled=1 AND NOT EXISTS(SELECT 1 FROM staff a WHERE a.id=NEW.updated_by AND a.is_active=1 AND a.role IN('admin','super_admin')
   AND NOT EXISTS(SELECT 1 FROM enterprise_staff_scopes sc WHERE sc.staff_id=a.id)
   AND NOT EXISTS(SELECT 1 FROM staff_branch_scopes sc WHERE sc.staff_id=a.id)
   AND NOT EXISTS(SELECT 1 FROM staff_direct_pop_scopes sc WHERE sc.staff_id=a.id))
  THEN RAISE(ABORT,'head office wallet administrator required') END;
 SELECT CASE WHEN NEW.enabled=1 AND EXISTS(SELECT 1 FROM tariff_merchant_owners)
  THEN RAISE(ABORT,'wallet service and provider tariff modes need reconciliation') END;
END;
CREATE TRIGGER IF NOT EXISTS wallet_service_debit_policy_update
BEFORE UPDATE ON wallet_service_debit_policy
BEGIN
 SELECT CASE WHEN NEW.tenant_id<>OLD.tenant_id OR NEW.wallet_id<>OLD.wallet_id OR NEW.revision<>OLD.revision+1 OR
  NOT EXISTS(SELECT 1 FROM reseller_wallets w WHERE w.id=NEW.wallet_id AND w.tenant_id=NEW.tenant_id AND (NEW.enabled=0 OR w.enabled=1))
  THEN RAISE(ABORT,'wallet service policy unavailable') END;
 SELECT CASE WHEN NEW.enabled=1 AND NOT EXISTS(SELECT 1 FROM staff a WHERE a.id=NEW.updated_by AND a.is_active=1 AND a.role IN('admin','super_admin')
   AND NOT EXISTS(SELECT 1 FROM enterprise_staff_scopes sc WHERE sc.staff_id=a.id)
   AND NOT EXISTS(SELECT 1 FROM staff_branch_scopes sc WHERE sc.staff_id=a.id)
   AND NOT EXISTS(SELECT 1 FROM staff_direct_pop_scopes sc WHERE sc.staff_id=a.id))
  THEN RAISE(ABORT,'head office wallet administrator required') END;
 SELECT CASE WHEN NEW.enabled=1 AND EXISTS(SELECT 1 FROM tariff_merchant_owners)
  THEN RAISE(ABORT,'wallet service and provider tariff modes need reconciliation') END;
END;
-- Provider tariff settlement already allocates the wholesale portion. Do not
-- activate a competing debit model without an explicit reconciliation review.
CREATE TRIGGER IF NOT EXISTS wallet_service_provider_mode_insert
BEFORE INSERT ON tariff_merchant_owners WHEN EXISTS(SELECT 1 FROM wallet_service_debit_policy WHERE enabled=1)
BEGIN SELECT RAISE(ABORT,'wallet service and provider tariff modes need reconciliation'); END;
CREATE TRIGGER IF NOT EXISTS wallet_service_provider_mode_update
BEFORE UPDATE ON tariff_merchant_owners WHEN EXISTS(SELECT 1 FROM wallet_service_debit_policy WHERE enabled=1)
BEGIN SELECT RAISE(ABORT,'wallet service and provider tariff modes need reconciliation'); END;
CREATE TRIGGER IF NOT EXISTS wallet_service_policy_disable_with_wallet
AFTER UPDATE OF enabled ON reseller_wallets WHEN NEW.enabled=0 AND OLD.enabled<>0
BEGIN UPDATE wallet_service_debit_policy SET enabled=0,revision=revision+1 WHERE wallet_id=NEW.id AND tenant_id=NEW.tenant_id AND enabled=1; END;

CREATE VIEW IF NOT EXISTS wallet_service_debit_targets AS
WITH mapped AS (
 SELECT c.id customer_id,c.status,c.billing_status,c.client_type,c.monthly_bill,c.is_vip,c.expire_date,c.connection_date,
  p.id package_id,p.duration_days,p.is_active package_active,i.tenant_id,
  COALESCE(c.mikrotik_router_id,p.mikrotik_router_id,
   (SELECT min(d.router_id) FROM customer_network_devices d WHERE d.customer_id=c.id AND d.router_id IS NOT NULL AND d.status<>'retired')) router_id
 FROM customers c LEFT JOIN packages p ON p.id=c.package_id
 JOIN reseller_wallet_installation i ON i.singleton=1 WHERE c.archived_at IS NULL
), owned AS (
 SELECT m.*,r.branch_id,r.pop_id,r.is_active router_active,po.status pop_status,po.archived_at pop_archived,
  a.reseller_id,rs.status reseller_status,
  NOT EXISTS(SELECT 1 FROM customer_network_devices d WHERE d.customer_id=m.customer_id AND d.router_id IS NOT NULL
    AND d.status<>'retired' AND d.router_id IS NOT m.router_id) AND
  NOT EXISTS(SELECT 1 FROM mikrotik_managed_routers o WHERE o.router_id=m.router_id AND o.tenant_id<>m.tenant_id) mapping_ok
 FROM mapped m LEFT JOIN erp_mikrotik_routers r ON r.id=m.router_id
 LEFT JOIN pops po ON po.id=r.pop_id AND po.branch_id IS r.branch_id
 LEFT JOIN expired_portal_reseller_customers a ON a.customer_id=m.customer_id AND a.tenant_id=m.tenant_id
 LEFT JOIN bw_resellers rs ON rs.id=a.reseller_id
), chosen AS (
 SELECT o.*,w.id wallet_id,w.scope,dp.buy_mode,dp.buy_value,
  CASE WHEN COALESCE(pr.use_global,br.use_global,0)=1 THEN gr.buy_minor
       ELSE COALESCE(pr.buy_minor,br.buy_minor,gr.buy_minor) END package_buy_minor,
  CASE WHEN COALESCE(pr.use_global,br.use_global,0)=1 THEN gr.sell_minor
       ELSE COALESCE(pr.sell_minor,br.sell_minor,gr.sell_minor) END sell_minor
 FROM owned o JOIN reseller_wallets w ON w.tenant_id=o.tenant_id AND w.enabled=1 AND
  w.id=(SELECT x.id FROM reseller_wallets x JOIN wallet_service_debit_policy s ON s.wallet_id=x.id AND s.tenant_id=x.tenant_id AND s.enabled=1
    WHERE x.tenant_id=o.tenant_id AND x.enabled=1 AND x.scope IN ('reseller:'||o.reseller_id,'pop:'||o.pop_id)
    -- WHERE already restricts the candidates to the exact owner and POP.
    -- Sort by the local scope only: older SQLite cannot resolve correlated
    -- outer aliases inside this ORDER BY.
    ORDER BY CASE WHEN x.scope GLOB 'reseller:*' THEN 0 ELSE 1 END LIMIT 1)
 JOIN wallet_service_debit_policy dp ON dp.wallet_id=w.id AND dp.tenant_id=w.tenant_id AND dp.enabled=1
 LEFT JOIN package_tariff_rates pr ON pr.package_id=o.package_id AND pr.scope='pop:'||o.pop_id
 LEFT JOIN package_tariff_rates br ON br.package_id=o.package_id AND br.scope='branch:'||o.branch_id
 LEFT JOIN package_tariff_rates gr ON gr.package_id=o.package_id AND gr.scope='global'
), priced AS (SELECT *, CASE buy_mode
 WHEN 'fixed' THEN buy_value WHEN 'percent' THEN CAST((sell_minor*buy_value+5000)/10000 AS INTEGER)
 ELSE package_buy_minor END buy_minor FROM chosen)
SELECT *, 'service-cycle:'||customer_id||':'||package_id||':'||expire_date ref
FROM priced WHERE lower(trim(status))='active' AND lower(trim(billing_status))='active'
 AND lower(trim(coalesce(client_type,''))) NOT IN ('free','personal') AND coalesce(is_vip,0)=0 AND coalesce(monthly_bill,0)>0;

-- One service period belongs to one wallet even after a POP reassignment.
CREATE UNIQUE INDEX IF NOT EXISTS wallet_service_cycle_once ON reseller_wallet_entries(ref) WHERE ref GLOB 'service-cycle:*';
CREATE TABLE IF NOT EXISTS wallet_service_debit_evidence (
 wallet_id INTEGER NOT NULL,ref TEXT NOT NULL,tenant_id TEXT NOT NULL REFERENCES reseller_wallet_installation(tenant_id),
 customer_id INTEGER NOT NULL,package_id INTEGER NOT NULL,expires_on TEXT NOT NULL,
 buy_mode TEXT NOT NULL CHECK(buy_mode IN ('package','fixed','percent')),buy_value INTEGER NOT NULL,
 sell_minor INTEGER,charged_minor INTEGER NOT NULL CHECK(typeof(charged_minor)='integer' AND charged_minor>=0),
 actor_id INTEGER REFERENCES staff(id),created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 PRIMARY KEY(wallet_id,ref),FOREIGN KEY(wallet_id,ref) REFERENCES reseller_wallet_entries(wallet_id,ref)
);
CREATE TRIGGER IF NOT EXISTS wallet_service_debit_evidence_no_update BEFORE UPDATE ON wallet_service_debit_evidence
BEGIN SELECT RAISE(ABORT,'immutable service debit evidence'); END;
CREATE TRIGGER IF NOT EXISTS wallet_service_debit_evidence_no_delete BEFORE DELETE ON wallet_service_debit_evidence
BEGIN SELECT RAISE(ABORT,'immutable service debit evidence'); END;
-- A same-key REPLACE can bypass DELETE triggers when recursive triggers are OFF.
CREATE TRIGGER IF NOT EXISTS wallet_service_debit_evidence_no_replace BEFORE INSERT ON wallet_service_debit_evidence
WHEN EXISTS(SELECT 1 FROM wallet_service_debit_evidence e WHERE e.rowid=NEW.rowid)
 OR EXISTS(SELECT 1 FROM wallet_service_debit_evidence e WHERE e.wallet_id=NEW.wallet_id AND e.ref=NEW.ref)
BEGIN SELECT RAISE(ABORT,'immutable service debit evidence'); END;

-- A single atomically checked writer for activation and explicit staff renewal.
-- Existing credit-limit/expiry triggers remain the sole balance authority.
CREATE VIEW IF NOT EXISTS wallet_service_debit_request AS
 SELECT id customer_id,CAST(NULL AS TEXT) previous_expiry,CAST(NULL AS INTEGER) actor_id FROM customers WHERE 0;
CREATE TRIGGER IF NOT EXISTS wallet_service_debit_post
INSTEAD OF INSERT ON wallet_service_debit_request
BEGIN
 SELECT CASE WHEN EXISTS(SELECT 1 FROM wallet_service_debit_targets t WHERE t.customer_id=NEW.customer_id AND (
  t.mapping_ok<>1 OR coalesce(t.router_active,0)<>1 OR coalesce(t.package_active,0)<>1
  OR (t.scope GLOB 'pop:*' AND (t.pop_status IS NOT 'active' OR t.pop_archived IS NOT NULL))
  OR (t.scope GLOB 'reseller:*' AND t.reseller_status IS NOT 'active')
  OR typeof(t.buy_minor)<>'integer' OR t.buy_minor<0
  OR (t.buy_mode<>'package' AND (typeof(t.sell_minor)<>'integer' OR t.sell_minor<=0 OR t.buy_minor>t.sell_minor))
  OR EXISTS(SELECT 1 FROM reseller_wallet_entries e WHERE e.ref=t.ref AND e.wallet_id<>t.wallet_id)
  OR typeof(t.duration_days)<>'integer' OR t.duration_days NOT BETWEEN 1 AND 3650
  OR t.expire_date IS NULL OR date(t.expire_date) IS NOT t.expire_date OR date(t.expire_date)<=date('now','+6 hours')
  OR EXISTS(SELECT 1 FROM invoice_tariff_settlements h JOIN invoices n ON n.id=h.invoice_id WHERE n.customer_id=t.customer_id)
  OR (NEW.previous_expiry IS NULL AND t.expire_date>date(max(date('now','+6 hours'),coalesce(date(t.connection_date),date('now','+6 hours'))),'+'||t.duration_days||' days'))
  OR (NEW.previous_expiry IS NOT NULL AND (date(NEW.previous_expiry) IS NOT NEW.previous_expiry OR
      t.expire_date IS NOT date(max(date('now','+6 hours'),date(NEW.previous_expiry)),'+'||t.duration_days||' days')))
 )) THEN RAISE(ABORT,'wallet service tariff or expiry requires review') END;
 SELECT CASE WHEN EXISTS(SELECT 1 FROM wallet_service_debit_targets t JOIN wallet_service_permissions p ON p.tenant_id=t.tenant_id AND p.scope=t.scope
  WHERE t.customer_id=NEW.customer_id AND NOT EXISTS(SELECT 1 FROM reseller_wallet_entries e WHERE e.wallet_id=t.wallet_id AND e.ref=t.ref)
  AND (SELECT coalesce(sum(e.delta_minor),0) FROM reseller_wallet_entries e WHERE e.wallet_id=t.wallet_id)-t.buy_minor<0
  AND CASE WHEN NEW.previous_expiry IS NULL THEN p.minus_create ELSE p.minus_renew END=0)
  THEN RAISE(ABORT,'wallet credit limit prohibited by service terms') END;
 INSERT INTO reseller_wallet_entries(wallet_id,ref,kind,delta_minor,actor_id)
 SELECT t.wallet_id,t.ref,'charge',-t.buy_minor,NEW.actor_id FROM wallet_service_debit_targets t
 WHERE t.customer_id=NEW.customer_id AND NOT EXISTS(SELECT 1 FROM reseller_wallet_entries e WHERE e.wallet_id=t.wallet_id AND e.ref=t.ref);
 INSERT INTO wallet_service_debit_evidence(wallet_id,ref,tenant_id,customer_id,package_id,expires_on,buy_mode,buy_value,sell_minor,charged_minor,actor_id)
 SELECT t.wallet_id,t.ref,t.tenant_id,t.customer_id,t.package_id,t.expire_date,t.buy_mode,t.buy_value,t.sell_minor,t.buy_minor,NEW.actor_id
 FROM wallet_service_debit_targets t WHERE t.customer_id=NEW.customer_id AND changes()=1;
END;
CREATE TRIGGER IF NOT EXISTS wallet_service_charge_on_customer_insert
AFTER INSERT ON customers WHEN lower(trim(NEW.status))='active' AND lower(trim(NEW.billing_status))='active'
BEGIN INSERT INTO wallet_service_debit_request(customer_id) VALUES(NEW.id); END;
CREATE TRIGGER IF NOT EXISTS wallet_service_charge_on_customer_activate
AFTER UPDATE OF status,billing_status,monthly_bill,client_type,is_vip ON customers
WHEN lower(trim(NEW.status))='active' AND lower(trim(NEW.billing_status))='active'
 AND (lower(trim(coalesce(OLD.status,'')))<>'active' OR lower(trim(coalesce(OLD.billing_status,'')))<>'active'
 OR coalesce(OLD.monthly_bill,0)<=0 OR lower(trim(coalesce(OLD.client_type,''))) IN ('free','personal') OR coalesce(OLD.is_vip,0)<>0)
BEGIN INSERT INTO wallet_service_debit_request(customer_id) VALUES(NEW.id); END;

-- Protect only the new service-cycle namespace, without changing legacy ledger
-- operations while the feature is OFF. The native writer handles retry before INSERT.
CREATE TRIGGER IF NOT EXISTS wallet_service_entries_immutable_update BEFORE UPDATE ON reseller_wallet_entries
WHEN OLD.ref GLOB 'service-cycle:*' OR NEW.ref GLOB 'service-cycle:*'
BEGIN SELECT RAISE(ABORT,'immutable service debit'); END;
CREATE TRIGGER IF NOT EXISTS wallet_service_entries_immutable_delete BEFORE DELETE ON reseller_wallet_entries
WHEN OLD.ref GLOB 'service-cycle:*'
BEGIN SELECT RAISE(ABORT,'immutable service debit'); END;
CREATE TRIGGER IF NOT EXISTS wallet_service_entries_no_replace BEFORE INSERT ON reseller_wallet_entries
WHEN EXISTS(SELECT 1 FROM reseller_wallet_entries e WHERE e.id=NEW.id AND e.ref GLOB 'service-cycle:*')
 OR (NEW.ref GLOB 'service-cycle:*' AND EXISTS(SELECT 1 FROM reseller_wallet_entries e WHERE e.ref=NEW.ref AND e.ref GLOB 'service-cycle:*'))
BEGIN SELECT RAISE(ABORT,'immutable service debit'); END;
