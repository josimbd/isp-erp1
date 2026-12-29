-- Only the provisioning operator populates this row in a NEW isolated ISP DB.
CREATE TABLE IF NOT EXISTS isp_demo_slot (
 id INTEGER PRIMARY KEY CHECK(id=1), tenant TEXT NOT NULL UNIQUE, origin TEXT NOT NULL UNIQUE,
 account TEXT UNIQUE REFERENCES isp_demo_accounts(id), retention TEXT CHECK(retention IN ('keep','clear'))
);
CREATE TRIGGER IF NOT EXISTS isp_demo_assign AFTER INSERT ON isp_demo_accounts
 WHEN EXISTS(SELECT 1 FROM isp_demo_slot)
 BEGIN
  SELECT CASE WHEN EXISTS(SELECT 1 FROM isp_demo_slot WHERE account IS NOT NULL)
    THEN RAISE(ABORT,'slot occupied') END;
  UPDATE isp_demo_slot SET account=NEW.id WHERE id=1;
 END;
CREATE TRIGGER IF NOT EXISTS isp_demo_activate AFTER UPDATE OF live_origin ON isp_demo_upgrades
 WHEN NEW.live_origin IS NOT NULL AND EXISTS(SELECT 1 FROM isp_demo_slot)
 BEGIN
  SELECT CASE WHEN OLD.live_origin IS NOT NULL OR
   NOT EXISTS(SELECT 1 FROM isp_demo_slot s JOIN tenant_installation_state t ON t.tenant_id=s.tenant
     WHERE s.account=NEW.account AND s.origin=NEW.live_origin AND s.retention IS NOT NULL)
   OR EXISTS(SELECT 1 FROM staff_auth) OR EXISTS(SELECT 1 FROM staff)
   THEN RAISE(ABORT,'installation unavailable') END;
  INSERT INTO auth_bootstrap(id,completed_at) VALUES(1,datetime('now'));
  INSERT INTO staff(name,email,phone,role,is_active)
    SELECT company,email,NULL,'admin',1 FROM isp_demo_accounts WHERE id=NEW.account;
  INSERT INTO staff_auth(staff_id,password_hash,password_salt,iterations)
    SELECT s.id,a.digest,a.salt,a.iterations FROM isp_demo_accounts a JOIN staff s ON s.email=a.email WHERE a.id=NEW.account;
  UPDATE isp_demo_accounts SET session_hash=NULL,session_end=NULL,digest='',salt='' WHERE id=NEW.account;
  DELETE FROM isp_demo_bills WHERE tenant=NEW.account AND EXISTS(SELECT 1 FROM isp_demo_slot WHERE retention='clear');
 END;
