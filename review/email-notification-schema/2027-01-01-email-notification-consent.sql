-- REVIEW ONLY. Additive, empty tables. No live migration approval implied.
-- All future writers must use server-resolved installation and actor identity.
-- OTP/auth security mail is separate from these optional notification domains.
CREATE TABLE IF NOT EXISTS email_notice_policy (
 tenant_id TEXT NOT NULL CHECK(tenant_id='owner_standalone' OR (
   length(tenant_id) BETWEEN 1 AND 63 AND tenant_id NOT GLOB '*[^a-z0-9-]*'
   AND substr(tenant_id,1,1) GLOB '[a-z0-9]' AND substr(tenant_id,-1,1) GLOB '[a-z0-9]')),
 domain TEXT NOT NULL CHECK(domain IN ('billing','client_lifecycle','support','network','hrm','admin_alerts')),
 enabled INTEGER NOT NULL DEFAULT 0 CHECK(enabled IN(0,1)),
 daily_cap INTEGER NOT NULL DEFAULT 10 CHECK(daily_cap BETWEEN 1 AND 40),
 enabled_since_ms INTEGER,
 revision INTEGER NOT NULL DEFAULT 1 CHECK(revision>=1),
 changed_by INTEGER NOT NULL CHECK(changed_by>0),
 changed_at_ms INTEGER NOT NULL DEFAULT (CAST(unixepoch()*1000 AS INTEGER)),
 CHECK((enabled=0 AND enabled_since_ms IS NULL) OR (enabled=1 AND enabled_since_ms IS NOT NULL AND enabled_since_ms>0)),
 PRIMARY KEY(tenant_id,domain)
) WITHOUT ROWID;

CREATE TRIGGER IF NOT EXISTS email_notice_policy_insert_guard BEFORE INSERT ON email_notice_policy
BEGIN
 SELECT CASE WHEN EXISTS(SELECT 1 FROM email_notice_policy p WHERE p.tenant_id=NEW.tenant_id AND p.domain=NEW.domain)
   OR NEW.revision<>1 OR NEW.enabled<>0 OR NEW.changed_at_ms<>CAST(unixepoch()*1000 AS INTEGER)
   THEN RAISE(ABORT,'email notice policy must begin OFF') END;
END;
CREATE TRIGGER IF NOT EXISTS email_notice_policy_update_guard BEFORE UPDATE ON email_notice_policy
BEGIN
 SELECT CASE WHEN NEW.tenant_id IS NOT OLD.tenant_id OR NEW.domain IS NOT OLD.domain
   OR NEW.revision<>OLD.revision+1 OR NEW.changed_at_ms<>CAST(unixepoch()*1000 AS INTEGER)
   OR NEW.changed_at_ms<OLD.changed_at_ms
   OR (OLD.enabled=1 AND NEW.enabled=1 AND NEW.enabled_since_ms IS NOT OLD.enabled_since_ms)
   OR (OLD.enabled=0 AND NEW.enabled=1 AND NEW.enabled_since_ms IS NOT NEW.changed_at_ms)
   THEN RAISE(ABORT,'email notice policy revision or activation invalid') END;
END;
CREATE TRIGGER IF NOT EXISTS email_notice_policy_no_delete BEFORE DELETE ON email_notice_policy
BEGIN SELECT RAISE(ABORT,'disable email notice policy instead'); END;

-- Current contact epoch is not proof of address ownership. A future trusted
-- writer must advance the epoch for every real address change (including
-- changed-away-and-back or removal) atomically with the original contact write.
-- No address epochs or grants are backfilled from legacy customer/staff.email.
CREATE TABLE IF NOT EXISTS email_notice_contact (
 tenant_id TEXT NOT NULL CHECK(tenant_id='owner_standalone' OR (
   length(tenant_id) BETWEEN 1 AND 63 AND tenant_id NOT GLOB '*[^a-z0-9-]*'
   AND substr(tenant_id,1,1) GLOB '[a-z0-9]' AND substr(tenant_id,-1,1) GLOB '[a-z0-9]')),
 recipient_kind TEXT NOT NULL CHECK(recipient_kind IN('customer','staff')),
 recipient_id INTEGER NOT NULL CHECK(recipient_id>0),
 address_epoch INTEGER NOT NULL CHECK(address_epoch>=1),
 address_hmac TEXT CHECK(address_hmac IS NULL OR (length(address_hmac)=64 AND address_hmac NOT GLOB '*[^0-9a-f]*')),
 changed_at_ms INTEGER NOT NULL DEFAULT (CAST(unixepoch()*1000 AS INTEGER)),
 PRIMARY KEY(tenant_id,recipient_kind,recipient_id)
) WITHOUT ROWID;

