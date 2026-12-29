-- Apply only to an installation opting into permanent automatic billing.
-- No backfill and no changes to existing customers, invoices or notification flags.
-- SQLite uses UTC. Match the existing Asia/Dhaka billing calendar.
CREATE VIEW IF NOT EXISTS first_service_cycle AS
WITH eligible AS (
  SELECT c.id,c.package_id,round(c.monthly_bill*100) AS price,
    date('now','+6 hours') AS today,
    CASE WHEN s.generation_mode='client_billing_date' THEN coalesce(c.billing_day,s.fixed_billing_day)
         ELSE s.fixed_billing_day END AS anchor,s.invoice_due_day AS due_day
  FROM customers c JOIN monthly_billing_settings s ON s.id=1 AND s.enabled=1
  WHERE c.archived_at IS NULL AND lower(trim(c.status))='active' AND lower(trim(c.billing_status))='active'
    AND lower(trim(coalesce(c.client_type,''))) NOT IN ('free','personal')
    AND round(c.monthly_bill,2)>0
    AND coalesce(nullif(c.billing_start_month,''),'0000-01')<=strftime('%Y-%m','now','+6 hours')
    AND (nullif(c.connection_date,'') IS NULL OR date(c.connection_date)<=date('now','+6 hours'))
    AND NOT EXISTS(SELECT 1 FROM invoices i WHERE i.customer_id=c.id)
), bounds AS (
  SELECT *,date(today,'start of month',
    CASE WHEN cast(strftime('%d',today) AS INTEGER)>=anchor OR today=date(today,'start of month','+1 month','-1 day')
         THEN '+0 months' ELSE '-1 month' END) AS month_start,
    date(today,'start of month',CASE WHEN cast(strftime('%d',today) AS INTEGER)>due_day
      THEN '+1 month' ELSE '+0 months' END) AS due_month
  FROM eligible WHERE anchor BETWEEN 1 AND 31
), dates AS (
  SELECT *,min(date(month_start,printf('+%d days',anchor-1)),date(month_start,'+1 month','-1 day')) AS cycle_start,
    min(date(month_start,'+1 month',printf('+%d days',anchor-1)),date(month_start,'+2 months','-1 day')) AS next_cycle,
    min(date(due_month,printf('+%d days',due_day-1)),date(due_month,'+1 month','-1 day')) AS due_on
  FROM bounds
)
SELECT id,package_id,today,cycle_start,next_cycle,due_on,
  round(price*(julianday(next_cycle)-julianday(today))/(julianday(next_cycle)-julianday(cycle_start))) /100.0 AS charge
FROM dates;

-- A single writer for direct creation, pending approval and bulk status changes.
CREATE TRIGGER IF NOT EXISTS issue_first_service_bill INSTEAD OF INSERT ON first_service_cycle
BEGIN
  INSERT INTO invoices(invoice_number,customer_id,package_id,amount,status,issue_date,due_date,notes,billing_period,billing_run_id)
  SELECT 'JBD-'||strftime('%Y%m',cycle_start)||'-'||upper(hex(randomblob(8))),id,package_id,charge,
    'unpaid',today,due_on,'First service period '||today||' to '||date(next_cycle,'-1 day'),
    strftime('%Y-%m',cycle_start),'activation-'||lower(hex(randomblob(16)))
  FROM first_service_cycle WHERE id=NEW.id AND charge>0;
  INSERT INTO invoice_generation_runs(run_id,billing_period,due_date,initiated_by_name,initiated_by_email,source,
    invoice_count,total_amount,sms_requested,email_requested)
  SELECT i.billing_run_id,i.billing_period,i.due_date,'Client activation','','scheduled',1,i.amount,s.notify_sms,s.notify_email
  FROM invoices i JOIN monthly_billing_settings s ON s.id=1
  WHERE changes()=1 AND i.id=last_insert_rowid() AND i.customer_id=NEW.id AND i.billing_run_id LIKE 'activation-%';
  INSERT INTO invoice_notification_queue(invoice_id,channel)
  SELECT i.id,n.channel FROM invoices i JOIN invoice_generation_runs r ON r.run_id=i.billing_run_id
    JOIN customers c ON c.id=i.customer_id CROSS JOIN (SELECT 'sms' AS channel UNION ALL SELECT 'email') n
  WHERE changes()=1 AND r.rowid=last_insert_rowid() AND c.id=NEW.id AND
    ((n.channel='sms' AND r.sms_requested=1 AND trim(coalesce(c.phone,''))<>''
      AND EXISTS(SELECT 1 FROM settings WHERE key='sms_module_enabled' AND value='1'))
     OR (n.channel='email' AND r.email_requested=1 AND trim(coalesce(c.email,''))<>''));
END;
CREATE TRIGGER IF NOT EXISTS bill_on_client_creation AFTER INSERT ON customers
WHEN lower(trim(NEW.status))='active' AND lower(trim(NEW.billing_status))='active'
BEGIN
  INSERT INTO first_service_cycle(id) VALUES(NEW.id);
END;
CREATE TRIGGER IF NOT EXISTS bill_on_first_activation
AFTER UPDATE OF status,billing_status,monthly_bill,client_type ON customers
WHEN lower(trim(NEW.status))='active' AND lower(trim(NEW.billing_status))='active'
  AND (lower(trim(coalesce(OLD.status,'')))<>'active' OR lower(trim(coalesce(OLD.billing_status,'')))<>'active'
    OR coalesce(round(OLD.monthly_bill,2),0)<=0 OR lower(trim(OLD.client_type)) IN ('free','personal'))
BEGIN
  INSERT INTO first_service_cycle(id) VALUES(NEW.id);
END;
CREATE TRIGGER IF NOT EXISTS permanent_billing_update BEFORE UPDATE ON monthly_billing_settings
WHEN OLD.enabled=1 AND NEW.enabled<>1
BEGIN SELECT raise(ABORT,'Automatic billing is permanent'); END;
CREATE TRIGGER IF NOT EXISTS permanent_billing_delete BEFORE DELETE ON monthly_billing_settings
WHEN OLD.enabled=1
BEGIN SELECT raise(ABORT,'Automatic billing is permanent'); END;
CREATE TRIGGER IF NOT EXISTS permanent_billing_replace BEFORE INSERT ON monthly_billing_settings
WHEN NEW.enabled<>1 AND EXISTS(SELECT 1 FROM monthly_billing_settings WHERE id=NEW.id AND enabled=1)
BEGIN SELECT raise(ABORT,'Automatic billing is permanent'); END;
