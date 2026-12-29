"""Synthetic local SQLite review. No network, credentials, D1 or production."""
import sqlite3, unittest, time, pathlib, sys, re
HERE=pathlib.Path(__file__).resolve().parent
MAIN=pathlib.Path(sys.argv.pop(1)) if len(sys.argv)>1 else HERE.parent
TENANT=(MAIN/'migrations/2026-12-27-ai-command-center.sql').read_text()
CENTRAL=(MAIN/'apps/control-plane/migrations/2026-12-27-ai-global-noc.sql').read_text()
HASH='a'*64; OTHER='b'*64; NOW=int(time.time())*1000//1000*1000; START=NOW-1000; END=NOW+3600000
def bad(test, db, sql, args=()):
    with test.assertRaises(sqlite3.IntegrityError): db.execute(sql,args)
def dbnew():
    d=sqlite3.connect(':memory:'); d.execute('PRAGMA foreign_keys=ON'); return d
class Tenant(unittest.TestCase):
    def setUp(self):
        self.db=dbnew();self.db.executescript(TENANT)
        for t in ('alpha','beta'):
            self.db.execute('INSERT INTO ai_command_settings(tenant_id) VALUES(?)',(t,))
    def enable(self,t='alpha',level=1,dispatch=1,paid=0):
        self.db.execute('UPDATE ai_command_settings SET enabled=1,control_level=?,provider_dispatch_enabled=?,allow_paid=? WHERE tenant_id=?',(level,dispatch,paid,t))
    def provider(self,t='alpha',id='p',rank=1,tier=1,kind='LOCAL_RULES',bill='LOCAL_ZERO_EXTERNAL_COST',enabled=1):
        self.db.execute('INSERT INTO ai_provider_configs(tenant_id,provider_id,display_name,tier,adapter_kind,priority,enabled,billing_mode,model_ref,quota_scope_ref,verification_state,verified_at_ms) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)',(t,id,'Fixture',tier,kind,rank,enabled,bill,None if tier==1 else 'fixture-model',None if tier==1 else 'scope-'+id,'VERIFIED',NOW))
    def task(self,t='alpha',id='r',level=1,kind='READ_DIAGNOSTIC',state='RUNNING'):
        self.db.execute('INSERT INTO ai_execution_requests(tenant_id,request_id,actor_ref,scope_digest,input_digest,task_kind,control_level,state,config_revision) VALUES(?,?,?,?,?,?,?,?,1)',(t,id,'staff:fixture',HASH,OTHER,kind,level,state))
    def attempt(self,t='alpha',r='r',p='p',n=1):
        self.db.execute('INSERT INTO ai_execution_attempts(tenant_id,request_id,attempt_no,provider_id,provider_revision) VALUES(?,?,?,?,1)',(t,r,n,p))
    def quota(self,t='alpha',p='p',metric='LOCAL_REQUEST',cap=4,state='LOCAL_ONLY',lim=None,used=None,start=START,end=END):
        self.db.execute('INSERT INTO ai_provider_quota_windows(tenant_id,provider_id,metric,window_start_ms,window_end_ms,local_cap,meter_state,provider_limit,provider_used,provider_observed_at_ms,evidence_ref) VALUES(?,?,?,?,?,?,?,?,?,?,?)',(t,p,metric,start,end,cap,state,lim,used,NOW if lim is not None else None,'receipt:fixture' if lim is not None else None))
    def hold(self,r='r',p='p',t='alpha',units=1,metric='LOCAL_REQUEST',n=1,start=START):
        self.db.execute('INSERT INTO ai_quota_reservations(tenant_id,request_id,attempt_no,provider_id,metric,window_start_ms,held_units) VALUES(?,?,?,?,?,?,?)',(t,r,n,p,metric,start,units))
    def setup_admission(self):
        self.enable(); self.provider(); self.task(); self.attempt(); self.quota()
    def test_default_flags(self):
        self.assertEqual(self.db.execute('SELECT enabled,control_level,provider_dispatch_enabled,allow_paid,accept_global_solutions,smart_noc_sync_enabled,field_guide_enabled,quota_warn_percent FROM ai_command_settings WHERE tenant_id=?',('alpha',)).fetchone(),(0,1,0,0,0,0,0,80))
    def test_cross_tenant_provider_fk(self):
        self.provider();self.task('beta')
        with self.assertRaises(sqlite3.IntegrityError):self.attempt('beta')
    def test_provider_tier_mismatch(self):
        with self.assertRaises(sqlite3.IntegrityError):self.provider(tier=2,kind='LOCAL_RULES')
    def test_provider_reorder_unique(self):
        self.provider()
        with self.assertRaises(sqlite3.IntegrityError):self.provider(id='p2')
        self.provider('beta')
    def test_provider_remove_soft(self):
        self.provider()
        bad(self,self.db,"UPDATE ai_provider_configs SET retired_at=CURRENT_TIMESTAMP WHERE tenant_id='alpha'")
        self.db.execute("UPDATE ai_provider_configs SET retired_at=CURRENT_TIMESTAMP,enabled=0 WHERE tenant_id='alpha'")
        self.provider(id='p2')
    def test_cross_tenant_credential(self):
        self.provider()
        bad(self,self.db,"INSERT INTO ai_provider_credentials(tenant_id,provider_id,credential_version,encrypted_credentials,encryption_iv,key_version,scope_digest) VALUES('beta','p',1,'hkdf-v1:fixture',?,'v1',?)",('a'*24,HASH))
    def test_missing_cipher_format(self):
        self.provider()
        bad(self,self.db,"INSERT INTO ai_provider_credentials(tenant_id,provider_id,credential_version,encrypted_credentials,encryption_iv,key_version,scope_digest) VALUES('alpha','p',1,'plaintext-fixture',?,'v1',?)",('a'*24,HASH))
    def test_off_denies_admission(self):
        self.provider();self.task();self.attempt();self.quota()
        with self.assertRaises(sqlite3.IntegrityError):self.hold()
    def test_unknown_meter_denies(self):
        self.enable();self.provider();self.task();self.attempt();self.quota(state='UNKNOWN')
        with self.assertRaises(sqlite3.IntegrityError):self.hold()
    def test_expired_window_denies(self):
        self.enable();self.provider();self.task();self.attempt();self.quota(start=NOW-10000,end=NOW-5000)
        with self.assertRaises(sqlite3.IntegrityError):self.hold(start=NOW-10000)
    def test_cap_and_atomic_reservation(self):
        self.setup_admission();self.hold(units=3)
        self.task(id='r2');self.attempt(r='r2')
        with self.assertRaises(sqlite3.IntegrityError):self.hold(r='r2',units=2)
        self.assertEqual(self.db.execute('SELECT reserved_units FROM ai_provider_quota_windows').fetchone()[0],3)
        self.hold(r='r2')
    def test_provider_reported_cap(self):
        self.enable();self.provider();self.task();self.attempt();self.quota(cap=100,state='PROVIDER_VERIFIED',lim=10,used=9)
        with self.assertRaises(sqlite3.IntegrityError):self.hold(units=2)
        self.hold(units=1)
    def test_revision_revocation(self):
        self.setup_admission();self.db.execute("UPDATE ai_command_settings SET revision=2 WHERE tenant_id='alpha'")
        with self.assertRaises(sqlite3.IntegrityError):self.hold()
    def test_paid_default_block(self):
        self.enable();self.provider(tier=4,kind='OPENAI',bill='PAID_ALLOWED');self.task();self.attempt();self.quota(metric='REQUEST')
        with self.assertRaises(sqlite3.IntegrityError):self.hold(metric='REQUEST')
    def test_paid_requires_cost_hold(self):
        self.enable(paid=1);self.provider(tier=4,kind='OPENAI',bill='PAID_ALLOWED');self.task();self.attempt();self.quota(metric='REQUEST')
        self.hold(metric='REQUEST')
        bad(self,self.db,"UPDATE ai_execution_attempts SET state='SENT'")
        self.quota(metric='USD_MICROS',cap=10000);self.hold(metric='USD_MICROS',units=500)
        self.db.execute("UPDATE ai_execution_attempts SET state='SENT'")
    def test_attempt_unknown_holds_no_fallback(self):
        self.setup_admission();self.hold()
        self.db.execute("UPDATE ai_execution_attempts SET state='SENT'")
        self.db.execute("UPDATE ai_quota_reservations SET state='SENT'")
        self.db.execute("UPDATE ai_execution_attempts SET state='UNKNOWN'")
        self.db.execute("UPDATE ai_quota_reservations SET state='UNCERTAIN'")
        with self.assertRaises(sqlite3.IntegrityError):self.attempt(n=2)
        self.assertEqual(self.db.execute("SELECT reserved_units FROM ai_provider_quota_windows").fetchone()[0],1)
    def test_settle_once(self):
        self.setup_admission();self.hold(units=2)
        self.db.execute("UPDATE ai_execution_attempts SET state='SENT'")
        self.db.execute("UPDATE ai_quota_reservations SET state='SENT'")
        self.db.execute("UPDATE ai_execution_attempts SET state='COMPLETED',receipt_ref='receipt:test'")
        self.db.execute("UPDATE ai_quota_reservations SET state='SETTLED',actual_units=1,receipt_ref='receipt:test'")
        self.assertEqual(self.db.execute('SELECT local_used,reserved_units FROM ai_provider_quota_windows').fetchone(),(1,0))
        bad(self,self.db,"UPDATE ai_quota_reservations SET actual_units=2")
        with self.assertRaises(sqlite3.IntegrityError):self.attempt(n=2)
    def test_void_requires_receipt(self):
        self.setup_admission();self.hold()
        bad(self,self.db,"UPDATE ai_quota_reservations SET state='VOID'")
        self.db.execute("UPDATE ai_quota_reservations SET state='VOID',receipt_ref='never-sent:test'")
        self.assertEqual(self.db.execute('SELECT reserved_units FROM ai_provider_quota_windows').fetchone()[0],0)
    def test_log_append_only(self):
        self.task();self.db.execute("INSERT INTO ai_execution_logs(tenant_id,request_id,event_no,event_type,status) VALUES('alpha','r',1,'ADMISSION','recorded')")
        bad(self,self.db,"UPDATE ai_execution_logs SET status='changed'")
        bad(self,self.db,"DELETE FROM ai_execution_logs")
    def test_cost_unknown_not_zero(self):
        self.task()
        bad(self,self.db,"INSERT INTO ai_execution_logs(tenant_id,request_id,event_no,event_type,status,cost_usd_micros) VALUES('alpha','r',1,'RESULT','ok',0)")
        self.db.execute("INSERT INTO ai_execution_logs(tenant_id,request_id,event_no,event_type,status) VALUES('alpha','r',1,'RESULT','unknown')")
    def test_level1_cannot_effect(self):
        with self.assertRaises(sqlite3.IntegrityError):self.task(kind='INTERNAL_TAG')
    def test_level3_safe_only_current_policy(self):
        self.enable(level=3);self.task(level=3,kind='INTERNAL_TAG')
        self.db.execute("INSERT INTO ai_safe_action_receipts(tenant_id,request_id,effect_kind,plan_digest,effect_ref) VALUES('alpha','r','INTERNAL_TAG',?,'local:test')",(HASH,))
        bad(self,self.db,"DELETE FROM ai_safe_action_receipts")
    def test_level2_needs_exact_approval(self):
        self.enable(level=2);self.task(level=2,kind='LOCAL_DIGEST',state='REVIEW_REQUIRED')
        bad(self,self.db,"INSERT INTO ai_safe_action_receipts(tenant_id,request_id,effect_kind,plan_digest,effect_ref) VALUES('alpha','r','LOCAL_DIGEST',?,'local:test')",(HASH,))
        self.db.execute("INSERT INTO ai_approval_requests(tenant_id,approval_id,request_id,plan_digest,scope_digest,config_revision,requested_by,expires_at_ms) VALUES('alpha','approve','r',?,?,1,'staff:request',?)",(OTHER,HASH,END))
        self.db.execute("UPDATE ai_approval_requests SET state='APPROVED',decided_by='staff:owner',decided_at_ms=?",(NOW,))
        bad(self,self.db,"INSERT INTO ai_safe_action_receipts(tenant_id,request_id,effect_kind,approval_id,plan_digest,effect_ref) VALUES('alpha','r','LOCAL_DIGEST','approve',?,'local:test')",(HASH,))
        self.db.execute("INSERT INTO ai_safe_action_receipts(tenant_id,request_id,effect_kind,approval_id,plan_digest,effect_ref) VALUES('alpha','r','LOCAL_DIGEST','approve',?,'local:test')",(OTHER,))
        self.assertEqual(self.db.execute("SELECT state FROM ai_approval_requests").fetchone()[0],'CONSUMED')
    def test_global_solution_missing_version(self):
        bad(self,self.db,"INSERT INTO ai_learned_solutions(tenant_id,solution_id,version,origin,global_ref,category,title_bn,title_en,guidance_bn,guidance_en,content_digest) VALUES('alpha','s',1,'VERIFIED_GLOBAL','global:test','fiber','bn','en','bn','en',?)",(HASH,))
    def test_approved_solution_immutable(self):
        self.db.execute("INSERT INTO ai_learned_solutions(tenant_id,solution_id,version,origin,category,title_bn,title_en,guidance_bn,guidance_en,content_digest,status,approved_by,approved_at) VALUES('alpha','s',1,'TENANT','fiber','bn','en','bn','en',?,'APPROVED','staff:owner',CURRENT_TIMESTAMP)",(HASH,))
        bad(self,self.db,"UPDATE ai_learned_solutions SET guidance_en='changed'")
    def test_alert_default_and_no_shared_recipient(self):
        self.db.execute("INSERT INTO ai_alert_settings(tenant_id,channel) VALUES('alpha','EMAIL')")
        self.assertEqual(self.db.execute("SELECT enabled FROM ai_alert_settings").fetchone()[0],0)
        bad(self,self.db,"UPDATE ai_alert_settings SET enabled=1")
        bad(self,self.db,"INSERT INTO ai_alert_outbox(tenant_id,alert_id,channel,trigger_key,dedupe_key) VALUES('beta','a','EMAIL','warn','d')")
    def test_field_guide_requires_approval(self):
        bad(self,self.db,"INSERT INTO ai_field_guide_profiles(tenant_id,field_key,version,hint_bn,hint_en,enabled) VALUES('alpha','field',1,'bn','en',1)")
    def test_task_identity(self):
        self.task();bad(self,self.db,"UPDATE ai_execution_requests SET scope_digest=?",(OTHER,))
    def test_repeat_ddl(self):
        self.db.executescript(TENANT);self.assertEqual(self.db.execute("SELECT count(*) FROM ai_command_settings").fetchone()[0],2)