CREATE TRIGGER IF NOT EXISTS email_notice_contact_insert_guard BEFORE INSERT ON email_notice_contact
BEGIN
 SELECT CASE WHEN EXISTS(SELECT 1 FROM email_notice_contact c WHERE c.tenant_id=NEW.tenant_id
   AND c.recipient_kind=NEW.recipient_kind AND c.recipient_id=NEW.recipient_id)
   OR NEW.address_epoch<>1 OR NEW.changed_at_ms<>CAST(unixepoch()*1000 AS INTEGER)
   THEN RAISE(ABORT,'email contact must begin at epoch one') END;
END;
CREATE TRIGGER IF NOT EXISTS email_notice_contact_update_guard BEFORE UPDATE ON email_notice_contact
BEGIN
 SELECT CASE WHEN NEW.tenant_id IS NOT OLD.tenant_id OR NEW.recipient_kind IS NOT OLD.recipient_kind
   OR NEW.recipient_id IS NOT OLD.recipient_id OR NEW.address_epoch<>OLD.address_epoch+1
   OR NEW.changed_at_ms<>CAST(unixepoch()*1000 AS INTEGER) OR NEW.changed_at_ms<OLD.changed_at_ms
   THEN RAISE(ABORT,'email contact epoch must advance') END;
END;
CREATE TRIGGER IF NOT EXISTS email_notice_contact_no_delete BEFORE DELETE ON email_notice_contact
BEGIN SELECT RAISE(ABORT,'invalidate contact instead'); END;

-- Each GRANTED event must consume independent, recent verified-email proof
-- for this actor, address epoch, domain and explicit intent. Only the trusted
-- future verification endpoint may insert GRANTED. The DB cannot establish
-- that an OTP was truly verified; existing audit/profile records are NOT proof.
CREATE TABLE IF NOT EXISTS email_notice_consent_event (
 id INTEGER PRIMARY KEY AUTOINCREMENT CHECK(id>0),
 tenant_id TEXT NOT NULL,
 recipient_kind TEXT NOT NULL CHECK(recipient_kind IN('customer','staff')),
 recipient_id INTEGER NOT NULL CHECK(recipient_id>0),
 domain TEXT NOT NULL CHECK(domain IN ('billing','client_lifecycle','support','network','hrm','admin_alerts')),
 action TEXT NOT NULL CHECK(action IN('GRANTED','REVOKED')),
 address_epoch INTEGER NOT NULL CHECK(address_epoch>=1),
 address_hmac TEXT CHECK(address_hmac IS NULL OR (length(address_hmac)=64 AND address_hmac NOT GLOB '*[^0-9a-f]*')),
 proof_id TEXT CHECK(proof_id IS NULL OR (length(proof_id)=64 AND proof_id NOT GLOB '*[^0-9a-f]*')),
 verified_at_ms INTEGER,
 actor_kind TEXT NOT NULL CHECK(actor_kind IN('SELF','OWNER_REVOCATION')),
 actor_id INTEGER NOT NULL CHECK(actor_id>0),
 acted_at_ms INTEGER NOT NULL DEFAULT (CAST(unixepoch()*1000 AS INTEGER)),
 CHECK((domain IN('billing','client_lifecycle') AND recipient_kind='customer')
   OR domain IN('support','network') OR (domain IN('hrm','admin_alerts') AND recipient_kind='staff')),
 CHECK((action='GRANTED' AND actor_kind='SELF' AND actor_id=recipient_id
        AND address_hmac IS NOT NULL AND proof_id IS NOT NULL AND verified_at_ms IS NOT NULL
        AND verified_at_ms>0 AND verified_at_ms<=acted_at_ms+999 AND verified_at_ms>=acted_at_ms-300000)
   OR (action='REVOKED' AND address_hmac IS NULL AND proof_id IS NULL AND verified_at_ms IS NULL
        AND ((actor_kind='SELF' AND actor_id=recipient_id) OR actor_kind='OWNER_REVOCATION'))),
 FOREIGN KEY(tenant_id,recipient_kind,recipient_id) REFERENCES email_notice_contact(tenant_id,recipient_kind,recipient_id),
 UNIQUE(tenant_id,proof_id)
);
CREATE INDEX IF NOT EXISTS idx_email_notice_consent_current
 ON email_notice_consent_event(tenant_id,recipient_kind,recipient_id,domain,id DESC);

