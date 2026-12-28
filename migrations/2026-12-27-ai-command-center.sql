-- REVIEW ONLY. Tenant ERP D1, not the platform policy D1.
-- Main baseline f5c65735d424364ddb1b64a5493ff7d29c411275.
-- Additive, no backfill, ALTER, DROP, DELETE or activation.
-- Server derives tenant from installationTenant(env), never request input.
CREATE TABLE IF NOT EXISTS ai_command_settings (
 tenant_id TEXT PRIMARY KEY NOT NULL CHECK(length(trim(tenant_id))>0),
 enabled INTEGER NOT NULL DEFAULT 0 CHECK(enabled IN(0,1)),
 control_level INTEGER NOT NULL DEFAULT 1 CHECK(control_level IN(1,2,3)),
 provider_dispatch_enabled INTEGER NOT NULL DEFAULT 0 CHECK(provider_dispatch_enabled IN(0,1)),
 allow_paid INTEGER NOT NULL DEFAULT 0 CHECK(allow_paid IN(0,1)),
 accept_global_solutions INTEGER NOT NULL DEFAULT 0 CHECK(accept_global_solutions IN(0,1)),
 smart_noc_sync_enabled INTEGER NOT NULL DEFAULT 0 CHECK(smart_noc_sync_enabled IN(0,1)),
 field_guide_enabled INTEGER NOT NULL DEFAULT 0 CHECK(field_guide_enabled IN(0,1)),
 quota_warn_percent INTEGER NOT NULL DEFAULT 80 CHECK(quota_warn_percent BETWEEN 1 AND 99),
 updated_actor_ref TEXT NOT NULL DEFAULT 'system:unattributed',
 revision INTEGER NOT NULL DEFAULT 1 CHECK(revision>0),
 updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
-- Config metadata only: no plaintext key, token, password or raw request.
CREATE TABLE IF NOT EXISTS ai_provider_configs (
 tenant_id TEXT NOT NULL REFERENCES ai_command_settings(tenant_id),
 provider_id TEXT NOT NULL CHECK(length(trim(provider_id))>0),
 display_name TEXT NOT NULL CHECK(length(trim(display_name)) BETWEEN 1 AND 120),
 tier INTEGER NOT NULL CHECK(tier BETWEEN 1 AND 4),
 adapter_kind TEXT NOT NULL CHECK(adapter_kind IN('LOCAL_RULES','CLOUDFLARE_WORKERS_AI','GITHUB_COPILOT_SDK','GEMINI','OPENAI','ANTHROPIC','DEEPSEEK','GROQ','OPENROUTER','OPENAI_COMPATIBLE','GOOGLE_ANTIGRAVITY','CUSTOM_HTTPS')),
 priority INTEGER NOT NULL CHECK(typeof(priority)='integer' AND priority>0),
 enabled INTEGER NOT NULL DEFAULT 0 CHECK(enabled IN(0,1)),
 billing_mode TEXT NOT NULL DEFAULT 'UNKNOWN' CHECK(billing_mode IN('LOCAL_ZERO_EXTERNAL_COST','FREE_ONLY','PAID_ALLOWED','UNKNOWN')),
 model_ref TEXT CHECK(model_ref IS NULL OR length(trim(model_ref)) BETWEEN 1 AND 180),
 approved_endpoint_ref TEXT CHECK(approved_endpoint_ref IS NULL OR length(trim(approved_endpoint_ref)) BETWEEN 1 AND 180),
 endpoint_url TEXT CHECK(endpoint_url IS NULL OR (length(endpoint_url)<=500 AND endpoint_url LIKE 'https://%')),
 allowed_capabilities_json TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(allowed_capabilities_json) AND json_type(allowed_capabilities_json)='array'),
 quota_scope_ref TEXT CHECK(quota_scope_ref IS NULL OR length(trim(quota_scope_ref)) BETWEEN 1 AND 180),
 -- opaque reference to separately verified account/project/credential scope, not a key
 verification_state TEXT NOT NULL DEFAULT 'UNVERIFIED' CHECK(verification_state IN('UNVERIFIED','VERIFIED','REVOKED','UNAVAILABLE')),
 verified_at_ms INTEGER,
 retired_at TEXT,
 updated_actor_ref TEXT NOT NULL DEFAULT 'system:unattributed',
 revision INTEGER NOT NULL DEFAULT 1 CHECK(revision>0),
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 PRIMARY KEY(tenant_id,provider_id),
 CHECK((tier=1 AND adapter_kind='LOCAL_RULES' AND billing_mode='LOCAL_ZERO_EXTERNAL_COST' AND approved_endpoint_ref IS NULL AND endpoint_url IS NULL) OR
       (tier=2 AND adapter_kind='CLOUDFLARE_WORKERS_AI' AND billing_mode<>'LOCAL_ZERO_EXTERNAL_COST') OR
       (tier=3 AND adapter_kind='GITHUB_COPILOT_SDK' AND billing_mode<>'LOCAL_ZERO_EXTERNAL_COST') OR
       (tier=4 AND adapter_kind IN('GEMINI','OPENAI','ANTHROPIC','DEEPSEEK','GROQ','OPENROUTER','OPENAI_COMPATIBLE','GOOGLE_ANTIGRAVITY','CUSTOM_HTTPS') AND billing_mode<>'LOCAL_ZERO_EXTERNAL_COST')),
 CHECK(verification_state<>'VERIFIED' OR (verified_at_ms IS NOT NULL AND (adapter_kind='LOCAL_RULES' OR (quota_scope_ref IS NOT NULL AND model_ref IS NOT NULL)))),
 CHECK(adapter_kind NOT IN('CUSTOM_HTTPS','OPENAI_COMPATIBLE') OR approved_endpoint_ref IS NOT NULL OR endpoint_url IS NOT NULL),
 CHECK(retired_at IS NULL OR enabled=0)
);
-- Multiple keys for the same upstream quota identity rotate as credentials,
-- not as independent fallback capacity. A future shared-account budget must be explicit.
CREATE UNIQUE INDEX IF NOT EXISTS ai_provider_quota_identity_active ON ai_provider_configs(tenant_id,quota_scope_ref) WHERE retired_at IS NULL AND quota_scope_ref IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS ai_provider_priority_active ON ai_provider_configs(tenant_id,priority) WHERE retired_at IS NULL;
-- Reuse hkdf-v1 / AES-GCM scoped envelope shape. AAD must bind tenant,
-- provider ID, adapter, endpoint revision and credential version; no GET reveal.
CREATE TABLE IF NOT EXISTS ai_provider_credentials (
 tenant_id TEXT NOT NULL,
 provider_id TEXT NOT NULL,
 credential_version INTEGER NOT NULL CHECK(credential_version>0),
 encrypted_credentials TEXT NOT NULL CHECK(encrypted_credentials LIKE 'hkdf-v1:%' AND length(encrypted_credentials)<=131072),
 encryption_iv TEXT NOT NULL CHECK(length(encryption_iv)=24 AND encryption_iv NOT GLOB '*[^0-9a-f]*'),
 key_version TEXT NOT NULL,
 scope_digest TEXT NOT NULL CHECK(length(scope_digest)=64 AND scope_digest NOT GLOB '*[^0-9a-f]*'),
 enabled INTEGER NOT NULL DEFAULT 0 CHECK(enabled IN(0,1)),
 revoked_at TEXT,
 stored_actor_ref TEXT NOT NULL DEFAULT 'system:unattributed',
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 PRIMARY KEY(tenant_id,provider_id,credential_version),
 FOREIGN KEY(tenant_id,provider_id) REFERENCES ai_provider_configs(tenant_id,provider_id),
 CHECK(revoked_at IS NULL OR enabled=0)
);
CREATE UNIQUE INDEX IF NOT EXISTS ai_one_provider_credential ON ai_provider_credentials(tenant_id,provider_id) WHERE enabled=1 AND revoked_at IS NULL;
-- Window is provider/metric specific; no invented free quotas. Local cap must
-- be configured independently of any external reported quota.
CREATE TABLE IF NOT EXISTS ai_provider_quota_windows (
 tenant_id TEXT NOT NULL,
 provider_id TEXT NOT NULL,
 metric TEXT NOT NULL CHECK(metric IN('REQUEST','INPUT_TOKEN','OUTPUT_TOKEN','NEURON','USD_MICROS','LOCAL_REQUEST')),
 window_start_ms INTEGER NOT NULL CHECK(typeof(window_start_ms)='integer' AND window_start_ms>=0),
 window_end_ms INTEGER NOT NULL CHECK(typeof(window_end_ms)='integer' AND window_end_ms>window_start_ms),
 local_cap INTEGER NOT NULL CHECK(typeof(local_cap)='integer' AND local_cap BETWEEN 0 AND 9007199254740991),
 local_used INTEGER NOT NULL DEFAULT 0 CHECK(typeof(local_used)='integer' AND local_used>=0),
 reserved_units INTEGER NOT NULL DEFAULT 0 CHECK(typeof(reserved_units)='integer' AND reserved_units>=0),
 provider_limit INTEGER CHECK(provider_limit IS NULL OR (typeof(provider_limit)='integer' AND provider_limit>=0)),
 provider_used INTEGER CHECK(provider_used IS NULL OR (typeof(provider_used)='integer' AND provider_used>=0)),
 meter_state TEXT NOT NULL DEFAULT 'UNKNOWN' CHECK(meter_state IN('UNKNOWN','LOCAL_ONLY','PROVIDER_VERIFIED','STALE','EXHAUSTED')),
 provider_observed_at_ms INTEGER,
 evidence_ref TEXT,
 PRIMARY KEY(tenant_id,provider_id,metric,window_start_ms),
 FOREIGN KEY(tenant_id,provider_id) REFERENCES ai_provider_configs(tenant_id,provider_id),
 CHECK(meter_state<>'PROVIDER_VERIFIED' OR (provider_limit IS NOT NULL AND provider_used IS NOT NULL AND provider_observed_at_ms IS NOT NULL AND length(trim(coalesce(evidence_ref,'')))>0))
);
-- Immutable task identity; operational audit is separate. This is not a shell,
-- code deployment or device-write queue.
CREATE TABLE IF NOT EXISTS ai_execution_requests (
 tenant_id TEXT NOT NULL REFERENCES ai_command_settings(tenant_id),
 request_id TEXT NOT NULL,
 actor_ref TEXT NOT NULL,
 scope_digest TEXT NOT NULL CHECK(length(scope_digest)=64 AND scope_digest NOT GLOB '*[^0-9a-f]*'),
 input_digest TEXT NOT NULL CHECK(length(input_digest)=64 AND input_digest NOT GLOB '*[^0-9a-f]*'),
 task_kind TEXT NOT NULL CHECK(task_kind IN('READ_DIAGNOSTIC','DRAFT_SUPPORT','DRAFT_OUTAGE','DRAFT_GUIDE','INTERNAL_TAG','LOCAL_DIGEST')),
 control_level INTEGER NOT NULL CHECK(control_level IN(1,2,3)),
 state TEXT NOT NULL DEFAULT 'QUEUED' CHECK(state IN('QUEUED','RUNNING','REVIEW_REQUIRED','SUCCEEDED','FAILED','CANCELLED','UNKNOWN')),
 config_revision INTEGER NOT NULL CHECK(config_revision>0),
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 PRIMARY KEY(tenant_id,request_id),
 CHECK(task_kind NOT IN('INTERNAL_TAG','LOCAL_DIGEST') OR control_level IN(2,3))
);
CREATE TRIGGER IF NOT EXISTS ai_task_identity_guard BEFORE UPDATE ON ai_execution_requests
WHEN NEW.tenant_id<>OLD.tenant_id OR NEW.request_id<>OLD.request_id OR NEW.actor_ref<>OLD.actor_ref OR NEW.scope_digest<>OLD.scope_digest OR NEW.input_digest<>OLD.input_digest OR NEW.task_kind<>OLD.task_kind OR NEW.control_level<>OLD.control_level OR NEW.config_revision<>OLD.config_revision
BEGIN SELECT RAISE(ABORT,'AI task identity immutable'); END;
CREATE TABLE IF NOT EXISTS ai_execution_attempts (
 tenant_id TEXT NOT NULL,
 request_id TEXT NOT NULL,
 attempt_no INTEGER NOT NULL CHECK(attempt_no>0),
 provider_id TEXT NOT NULL,
 provider_revision INTEGER NOT NULL CHECK(provider_revision>0),
 state TEXT NOT NULL DEFAULT 'RESERVED' CHECK(state IN('RESERVED','SENT','REJECTED_BEFORE_SEND','DEFINITE_REJECTED','COMPLETED','UNKNOWN')),
 receipt_ref TEXT,
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 PRIMARY KEY(tenant_id,request_id,attempt_no),
 UNIQUE(tenant_id,request_id,attempt_no,provider_id),
 FOREIGN KEY(tenant_id,request_id) REFERENCES ai_execution_requests(tenant_id,request_id),
 FOREIGN KEY(tenant_id,provider_id) REFERENCES ai_provider_configs(tenant_id,provider_id)
);
-- At most one unsettled/unknown call for each logical task; ambiguity holds.
CREATE UNIQUE INDEX IF NOT EXISTS ai_attempt_single_inflight ON ai_execution_attempts(tenant_id,request_id) WHERE state IN('RESERVED','SENT','UNKNOWN');
CREATE TRIGGER IF NOT EXISTS ai_attempt_insert_guard BEFORE INSERT ON ai_execution_attempts
WHEN NEW.state<>'RESERVED' OR NOT EXISTS(SELECT 1 FROM ai_execution_requests r WHERE r.tenant_id=NEW.tenant_id AND r.request_id=NEW.request_id AND r.state IN('QUEUED','RUNNING'))
 OR EXISTS(SELECT 1 FROM ai_execution_attempts a WHERE a.tenant_id=NEW.tenant_id AND a.request_id=NEW.request_id AND a.state='COMPLETED')
 OR NEW.attempt_no<>(SELECT coalesce(max(a.attempt_no),0)+1 FROM ai_execution_attempts a WHERE a.tenant_id=NEW.tenant_id AND a.request_id=NEW.request_id)
