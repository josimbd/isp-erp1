# System Hub foundation (not deployed)

The Hub exists only on the product owner's own installation (the licence
authority: `MASTER_INSTALLATION` plus the configured authority origin). A
separate ISP installation never shows the menu item or search result, and
its Super Admin gets 403 from the Hub, AI & System Rules, and Security Audit
Monitor pages and their platform APIs. Other owner settings are unchanged.

The fixed owner-only sidebar item is separate from published/custom navigation,
so it cannot be granted to tenant, staff or reseller roles or duplicated by
a custom menu. The canonical platform ownership gate also protects the
document, React Router data and resource API. Existing native routes retain
their original authorization; opening a native module is not a claim that
its independent operations now require a Hub PIN.

Sections reuse existing records and services: vault counts only (never
credential envelopes or plaintext), masked staff login event metadata and
authoritative per-session lifecycle separately (disabled accounts, global revoke cutoff, per-session revoke and expiry all exclude active status), redacted operational audit,
backup/recovery, storage governance, and enrolled collectors. No customer
records, raw before/after audit bodies, raw user agents or session digests
are exposed. No external provider operations are performed. No generic
mutation proxy; the only sensitive Hub-specific operation beyond PIN setup,
unlock and lock is a one-use PIN-confirmed read-only audit review.
Existing payment, SMS, network, backup/recovery and storage controls are
unchanged and accessible through their already-authorized native links.
Pending Constitution, Security Monitor, Storage/Collector enhancements must
be composed only after their respective branch reconciliation; no duplicate
manager, placeholder pretending the feature is present, or legacy rollback.

## Security prerequisites and recovery

A separately reviewed, empty additive D1 migration creates only
`system_hub_pin_credentials` and `system_hub_unlock_grants`. Install only
after authorized backup/recovery and release qualification. The installation
must have authoritative D1 staff sessions, owner-standalone identity,
an enrolled native passkey and a separately provisioned runtime secret
`SYSTEM_HUB_PIN_PEPPER` (32 random bytes, hex encoded). No defaults or
repository secret values. The PIN is not recoverable; current ERP password
plus fresh existing native WebAuthn assertion are required for initial
setup and reset. A missing passkey or pepper fails closed; restore account
access through the existing authorized passkey recovery flow first.
No password-only, PIN-only, or recovery-code bypass in the Hub.

PIN verifier uses per-owner scoped HMAC pepper plus existing salted PBKDF2
password codec. Server-side independent canonical role/account/session checks
and CAS on current password/passkey/PIN revision. D1 atomic distinct PIN and
setup rate-limit buckets (5 attempts/15 minutes). PIN is 8–16 digits; reject
obvious repeated/sequential patterns. PIN/credentials/challenges are never
logged or sent to third parties. Browser unlock cookie is random, HttpOnly,
Secure, SameSite Strict and session-digest-bound; only keyed digest is stored.
Entry grant expires after 10 minutes absolute, no GET writes. Explicit lock
consumes current-session grants; expiry, revocation, role/scope, password,
passkey or PIN revision changes invalidate access. Sensitive audit review
requires fresh PIN, explicit confirmation and a scoped nonce consumed in
the same D1 batch, bounded 2-minute grant; expired replay receipts retained
through the entry window before bounded housekeeping. All POST requests
require same origin; private no-store responses; no external calls.

Tests use isolated SQLite with synthetic owner/passkey credentials and
actual Web Crypto ECDSA verification; no live accounts, security PIN
provisioning, data migration, production access or provider writes.

## Native constitution and audit monitor composition
The existing private constitution and platform security audit monitor are now registered as actual Hub sections. Their links are produced by a server-side owner-verification projection after PIN unlock, and respect native sidebar visibility. The existing independent routes continue to enforce their own owner authorization, approval and credential controls; the machine bearer API and signed inbound webhook retain their separate authentication. No native operation is proxied through a generic Hub action API. The original constitution remains tracked pending independent encrypted baseline import and readback verification; this branch does not provision or activate production services.