CREATE TRIGGER IF NOT EXISTS email_notice_consent_insert_guard BEFORE INSERT ON email_notice_consent_event
BEGIN
 SELECT CASE WHEN NEW.id>=0 OR NEW.acted_at_ms<>CAST(unixepoch()*1000 AS INTEGER)
   OR (NEW.proof_id IS NOT NULL AND EXISTS(SELECT 1 FROM email_notice_consent_event e
       WHERE e.tenant_id=NEW.tenant_id AND e.proof_id=NEW.proof_id))
   OR NOT EXISTS(SELECT 1 FROM email_notice_contact c
       WHERE c.tenant_id=NEW.tenant_id AND c.recipient_kind=NEW.recipient_kind AND c.recipient_id=NEW.recipient_id
       AND c.address_epoch=NEW.address_epoch
       AND (NEW.action='REVOKED' OR (c.address_hmac=NEW.address_hmac AND NEW.verified_at_ms>=c.changed_at_ms)))
   THEN RAISE(ABORT,'email consent proof or address epoch invalid') END;
END;
CREATE TRIGGER IF NOT EXISTS email_notice_consent_no_update BEFORE UPDATE ON email_notice_consent_event
BEGIN SELECT RAISE(ABORT,'email consent history immutable'); END;
CREATE TRIGGER IF NOT EXISTS email_notice_consent_no_delete BEFORE DELETE ON email_notice_consent_event
BEGIN SELECT RAISE(ABORT,'email consent history immutable'); END;

-- Permanent event identity excludes the address/consent epoch, so a delivery
-- attempt cannot be replayed by relinking/reverifying a different address.
-- Claim first; submit at most once. Any crash/lost reply remains held. The only
-- later UPDATE is one transition to a fixed terminal state. No raw provider
-- responses, subjects, body, addresses or keys are kept in this ledger.
CREATE TABLE IF NOT EXISTS email_notice_claim (
 tenant_id TEXT NOT NULL,
 domain TEXT NOT NULL CHECK(domain IN ('billing','client_lifecycle','support','network','hrm','admin_alerts')),
 recipient_kind TEXT NOT NULL CHECK(recipient_kind IN('customer','staff')),
 recipient_id INTEGER NOT NULL CHECK(recipient_id>0),
 event_key TEXT NOT NULL CHECK(length(event_key)=64 AND event_key NOT GLOB '*[^0-9a-f]*'),
 event_occurred_at_ms INTEGER NOT NULL CHECK(event_occurred_at_ms>0),
 policy_revision INTEGER NOT NULL CHECK(policy_revision>=1),
 consent_id INTEGER NOT NULL REFERENCES email_notice_consent_event(id),
 address_epoch INTEGER NOT NULL CHECK(address_epoch>=1),
 address_hmac TEXT NOT NULL CHECK(length(address_hmac)=64 AND address_hmac NOT GLOB '*[^0-9a-f]*'),
 claimed_at_ms INTEGER NOT NULL DEFAULT (CAST(unixepoch()*1000 AS INTEGER)),
 state TEXT NOT NULL DEFAULT 'CLAIMED' CHECK(state IN('CLAIMED','PROVIDER_ACCEPTED','PROVIDER_REJECTED','UNKNOWN','CANCELLED')),
 finished_at_ms INTEGER,
 CHECK((state='CLAIMED' AND finished_at_ms IS NULL) OR
   (state<>'CLAIMED' AND finished_at_ms IS NOT NULL AND finished_at_ms>=claimed_at_ms)),
 FOREIGN KEY(tenant_id,domain) REFERENCES email_notice_policy(tenant_id,domain),
 FOREIGN KEY(tenant_id,recipient_kind,recipient_id) REFERENCES email_notice_contact(tenant_id,recipient_kind,recipient_id),
 PRIMARY KEY(tenant_id,domain,recipient_kind,recipient_id,event_key)
) WITHOUT ROWID;

CREATE INDEX IF NOT EXISTS idx_email_notice_claim_tenant_day ON email_notice_claim(tenant_id,claimed_at_ms);
CREATE INDEX IF NOT EXISTS idx_email_notice_claim_domain_day ON email_notice_claim(tenant_id,domain,claimed_at_ms);