class Central(unittest.TestCase):
    def setUp(self):
        self.db=dbnew();self.db.executescript((MAIN/'apps/control-plane/schema.sql').read_text());self.db.executescript(CENTRAL)
        self.db.execute("INSERT INTO saas_tenants(tenant_id,display_name,state) VALUES('alpha','Fixture','active')")
    def publish(self):
        self.db.execute("INSERT INTO saas_ai_global_solutions(tenant_id,publication_id,version,category,title_bn,title_en,guidance_bn,guidance_en,content_digest,status,reviewed_by,reviewed_at,signature_ref) VALUES('owner-fixture','g',1,'fiber','bn','en','bn','en',?,'PUBLISHED','owner',CURRENT_TIMESTAMP,'sig:fixture')",(HASH,))
    def test_central_target_binding(self):
        self.publish()
        bad(self,self.db,"INSERT INTO saas_ai_global_solution_grants(tenant_id,publisher_tenant_id,publication_id,version,granted_by) VALUES('unknown','owner-fixture','g',1,'owner')")
        bad(self,self.db,"INSERT INTO saas_ai_global_solution_grants(tenant_id,publisher_tenant_id,publication_id,version,granted_by) VALUES('alpha','other','g',1,'owner')")
        self.db.execute("INSERT INTO saas_ai_global_solution_grants(tenant_id,publisher_tenant_id,publication_id,version,granted_by) VALUES('alpha','owner-fixture','g',1,'owner')")
        self.assertEqual(self.db.execute('SELECT enabled FROM saas_ai_global_solution_grants').fetchone()[0],0)
    def test_central_published_immutable(self):
        self.publish();bad(self,self.db,"UPDATE saas_ai_global_solutions SET guidance_en='changed'")
        self.db.execute("UPDATE saas_ai_global_solutions SET status='REVOKED'")
        bad(self,self.db,"UPDATE saas_ai_global_solutions SET status='PUBLISHED'")
    def test_central_reentrant(self):
        self.publish();self.db.executescript(CENTRAL);self.assertEqual(self.db.execute('SELECT count(*) FROM saas_ai_global_solutions').fetchone()[0],1)
class Preservation(unittest.TestCase):
    def test_main_legacy_rows_unchanged(self):
        d=dbnew();d.executescript((MAIN/'schema.sql').read_text())
        for name in ('0030_jos_ai_audit_logs.sql','0031_jos_ai_audit_append_only.sql'):
            d.executescript((MAIN/'migrations'/name).read_text())
        d.execute("INSERT INTO jos_ai_audit_logs(interaction_id,event_type,actor_type) VALUES('existing','prompt_received','staff')")
        before=d.execute('SELECT * FROM jos_ai_audit_logs').fetchall()
        schema=d.execute("SELECT type,name,sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY name").fetchall()
        d.executescript(TENANT);self.assertEqual(before,d.execute('SELECT * FROM jos_ai_audit_logs').fetchall())
        after=set(d.execute("SELECT type,name,sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%'").fetchall());self.assertTrue(set(schema)<=after)
if __name__=='__main__':unittest.main(verbosity=2)
