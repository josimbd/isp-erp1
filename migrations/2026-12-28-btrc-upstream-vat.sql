-- Review-only additive migration. No legacy prices or invoices are reconstructed.
ALTER TABLE btrc_upstream_records ADD COLUMN vat_snapshot_json TEXT
 CHECK(vat_snapshot_json IS NULL OR (length(vat_snapshot_json)<=1024 AND json_valid(vat_snapshot_json)));

CREATE TRIGGER IF NOT EXISTS btrc_upstream_vat_insert_guard BEFORE INSERT ON btrc_upstream_records
WHEN NEW.vat_snapshot_json IS NOT NULL AND NOT COALESCE(
 json_extract(NEW.vat_snapshot_json,'$.version')=1
 AND json_extract(NEW.vat_snapshot_json,'$.mode') IN ('disabled','included','excluded')
 AND json_extract(NEW.vat_snapshot_json,'$.selection') IN ('auto','manual')
 AND json_type(NEW.vat_snapshot_json,'$.rateBps')='integer'
 AND json_extract(NEW.vat_snapshot_json,'$.rateBps') BETWEEN 0 AND 10000
 AND (json_extract(NEW.vat_snapshot_json,'$.mode')!='disabled' OR json_extract(NEW.vat_snapshot_json,'$.rateBps')=0)
 AND json_type(NEW.vat_snapshot_json,'$.actor')='integer'
 AND json_extract(NEW.vat_snapshot_json,'$.actor')=NEW.created_by
 AND json_type(NEW.vat_snapshot_json,'$.at')='text'
 AND json_type(NEW.vat_snapshot_json,'$.quantityCenti')='integer'
 AND json_extract(NEW.vat_snapshot_json,'$.quantityCenti')=round(NEW.bandwidth_allocation*100)
 AND json_extract(NEW.vat_snapshot_json,'$.quantityCenti') BETWEEN 0 AND 100000000000
 AND NEW.bandwidth_allocation=round(NEW.bandwidth_allocation,2)
 AND json_type(NEW.vat_snapshot_json,'$.rawUnitMinor')='integer'
 AND json_extract(NEW.vat_snapshot_json,'$.rawUnitMinor')=round(NEW.unit_price*100)
 AND json_extract(NEW.vat_snapshot_json,'$.rawUnitMinor') BETWEEN 0 AND 100000000000
 AND NEW.unit_price=round(NEW.unit_price,2)
 AND json_type(NEW.vat_snapshot_json,'$.rawPriceMinor')='integer'
 AND json_extract(NEW.vat_snapshot_json,'$.rawPriceMinor')=round(NEW.buying_price*100)
 AND json_extract(NEW.vat_snapshot_json,'$.rawPriceMinor') BETWEEN 0 AND 100000000000
 AND (json_extract(NEW.vat_snapshot_json,'$.selection')='manual' OR
  json_extract(NEW.vat_snapshot_json,'$.rawPriceMinor')=(json_extract(NEW.vat_snapshot_json,'$.quantityCenti')*json_extract(NEW.vat_snapshot_json,'$.rawUnitMinor')+50)/100)
 AND NEW.buying_price=round(NEW.buying_price,2)
 AND json_type(NEW.vat_snapshot_json,'$.baseMinor')='integer'
 AND json_type(NEW.vat_snapshot_json,'$.totalMinor')='integer'
 AND json_extract(NEW.vat_snapshot_json,'$.baseMinor')=CASE WHEN json_extract(NEW.vat_snapshot_json,'$.mode')='included'
  THEN (json_extract(NEW.vat_snapshot_json,'$.rawPriceMinor')*10000+(10000+json_extract(NEW.vat_snapshot_json,'$.rateBps'))/2)/(10000+json_extract(NEW.vat_snapshot_json,'$.rateBps'))
  ELSE json_extract(NEW.vat_snapshot_json,'$.rawPriceMinor') END
 AND json_extract(NEW.vat_snapshot_json,'$.totalMinor')=CASE WHEN json_extract(NEW.vat_snapshot_json,'$.mode')='excluded'
  THEN json_extract(NEW.vat_snapshot_json,'$.rawPriceMinor')+(json_extract(NEW.vat_snapshot_json,'$.rawPriceMinor')*json_extract(NEW.vat_snapshot_json,'$.rateBps')+5000)/10000
  ELSE json_extract(NEW.vat_snapshot_json,'$.rawPriceMinor') END
 AND json_type(NEW.vat_snapshot_json,'$.unitBaseMinor')='integer'
 AND json_type(NEW.vat_snapshot_json,'$.unitTotalMinor')='integer'
 AND json_extract(NEW.vat_snapshot_json,'$.unitBaseMinor')=CASE WHEN json_extract(NEW.vat_snapshot_json,'$.mode')='included'
  THEN (json_extract(NEW.vat_snapshot_json,'$.rawUnitMinor')*10000+(10000+json_extract(NEW.vat_snapshot_json,'$.rateBps'))/2)/(10000+json_extract(NEW.vat_snapshot_json,'$.rateBps'))
  ELSE json_extract(NEW.vat_snapshot_json,'$.rawUnitMinor') END
 AND json_extract(NEW.vat_snapshot_json,'$.unitTotalMinor')=CASE WHEN json_extract(NEW.vat_snapshot_json,'$.mode')='excluded'
  THEN json_extract(NEW.vat_snapshot_json,'$.rawUnitMinor')+(json_extract(NEW.vat_snapshot_json,'$.rawUnitMinor')*json_extract(NEW.vat_snapshot_json,'$.rateBps')+5000)/10000
  ELSE json_extract(NEW.vat_snapshot_json,'$.rawUnitMinor') END,0)