CREATE TRIGGER IF NOT EXISTS email_notice_claim_insert_guard BEFORE INSERT ON email_notice_claim
BEGIN
 -- Explicit guard is needed for INSERT OR REPLACE even when recursive_triggers=OFF.
 SELECT CASE WHEN EXISTS(SELECT 1 FROM email_notice_claim x WHERE x.tenant_id=NEW.tenant_id
       AND x.domain=NEW.domain AND x.recipient_kind=NEW.recipient_kind AND x.recipient_id=NEW.recipient_id
       AND x.event_key=NEW.event_key)
   OR NEW.state<>'CLAIMED' OR NEW.claimed_at_ms<>CAST(unixepoch()*1000 AS INTEGER)
   OR NEW.event_occurred_at_ms>NEW.claimed_at_ms+999
   OR NOT EXISTS(SELECT 1 FROM email_notice_policy p
      WHERE p.tenant_id=NEW.tenant_id AND p.domain=NEW.domain AND p.enabled=1
      AND p.revision=NEW.policy_revision AND NEW.event_occurred_at_ms>p.enabled_since_ms+999
      AND (SELECT count(*) FROM email_notice_claim x WHERE x.tenant_id=p.tenant_id AND x.domain=p.domain
           AND x.claimed_at_ms>=CAST(unixepoch(date('now'))*1000 AS INTEGER))<p.daily_cap)
   OR NOT EXISTS(SELECT 1 FROM email_notice_contact c JOIN email_notice_consent_event e ON e.id=NEW.consent_id
      WHERE c.tenant_id=NEW.tenant_id AND c.recipient_kind=NEW.recipient_kind AND c.recipient_id=NEW.recipient_id
      AND c.address_epoch=NEW.address_epoch AND c.address_hmac=NEW.address_hmac
      AND e.tenant_id=c.tenant_id AND e.recipient_kind=c.recipient_kind AND e.recipient_id=c.recipient_id
      AND e.domain=NEW.domain AND e.address_epoch=c.address_epoch AND e.address_hmac=c.address_hmac
      AND e.action='GRANTED' AND NEW.event_occurred_at_ms>e.acted_at_ms+999
      AND e.id=(SELECT max(latest.id) FROM email_notice_consent_event latest WHERE latest.tenant_id=c.tenant_id
        AND latest.recipient_kind=c.recipient_kind AND latest.recipient_id=c.recipient_id AND latest.domain=NEW.domain))
   OR (SELECT count(*) FROM email_notice_claim x WHERE x.tenant_id=NEW.tenant_id
      AND x.claimed_at_ms>=CAST(unixepoch(date('now'))*1000 AS INTEGER))>=40
   THEN RAISE(ABORT,'email notice policy, consent, claim or quota denied') END;
END;
CREATE TRIGGER IF NOT EXISTS email_notice_claim_update_guard BEFORE UPDATE ON email_notice_claim
BEGIN
 SELECT CASE WHEN OLD.state<>'CLAIMED' OR NEW.state NOT IN('PROVIDER_ACCEPTED','PROVIDER_REJECTED','UNKNOWN','CANCELLED')
   OR NEW.finished_at_ms IS NOT CAST(unixepoch()*1000 AS INTEGER)
   OR NEW.tenant_id IS NOT OLD.tenant_id OR NEW.domain IS NOT OLD.domain
   OR NEW.recipient_kind IS NOT OLD.recipient_kind OR NEW.recipient_id IS NOT OLD.recipient_id
   OR NEW.event_key IS NOT OLD.event_key OR NEW.event_occurred_at_ms IS NOT OLD.event_occurred_at_ms
   OR NEW.policy_revision IS NOT OLD.policy_revision OR NEW.consent_id IS NOT OLD.consent_id
   OR NEW.address_epoch IS NOT OLD.address_epoch OR NEW.address_hmac IS NOT OLD.address_hmac
   OR NEW.claimed_at_ms IS NOT OLD.claimed_at_ms
   THEN RAISE(ABORT,'email notice claim identity or terminal result immutable') END;
END;
CREATE TRIGGER IF NOT EXISTS email_notice_claim_no_delete BEFORE DELETE ON email_notice_claim
BEGIN SELECT RAISE(ABORT,'email notice claim immutable'); END;