BEGIN SELECT RAISE(ABORT,'AI attempt already handled or out of sequence'); END;
CREATE TABLE IF NOT EXISTS ai_quota_reservations (
 tenant_id TEXT NOT NULL,
 request_id TEXT NOT NULL,
 attempt_no INTEGER NOT NULL,
 provider_id TEXT NOT NULL,
 metric TEXT NOT NULL,
 window_start_ms INTEGER NOT NULL,
 held_units INTEGER NOT NULL CHECK(typeof(held_units)='integer' AND held_units BETWEEN 1 AND 9007199254740991),
 actual_units INTEGER CHECK(actual_units IS NULL OR (typeof(actual_units)='integer' AND actual_units>=0)),
 state TEXT NOT NULL DEFAULT 'HELD' CHECK(state IN('HELD','SENT','UNCERTAIN','SETTLED','VOID')),
 receipt_ref TEXT,
 PRIMARY KEY(tenant_id,request_id,attempt_no,metric,window_start_ms),
 FOREIGN KEY(tenant_id,request_id,attempt_no,provider_id) REFERENCES ai_execution_attempts(tenant_id,request_id,attempt_no,provider_id),
 FOREIGN KEY(tenant_id,provider_id,metric,window_start_ms) REFERENCES ai_provider_quota_windows(tenant_id,provider_id,metric,window_start_ms),
 CHECK((state='SETTLED' AND actual_units IS NOT NULL AND length(trim(coalesce(receipt_ref,'')))>0) OR (state<>'SETTLED' AND actual_units IS NULL)),
 CHECK(state<>'VOID' OR length(trim(coalesce(receipt_ref,'')))>0)
);
-- All reservations for one call inserted in one D1 batch or none.
CREATE TRIGGER IF NOT EXISTS ai_quota_admission_guard BEFORE INSERT ON ai_quota_reservations
WHEN NEW.state<>'HELD' OR NOT EXISTS(
 SELECT 1 FROM ai_provider_quota_windows w JOIN ai_provider_configs p USING(tenant_id,provider_id)
 JOIN ai_command_settings s USING(tenant_id)
 JOIN ai_execution_attempts a ON a.tenant_id=w.tenant_id AND a.provider_id=w.provider_id AND a.request_id=NEW.request_id AND a.attempt_no=NEW.attempt_no
 JOIN ai_execution_requests r ON r.tenant_id=a.tenant_id AND r.request_id=a.request_id
 WHERE w.tenant_id=NEW.tenant_id AND w.provider_id=NEW.provider_id AND w.metric=NEW.metric AND w.window_start_ms=NEW.window_start_ms
 AND s.enabled=1 AND p.enabled=1 AND p.retired_at IS NULL AND p.verification_state='VERIFIED' AND a.state='RESERVED'
 AND r.config_revision=s.revision AND a.provider_revision=p.revision AND r.control_level=s.control_level AND r.state IN('QUEUED','RUNNING')
 AND w.window_start_ms<=unixepoch('now')*1000 AND w.window_end_ms>unixepoch('now')*1000
 AND (p.adapter_kind='LOCAL_RULES' OR s.provider_dispatch_enabled=1)
 AND (p.billing_mode IN('LOCAL_ZERO_EXTERNAL_COST','FREE_ONLY') OR (p.billing_mode='PAID_ALLOWED' AND s.allow_paid=1))
 AND w.meter_state IN('LOCAL_ONLY','PROVIDER_VERIFIED')
 AND w.local_used+w.reserved_units+NEW.held_units<=w.local_cap
 AND (w.meter_state<>'PROVIDER_VERIFIED' OR max(w.provider_used,w.local_used)+w.reserved_units+NEW.held_units<=w.provider_limit)
)
BEGIN SELECT RAISE(ABORT,'AI quota or admission denied'); END;
CREATE TRIGGER IF NOT EXISTS ai_quota_hold AFTER INSERT ON ai_quota_reservations
BEGIN UPDATE ai_provider_quota_windows SET reserved_units=reserved_units+NEW.held_units
 WHERE tenant_id=NEW.tenant_id AND provider_id=NEW.provider_id AND metric=NEW.metric AND window_start_ms=NEW.window_start_ms; END;