BEGIN SELECT RAISE(ABORT,'Invalid upstream VAT snapshot'); END;

CREATE TRIGGER IF NOT EXISTS btrc_upstream_vat_immutable BEFORE UPDATE ON btrc_upstream_records
WHEN NEW.vat_snapshot_json IS NOT OLD.vat_snapshot_json OR (
 OLD.vat_snapshot_json IS NOT NULL AND (
 NEW.id IS NOT OLD.id OR NEW.created_by IS NOT OLD.created_by OR NEW.created_at IS NOT OLD.created_at
 OR NEW.bandwidth_allocation IS NOT OLD.bandwidth_allocation OR NEW.unit_price IS NOT OLD.unit_price OR NEW.buying_price IS NOT OLD.buying_price
 OR NEW.operator_type IS NOT OLD.operator_type OR NEW.operator_name IS NOT OLD.operator_name OR NEW.bw_distribution_point IS NOT OLD.bw_distribution_point
 OR NEW.activation_date IS NOT OLD.activation_date OR NEW.from_date IS NOT OLD.from_date OR NEW.to_date IS NOT OLD.to_date OR NEW.report_month IS NOT OLD.report_month))
BEGIN SELECT RAISE(ABORT,'Upstream VAT evidence is immutable; retain original and create a replacement'); END;

INSERT OR IGNORE INTO permissions(permission_key,module,action,description) VALUES
 ('btrc.upstream.vat.view','btrc','upstream_vat_view','View certified upstream VAT price basis'),
 ('btrc.upstream.vat.manage','btrc','upstream_vat_manage','Certify upstream VAT price basis'),
 ('btrc.dis.vat.view','btrc','dis_vat_view','View certified DIS VAT-inclusive internal reports');
INSERT OR IGNORE INTO role_permissions(role_id,permission_id,allowed)
SELECT r.id,p.id,1 FROM roles r CROSS JOIN permissions p
WHERE r.role_key IN ('admin','super_admin') AND p.permission_key IN ('btrc.upstream.vat.view','btrc.upstream.vat.manage','btrc.dis.vat.view');