CREATE TRIGGER IF NOT EXISTS ai_quota_transition BEFORE UPDATE ON ai_quota_reservations
WHEN NEW.tenant_id<>OLD.tenant_id OR NEW.request_id<>OLD.request_id OR NEW.attempt_no<>OLD.attempt_no OR NEW.provider_id<>OLD.provider_id OR NEW.metric<>OLD.metric OR NEW.window_start_ms<>OLD.window_start_ms OR NEW.held_units<>OLD.held_units
 OR NOT ((OLD.state='HELD' AND NEW.state IN('SENT','VOID')) OR (OLD.state='SENT' AND NEW.state IN('UNCERTAIN','SETTLED','VOID')) OR (OLD.state='UNCERTAIN' AND NEW.state IN('SETTLED','VOID')))
BEGIN SELECT RAISE(ABORT,'Invalid quota receipt transition'); END;
CREATE TRIGGER IF NOT EXISTS ai_quota_release AFTER UPDATE OF state ON ai_quota_reservations
WHEN NEW.state IN('SETTLED','VOID')
BEGIN UPDATE ai_provider_quota_windows SET reserved_units=reserved_units-NEW.held_units,
 local_used=local_used+coalesce(NEW.actual_units,0)
 WHERE tenant_id=NEW.tenant_id AND provider_id=NEW.provider_id AND metric=NEW.metric AND window_start_ms=NEW.window_start_ms; END;
CREATE TRIGGER IF NOT EXISTS ai_quota_keep_history BEFORE DELETE ON ai_quota_reservations
BEGIN SELECT RAISE(ABORT,'Quota history retained'); END;
-- A provider attempt cannot send before the local quota reservation is recorded.
-- Actual provider freshness/evidence is checked by the trusted adapter before send.
CREATE TRIGGER IF NOT EXISTS ai_attempt_transition BEFORE UPDATE ON ai_execution_attempts
WHEN NEW.tenant_id<>OLD.tenant_id OR NEW.request_id<>OLD.request_id OR NEW.attempt_no<>OLD.attempt_no OR NEW.provider_id<>OLD.provider_id OR NEW.provider_revision<>OLD.provider_revision
 OR NOT ((OLD.state='RESERVED' AND NEW.state IN('SENT','REJECTED_BEFORE_SEND')) OR (OLD.state='SENT' AND NEW.state IN('DEFINITE_REJECTED','COMPLETED','UNKNOWN')) OR (OLD.state='UNKNOWN' AND NEW.state IN('COMPLETED','DEFINITE_REJECTED')))
 OR (NEW.state IN('DEFINITE_REJECTED','COMPLETED') AND length(trim(coalesce(NEW.receipt_ref,'')))=0)
BEGIN SELECT RAISE(ABORT,'Invalid AI attempt transition'); END;
CREATE TRIGGER IF NOT EXISTS ai_attempt_send_guard BEFORE UPDATE OF state ON ai_execution_attempts WHEN NEW.state='SENT'
AND NOT EXISTS(
 SELECT 1 FROM ai_provider_configs p JOIN ai_command_settings s USING(tenant_id)
 JOIN ai_execution_requests r ON r.tenant_id=p.tenant_id AND r.request_id=NEW.request_id
 WHERE p.tenant_id=NEW.tenant_id AND p.provider_id=NEW.provider_id AND p.enabled=1 AND p.retired_at IS NULL AND p.verification_state='VERIFIED'
 AND s.enabled=1 AND r.config_revision=s.revision AND r.control_level=s.control_level AND NEW.provider_revision=p.revision
 AND r.state IN('QUEUED','RUNNING') AND (p.adapter_kind='LOCAL_RULES' OR s.provider_dispatch_enabled=1)
 AND EXISTS(SELECT 1 FROM ai_quota_reservations x WHERE x.tenant_id=NEW.tenant_id AND x.request_id=NEW.request_id AND x.attempt_no=NEW.attempt_no AND x.provider_id=NEW.provider_id AND x.state='HELD')
 AND (p.billing_mode IN('LOCAL_ZERO_EXTERNAL_COST','FREE_ONLY') OR (p.billing_mode='PAID_ALLOWED' AND s.allow_paid=1 AND EXISTS(SELECT 1 FROM ai_quota_reservations x WHERE x.tenant_id=NEW.tenant_id AND x.request_id=NEW.request_id AND x.attempt_no=NEW.attempt_no AND x.provider_id=NEW.provider_id AND x.metric='USD_MICROS' AND x.state='HELD')))
)
BEGIN SELECT RAISE(ABORT,'AI send not admitted'); END;
-- Approval is explicit, short-lived, and binds immutable task scope/plan and
-- configuration revision. No credential or raw owner contact in row.
CREATE TABLE IF NOT EXISTS ai_approval_requests (
 tenant_id TEXT NOT NULL,
 approval_id TEXT NOT NULL,
 request_id TEXT NOT NULL,
 plan_digest TEXT NOT NULL CHECK(length(plan_digest)=64 AND plan_digest NOT GLOB '*[^0-9a-f]*'),
 scope_digest TEXT NOT NULL CHECK(length(scope_digest)=64 AND scope_digest NOT GLOB '*[^0-9a-f]*'),
 config_revision INTEGER NOT NULL CHECK(config_revision>0),
 requested_by TEXT NOT NULL,
 state TEXT NOT NULL DEFAULT 'PENDING' CHECK(state IN('PENDING','APPROVED','REJECTED','EXPIRED','CONSUMED')),
 expires_at_ms INTEGER NOT NULL CHECK(expires_at_ms>0),
 decided_by TEXT,
 decided_at_ms INTEGER,
 PRIMARY KEY(tenant_id,approval_id),
 FOREIGN KEY(tenant_id,request_id) REFERENCES ai_execution_requests(tenant_id,request_id),
 CHECK(state NOT IN('APPROVED','REJECTED','CONSUMED') OR (decided_by IS NOT NULL AND decided_at_ms IS NOT NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS ai_one_approval_open ON ai_approval_requests(tenant_id,request_id) WHERE state IN('PENDING','APPROVED');
CREATE TRIGGER IF NOT EXISTS ai_approval_insert_guard BEFORE INSERT ON ai_approval_requests
WHEN NEW.state<>'PENDING' OR NEW.expires_at_ms<=unixepoch('now')*1000 OR NOT EXISTS(
 SELECT 1 FROM ai_execution_requests r JOIN ai_command_settings s USING(tenant_id)
 WHERE r.tenant_id=NEW.tenant_id AND r.request_id=NEW.request_id AND r.scope_digest=NEW.scope_digest AND r.config_revision=NEW.config_revision
 AND r.control_level=2 AND s.enabled=1 AND s.control_level=2 AND s.revision=NEW.config_revision AND r.state='REVIEW_REQUIRED')
BEGIN SELECT RAISE(ABORT,'Approval does not match current task scope'); END;
CREATE TRIGGER IF NOT EXISTS ai_approval_transition BEFORE UPDATE ON ai_approval_requests
WHEN NEW.tenant_id<>OLD.tenant_id OR NEW.approval_id<>OLD.approval_id OR NEW.request_id<>OLD.request_id OR NEW.scope_digest<>OLD.scope_digest OR NEW.plan_digest<>OLD.plan_digest OR NEW.config_revision<>OLD.config_revision OR NEW.requested_by<>OLD.requested_by OR NEW.expires_at_ms<>OLD.expires_at_ms
 OR NOT ((OLD.state='PENDING' AND NEW.state IN('APPROVED','REJECTED','EXPIRED')) OR (OLD.state='APPROVED' AND NEW.state IN('CONSUMED','EXPIRED') AND NEW.decided_by IS OLD.decided_by AND NEW.decided_at_ms IS OLD.decided_at_ms))
BEGIN SELECT RAISE(ABORT,'Invalid approval transition'); END;
-- Internal safe effects only. A tenant administrator enables Level 3;
-- Level 2 requires a fresh exact approval, consumed with the receipt in one batch.
-- The application must recheck actor and scope before this atomic transaction.
CREATE TABLE IF NOT EXISTS ai_safe_action_receipts (
 tenant_id TEXT NOT NULL,
 request_id TEXT NOT NULL,
 effect_kind TEXT NOT NULL CHECK(effect_kind IN('INTERNAL_TAG','LOCAL_DIGEST')),
 approval_id TEXT,
 plan_digest TEXT NOT NULL CHECK(length(plan_digest)=64 AND plan_digest NOT GLOB '*[^0-9a-f]*'),
 effect_ref TEXT NOT NULL,
 applied_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 PRIMARY KEY(tenant_id,request_id,effect_kind),
 FOREIGN KEY(tenant_id,request_id) REFERENCES ai_execution_requests(tenant_id,request_id),
 FOREIGN KEY(tenant_id,approval_id) REFERENCES ai_approval_requests(tenant_id,approval_id)
);
CREATE TRIGGER IF NOT EXISTS ai_safe_effect_admission BEFORE INSERT ON ai_safe_action_receipts
WHEN NOT EXISTS(
 SELECT 1 FROM ai_command_settings s JOIN ai_execution_requests r USING(tenant_id)
 WHERE r.tenant_id=NEW.tenant_id AND r.request_id=NEW.request_id AND s.enabled=1
 AND r.config_revision=s.revision AND r.control_level=s.control_level AND r.task_kind=NEW.effect_kind AND r.state IN('RUNNING','REVIEW_REQUIRED')
 AND ((s.control_level=3 AND NEW.approval_id IS NULL) OR (s.control_level=2 AND EXISTS(
 SELECT 1 FROM ai_approval_requests a WHERE a.tenant_id=r.tenant_id AND a.approval_id=NEW.approval_id AND a.request_id=r.request_id
 AND a.plan_digest=NEW.plan_digest AND a.scope_digest=r.scope_digest AND a.config_revision=s.revision AND a.state='APPROVED' AND a.expires_at_ms>unixepoch('now')*1000)))
)
BEGIN SELECT RAISE(ABORT,'AI safe effect not authorized'); END;
CREATE TRIGGER IF NOT EXISTS ai_safe_effect_consume AFTER INSERT ON ai_safe_action_receipts WHEN NEW.approval_id IS NOT NULL
BEGIN UPDATE ai_approval_requests SET state='CONSUMED' WHERE tenant_id=NEW.tenant_id AND approval_id=NEW.approval_id AND state='APPROVED'; END;
CREATE TRIGGER IF NOT EXISTS ai_safe_effect_immutable_update BEFORE UPDATE ON ai_safe_action_receipts BEGIN SELECT RAISE(ABORT,'AI receipt immutable'); END;
CREATE TRIGGER IF NOT EXISTS ai_safe_effect_immutable_delete BEFORE DELETE ON ai_safe_action_receipts BEGIN SELECT RAISE(ABORT,'AI receipt immutable'); END;
-- Learned rules are reviewed versions, not self-writing executable instructions.
CREATE TABLE IF NOT EXISTS ai_learned_solutions (
 tenant_id TEXT NOT NULL REFERENCES ai_command_settings(tenant_id),
 solution_id TEXT NOT NULL,
 version INTEGER NOT NULL CHECK(version>0),
 origin TEXT NOT NULL CHECK(origin IN('TENANT','VERIFIED_GLOBAL')),
 global_ref TEXT,
 global_version INTEGER,
 category TEXT NOT NULL,
 hardware_profile_ref TEXT,
 scope_kind TEXT NOT NULL DEFAULT 'TENANT' CHECK(scope_kind IN('TENANT','BRANCH','POP')),
 scope_ref TEXT,
 title_bn TEXT NOT NULL, title_en TEXT NOT NULL,
 guidance_bn TEXT NOT NULL, guidance_en TEXT NOT NULL,
 content_digest TEXT NOT NULL CHECK(length(content_digest)=64 AND content_digest NOT GLOB '*[^0-9a-f]*'),
 status TEXT NOT NULL DEFAULT 'DRAFT' CHECK(status IN('DRAFT','APPROVED','RETIRED')),
 approved_by TEXT,
 approved_at TEXT,
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 PRIMARY KEY(tenant_id,solution_id,version),
 CHECK((scope_kind='TENANT' AND scope_ref IS NULL) OR (scope_kind<>'TENANT' AND length(trim(coalesce(scope_ref,'')))>0)),
 CHECK((origin='TENANT' AND global_ref IS NULL AND global_version IS NULL) OR (origin='VERIFIED_GLOBAL' AND global_ref IS NOT NULL AND global_version IS NOT NULL AND global_version>0)),
 CHECK(status<>'APPROVED' OR (approved_by IS NOT NULL AND approved_at IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS ai_solutions_lookup ON ai_learned_solutions(tenant_id,status,scope_kind,scope_ref,category);
CREATE TRIGGER IF NOT EXISTS ai_solution_version_guard BEFORE UPDATE ON ai_learned_solutions
WHEN NEW.tenant_id<>OLD.tenant_id OR NEW.solution_id<>OLD.solution_id OR NEW.version<>OLD.version OR
 (OLD.status<>'DRAFT' AND (NEW.origin IS NOT OLD.origin OR NEW.global_ref IS NOT OLD.global_ref OR NEW.global_version IS NOT OLD.global_version OR NEW.scope_kind<>OLD.scope_kind OR NEW.scope_ref IS NOT OLD.scope_ref OR NEW.category<>OLD.category OR NEW.hardware_profile_ref IS NOT OLD.hardware_profile_ref OR NEW.title_bn<>OLD.title_bn OR NEW.title_en<>OLD.title_en OR NEW.guidance_bn<>OLD.guidance_bn OR NEW.guidance_en<>OLD.guidance_en OR NEW.content_digest<>OLD.content_digest OR NEW.approved_by IS NOT OLD.approved_by OR NEW.approved_at IS NOT OLD.approved_at))
 OR (OLD.status='RETIRED' AND NEW.status<>'RETIRED') OR (OLD.status='APPROVED' AND NEW.status NOT IN('APPROVED','RETIRED'))
BEGIN SELECT RAISE(ABORT,'Approved solution versions are immutable'); END;
-- No raw prompts, headers, PII, secrets or customer logs; redacted summaries only.
CREATE TABLE IF NOT EXISTS ai_execution_logs (
 tenant_id TEXT NOT NULL,
 request_id TEXT NOT NULL,
 event_no INTEGER NOT NULL CHECK(event_no>0),
 attempt_no INTEGER,
 provider_id TEXT,
 event_type TEXT NOT NULL CHECK(event_type IN('ADMISSION','ATTEMPT','FALLBACK','RESULT','APPROVAL','ALERT','ERROR','RECONCILIATION')),
 status TEXT NOT NULL,
 reason_code TEXT,
 root_cause_bn TEXT,
 root_cause_en TEXT,
 suggestion_bn TEXT,
 suggestion_en TEXT,
 input_tokens INTEGER CHECK(input_tokens IS NULL OR input_tokens>=0),
 output_tokens INTEGER CHECK(output_tokens IS NULL OR output_tokens>=0),
 cost_usd_micros INTEGER CHECK(cost_usd_micros IS NULL OR cost_usd_micros>=0),
 cost_evidence TEXT CHECK(cost_evidence IS NULL OR cost_evidence IN('LOCAL_ZERO_EXTERNAL_COST','ESTIMATED','PROVIDER_VERIFIED')),
 evidence_ref TEXT,
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 PRIMARY KEY(tenant_id,request_id,event_no),
 FOREIGN KEY(tenant_id,request_id) REFERENCES ai_execution_requests(tenant_id,request_id),
 FOREIGN KEY(tenant_id,request_id,attempt_no,provider_id) REFERENCES ai_execution_attempts(tenant_id,request_id,attempt_no,provider_id),
 CHECK((attempt_no IS NULL AND provider_id IS NULL) OR (attempt_no IS NOT NULL AND provider_id IS NOT NULL)),
 CHECK((cost_usd_micros IS NULL AND cost_evidence IS NULL) OR (cost_usd_micros IS NOT NULL AND cost_evidence IS NOT NULL)),
 CHECK(cost_evidence<>'LOCAL_ZERO_EXTERNAL_COST' OR cost_usd_micros=0)
);
CREATE INDEX IF NOT EXISTS ai_logs_recent ON ai_execution_logs(tenant_id,created_at DESC);
CREATE TRIGGER IF NOT EXISTS ai_execution_logs_immutable_update BEFORE UPDATE ON ai_execution_logs BEGIN SELECT RAISE(ABORT,'AI history is append-only'); END;
CREATE TRIGGER IF NOT EXISTS ai_execution_logs_immutable_delete BEFORE DELETE ON ai_execution_logs BEGIN SELECT RAISE(ABORT,'AI history is append-only'); END;
-- Alerts OFF unless owner configures a verified tenant channel. Store only
-- authorized staff recipient reference; transport resolves address server-side.
CREATE TABLE IF NOT EXISTS ai_alert_settings (
 tenant_id TEXT NOT NULL REFERENCES ai_command_settings(tenant_id),
 channel TEXT NOT NULL CHECK(channel IN('EMAIL','WHATSAPP')),
 enabled INTEGER NOT NULL DEFAULT 0 CHECK(enabled IN(0,1)),
 gateway_ref TEXT,
 recipient_staff_ref TEXT,
 consent_ref TEXT,
 PRIMARY KEY(tenant_id,channel),
 CHECK(enabled=0 OR (gateway_ref IS NOT NULL AND recipient_staff_ref IS NOT NULL AND consent_ref IS NOT NULL))
);
CREATE TABLE IF NOT EXISTS ai_alert_outbox (
 tenant_id TEXT NOT NULL,
 alert_id TEXT NOT NULL,
 channel TEXT NOT NULL,
 trigger_key TEXT NOT NULL,
 dedupe_key TEXT NOT NULL,
 request_id TEXT,
 state TEXT NOT NULL DEFAULT 'DRAFT' CHECK(state IN('DRAFT','QUEUED','SENDING','SENT','DEFINITE_REJECTED','UNKNOWN','CANCELLED')),
 receipt_ref TEXT,
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 PRIMARY KEY(tenant_id,alert_id),
 UNIQUE(tenant_id,channel,dedupe_key),
 FOREIGN KEY(tenant_id,channel) REFERENCES ai_alert_settings(tenant_id,channel),
 FOREIGN KEY(tenant_id,request_id) REFERENCES ai_execution_requests(tenant_id,request_id)
);
-- No values or secrets in guidance. Suggestions may reference an authorized
-- existing profile identifier; a click fills the field but never saves.
CREATE TABLE IF NOT EXISTS ai_field_guide_profiles (
 tenant_id TEXT NOT NULL REFERENCES ai_command_settings(tenant_id),
 field_key TEXT NOT NULL,
 version INTEGER NOT NULL CHECK(version>0),
 hint_bn TEXT NOT NULL,
 hint_en TEXT NOT NULL,
 preset_ref TEXT,
 enabled INTEGER NOT NULL DEFAULT 0 CHECK(enabled IN(0,1)),
 approved_by TEXT,
 PRIMARY KEY(tenant_id,field_key,version),
 CHECK(enabled=0 OR approved_by IS NOT NULL)
);

-- Separate code hosting capability, never exposed to an AI model or NOC staff.
-- Merely storing encrypted credentials cannot enable PR creation/deployment.
CREATE TABLE IF NOT EXISTS ai_release_connections (
 tenant_id TEXT PRIMARY KEY NOT NULL REFERENCES ai_command_settings(tenant_id),
 repository TEXT NOT NULL CHECK(length(trim(repository)) BETWEEN 3 AND 200),
 base_branch TEXT NOT NULL CHECK(length(trim(base_branch)) BETWEEN 1 AND 150),
 enabled INTEGER NOT NULL DEFAULT 0 CHECK(enabled IN(0,1)),
 verification_state TEXT NOT NULL DEFAULT 'UNVERIFIED' CHECK(verification_state IN('UNVERIFIED','VERIFIED','REVOKED')),
 revision INTEGER NOT NULL DEFAULT 1 CHECK(revision>0),
 updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 CHECK(enabled=0 OR verification_state='VERIFIED')
);
CREATE TABLE IF NOT EXISTS ai_release_credentials (
 tenant_id TEXT NOT NULL REFERENCES ai_release_connections(tenant_id),
 credential_version TEXT NOT NULL,
 connection_revision INTEGER NOT NULL CHECK(connection_revision>0),
 encrypted_credentials TEXT NOT NULL CHECK(encrypted_credentials LIKE 'hkdf-v1:%' AND length(encrypted_credentials)<=131072),
 encryption_iv TEXT NOT NULL CHECK(length(encryption_iv)=24 AND encryption_iv NOT GLOB '*[^0-9a-f]*'),
 key_version TEXT NOT NULL,
 enabled INTEGER NOT NULL DEFAULT 0 CHECK(enabled IN(0,1)),
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 PRIMARY KEY(tenant_id,credential_version)
);
CREATE UNIQUE INDEX IF NOT EXISTS ai_release_one_credential ON ai_release_credentials(tenant_id) WHERE enabled=1;
-- Only sanitized release intent/receipt metadata. No production repo mutation,
-- branch-protection bypass, shell permission or deploy credential in this ledger.
CREATE TABLE IF NOT EXISTS ai_release_drafts (
 tenant_id TEXT NOT NULL REFERENCES ai_release_connections(tenant_id),
 draft_id TEXT NOT NULL,
 repository TEXT NOT NULL,
 base_branch TEXT NOT NULL,
 connection_revision INTEGER NOT NULL CHECK(connection_revision>0),
 actor_ref TEXT NOT NULL,
 intent_digest TEXT NOT NULL CHECK(length(intent_digest)=64 AND intent_digest NOT GLOB '*[^a-f0-9]*'),
 base_sha TEXT CHECK(base_sha IS NULL OR (length(base_sha)=40 AND base_sha NOT GLOB '*[^a-f0-9]*')),
 patch_digest TEXT CHECK(patch_digest IS NULL OR (length(patch_digest)=64 AND patch_digest NOT GLOB '*[^a-f0-9]*')),
 review_head_sha TEXT CHECK(review_head_sha IS NULL OR (length(review_head_sha)=40 AND review_head_sha NOT GLOB '*[^a-f0-9]*')),
 pr_number INTEGER CHECK(pr_number IS NULL OR pr_number>0),
 status TEXT NOT NULL DEFAULT 'DRAFT' CHECK(status IN('DRAFT','REVIEW_REQUIRED','PR_OPEN','QA_PASS','OWNER_APPROVED','MERGED','LIVE_VERIFIED','BLOCKED','UNKNOWN')),
 evidence_ref TEXT,
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 PRIMARY KEY(tenant_id,draft_id),
 CHECK(status NOT IN('PR_OPEN','QA_PASS','OWNER_APPROVED','MERGED','LIVE_VERIFIED') OR (base_sha IS NOT NULL AND patch_digest IS NOT NULL AND review_head_sha IS NOT NULL AND pr_number IS NOT NULL)),
 CHECK(status NOT IN('QA_PASS','OWNER_APPROVED','MERGED','LIVE_VERIFIED') OR evidence_ref IS NOT NULL)
);
CREATE TABLE IF NOT EXISTS ai_release_config_events (
 tenant_id TEXT NOT NULL REFERENCES ai_release_connections(tenant_id),
 request_id TEXT NOT NULL,
 actor_ref TEXT NOT NULL,
 event_kind TEXT NOT NULL CHECK(event_kind IN('CONFIGURED','CREDENTIAL_STORED','CREDENTIAL_REVOKED')),
 revision INTEGER NOT NULL CHECK(revision>0),
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 PRIMARY KEY(tenant_id,request_id)
);
CREATE TRIGGER IF NOT EXISTS ai_release_config_events_append_update BEFORE UPDATE ON ai_release_config_events BEGIN SELECT RAISE(ABORT,'Release configuration history is append-only'); END;
CREATE TRIGGER IF NOT EXISTS ai_release_config_events_append_delete BEFORE DELETE ON ai_release_config_events BEGIN SELECT RAISE(ABORT,'Release configuration history is append-only'); END;

-- Transactional metadata audit: never copy plaintext/encrypted credential bytes.
CREATE TABLE IF NOT EXISTS ai_config_events (
 tenant_id TEXT NOT NULL REFERENCES ai_command_settings(tenant_id),
 event_id TEXT NOT NULL,
 event_type TEXT NOT NULL CHECK(event_type IN('SETTINGS_CHANGED','PROVIDER_CREATED','PROVIDER_CHANGED','PROVIDER_RETIRED','CREDENTIAL_STORED','QUOTA_CAP_CONFIGURED')),
 actor_ref TEXT NOT NULL,
 provider_id TEXT,
 revision INTEGER NOT NULL,
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 PRIMARY KEY(tenant_id,event_id),
 FOREIGN KEY(tenant_id,provider_id) REFERENCES ai_provider_configs(tenant_id,provider_id)
);
CREATE INDEX IF NOT EXISTS ai_config_events_recent ON ai_config_events(tenant_id,created_at DESC);
CREATE TRIGGER IF NOT EXISTS ai_settings_audit AFTER UPDATE OF revision ON ai_command_settings WHEN NEW.revision<>OLD.revision
BEGIN INSERT INTO ai_config_events(tenant_id,event_id,event_type,actor_ref,revision) VALUES(NEW.tenant_id,lower(hex(randomblob(16))),'SETTINGS_CHANGED',NEW.updated_actor_ref,NEW.revision); END;
CREATE TRIGGER IF NOT EXISTS ai_provider_create_audit AFTER INSERT ON ai_provider_configs
BEGIN INSERT INTO ai_config_events(tenant_id,event_id,event_type,actor_ref,provider_id,revision) VALUES(NEW.tenant_id,lower(hex(randomblob(16))),'PROVIDER_CREATED',NEW.updated_actor_ref,NEW.provider_id,NEW.revision); END;
CREATE TRIGGER IF NOT EXISTS ai_provider_update_audit AFTER UPDATE OF revision ON ai_provider_configs WHEN NEW.revision<>OLD.revision
BEGIN INSERT INTO ai_config_events(tenant_id,event_id,event_type,actor_ref,provider_id,revision) VALUES(NEW.tenant_id,lower(hex(randomblob(16))),CASE WHEN OLD.retired_at IS NULL AND NEW.retired_at IS NOT NULL THEN 'PROVIDER_RETIRED' ELSE 'PROVIDER_CHANGED' END,NEW.updated_actor_ref,NEW.provider_id,NEW.revision); END;
CREATE TRIGGER IF NOT EXISTS ai_credential_store_audit AFTER INSERT ON ai_provider_credentials
BEGIN INSERT INTO ai_config_events(tenant_id,event_id,event_type,actor_ref,provider_id,revision) VALUES(NEW.tenant_id,lower(hex(randomblob(16))),'CREDENTIAL_STORED',NEW.stored_actor_ref,NEW.provider_id,NEW.credential_version); END;
CREATE TRIGGER IF NOT EXISTS ai_config_events_no_update BEFORE UPDATE ON ai_config_events BEGIN SELECT RAISE(ABORT,'AI configuration history append-only'); END;
CREATE TRIGGER IF NOT EXISTS ai_config_events_no_delete BEFORE DELETE ON ai_config_events BEGIN SELECT RAISE(ABORT,'AI configuration history append-only'); END;
