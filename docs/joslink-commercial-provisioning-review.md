# JOSLink commercial provisioning bridge — REVIEW ONLY / OFF
Base: josimbd/isp-erp1 Main c9443c44c818b706b93e22ae2842aba86b10f2de,
tree fc771d8d15bc21105c1f13c4adbe51fa79e639a4.
This is Part 2; no replacement for the existing native license gate,
new D1 migration, Worker deployment, provider charge or key configuration.

## Exact trusted configuration (server only)
- JOSLINK_COMMERCIAL_PROVISIONING: unset/false by default; true only for an
  explicitly reviewed installation and staged commercial authority.
- ERP_INSTALL_ORIGIN: exact canonical HTTPS installation origin. Request
  URL must match; never trust Host or forwarded metadata.
- JOSLINK_INSTALLATION_ID and existing PAYMENT_POLICY_TENANT_ID: exact
  pre-enrolled installation/tenant identifiers. Existing installationTenant
  checks dedicated installation state and distinct central policy DB.
- JOSLINK_API_ORIGIN and LICENSE_SERVER_URL: exact matching trusted HTTPS
  origin of separately qualified license service, no path, query, credentials,
  arbitrary browser URL or redirect. Actual live service endpoint missing.
- LICENSE_KEY: pre-enrolled random 32-byte canonical base64url key, configure
  as server secret only. Key entered by admin is verified online before
  encrypted local CAS storage with JOSLINK_LICENSE_STORAGE_KEY (unique stable
  64-hex-character secret). Never put either in source/browser/Vite/logs.
- JOSLINK_FIRST_PARTY_INSTALLATION and JOSLINK_FIRST_PARTY_DOMAINS: explicit
  trusted first-party deployment flag and owner-controlled canonical apex
  list (configure approved JupiterBD and JOSLink roots). Matching exact apex
  or dot-delimited subdomain only. New layer exempt only; no Master authority
  or legacy bypass. Native isLicenseAuthority remains exact original origin.
- SIGNING_SECRET: commercial control plane only (HMAC). Never distribute
  to buyer ERP. Direct fixed TLS authority response binds scope/nonce and
  expiry <=24h and <=license expiry. Each new provision re-verifies online
  so suspension does not wait 24h; no offline trust/caching of HMAC token.

## Actual entrypoints and limits
New customer API and Add Client (validated/idempotent receipts first);
native six-mode routerRecord new add; device workspace and OLT/switch add;
explicit manual MikroTik discovery and manual OLT/switch sync queue (existing
request replay stays readable); MikroTik import commit creating clients;
automatic billing schedule OFF→ON only, not scheduled job or existing billing;
new POS sale only (existing reference replay and previous-sale cash receipts
unchanged); new global payment profile JSON adapter only, with original
central policy/scope/role checks repeated and native action authoritative.
Legacy direct payment settings source is whole-file hash guarded and
unchanged; direct form setup and dedicated B2B/V2 legacy credential flows HOLD.
Worker legacy quick setup/telemetry registration paths hash guarded unchanged.
No E-Commerce/storefront/online shop route, registry entry or menu detected
in exact routes, ui-navigation, module-access, enterprise-controls, cascade,
SaaS source or route files; existing public inventory verification read-only.
No dummy route. Bulk import and other unqualified legacy provisioning paths
require separate coverage before broad enforcement.

No legacy commercial-license*.server.ts or hash-guarded file changed,
including AI_RULES.md, workers/app.ts, settings-payments.tsx. No cron,
collector, background polling, callback, receipt, existing router config,
edit, disconnect/restore, historical data or routine billing workflow changed.
Only explicit new flag checks; OFF has no new API call or lookup. Brand-new
buyer without valid native legacy license still needs separately approved
handoff (existing commercialGate unchanged). Full coverage not claimed.

## Modal and payment
Authenticated /api/joslink-license and UI /joslink-license/activate with
standalone JoslinkLicenseModal.tsx. Root opens only on specific server 402
activation marker, including React Router fetchers, root error and selected
native router/OLT direct-request wrappers. No global fetch monkeypatch, new
tabs or auto-retry. Unauthorized staff see no payment information and cannot
mutate. Frozen direct payment UI unchanged; API 402 explains activation path
but may not auto-open modal (HOLD). First-party layer never returns 402;
direct activation is 404. Dynamic payment/contact values come only from
recognized 402 server response.
TrxID submission requires recognized pre-enrolled credential, admin, CSRF,
exact installation/tenant, fresh single-use token acquired server-side,
configured method and strict receipt/contact shape. Pending or already
approved receipt is NOT active. Enter separately issued approved key.
No real payment request, provider send, callback or customer data.

Part 1 separately supplies exact signed pre-enrollment contract. Deployment
HOLD pending both exact trees, full route/frozen policy and release gates,
separate owner authorization for actual authority and commercial resources.

## Combined contract review
This branch combines the separately reviewed standalone control adapter
(fe2b4a1) and primary ERP bridge (9682cff) over the same original Main.
The standalone control Worker is a test/reference integration only; DO NOT
replace the already deployed private registration/email broker with it.
The real existing-broker adapter is a separate compatibility prerequisite.
The focused registered test:joslink-license-contract exercises the actual
standalone Worker and actual ERP bridge over isolated synthetic SQLite/D1
adapters. It verifies the exact 24-hour upper bound, formatted dynamic
payment numbers, one-use nonce/submission token, idempotent receipt,
separate manually approved key rotation, signed HMAC result, CORS and
online suspension/expiry handling across two independent installations.
Neither component was deployed and no real provider or buyer was contacted.

## Exact secondary target and controlled release checklist

**Review only.** This PR does not authorize any remote application, publication,
credential creation, route/Access modification, or change in traffic. Primary
ERP remains unchanged; buyer registration and commercial enforcement remain OFF.
No primary D1, reserve installation database, or existing credentials may be
copied or shared.

### 1. Migration-only target (primary source repository)

From the reviewed `josimbd/isp-erp1` checkout, use the exact committed
`apps/control-plane/joslink-license.target-review.jsonc`. It intentionally has
no Worker entrypoint. The account is the isolated secondary account
`7564efd340db04b8e054b011ea793d9c`; the exact existing control database is
`joslink-commercial-db` / `0e9e5cb0-2866-475b-b33c-8650f55ba8e3`. The only
migration directory is `migrations/joslink-license`, containing the reviewed
`0001_license_control.sql`; tracking is separate (`joslink_license_migrations`).
Compare its SHA-256 against the corresponding migration in the actual broker
review before approval:
`9eeb93940a47a7f8e4bc465d28124caa93ef8e279d40fa031ca501387108b120`.
Existing registration/quota/installer tables must remain unchanged.

After both exact review heads pass required QA, separately verify the authenticated
secondary account and database identity, exact current schema and absence of
conflicting objects, read-only current Worker inventory, free quotas and a valid
D1 recovery bookmark. Use an account-scoped authorization, not a primary account
token. Inspect pending files (read-only list); abort if the migration is not the
sole expected pending file. Only after explicit owner authorization:

```bash
export CLOUDFLARE_ACCOUNT_ID=7564efd340db04b8e054b011ea793d9c
npx --no-install wrangler whoami
npx --no-install wrangler d1 migrations list joslink-commercial-db --remote \
  --config apps/control-plane/joslink-license.target-review.jsonc
# WRITE: do not execute without separate approved migration/recovery gate.
npx --no-install wrangler d1 migrations apply joslink-commercial-db --remote \
  --config apps/control-plane/joslink-license.target-review.jsonc
npx --no-install wrangler d1 migrations list joslink-commercial-db --remote \
  --config apps/control-plane/joslink-license.target-review.jsonc
```

Do not execute migrations twice from different repositories; the real broker
review uses the same SQL and tracking table. After application verify only the
three new license/payment tables, expected indexes/triggers, public-contact
settings seed and migration bookkeeping have appeared. No live key, payment
request or buyer is seeded. Restore/rollback requires separate approval;
do not roll back unrelated control-plane data.

### 2. Real broker candidate (separate private source repository)

The actual private Worker is `joslink-commercial-erp` in the secondary account,
not the standalone demonstration Worker in this repository. Its last verified
active predecessor is version `7cc80ef3-69c9-4653-8940-a2839e7487e5`. Use
`jupiteronlinebd-oss/joslink-website` review PR #5, actual entrypoint
`review/commercial-single-control-broker/worker-entry.mjs` and exact reviewed
`review/commercial-license-payment/wrangler.secondary.jsonc`.
Do not run the following in the primary checkout. Wait for the exact reviewed
secondary config and source head, approved scoped authorization, valid
recovery/qualification evidence and verified current metadata. The existing
broker must still be disabled/private, with no routes, workers.dev or preview
URLs, bound only to the exact CONTROL_DB; preserve existing settings and
compare all bindings and secret names (never values) before and after.
No paid resource activation or public route creation is included.

Use an installed compatible Wrangler version verified by the actual secondary
review (do not silently use a newer global version). From that exact checkout:

```bash
export CLOUDFLARE_ACCOUNT_ID=7564efd340db04b8e054b011ea793d9c
npx --no-install wrangler whoami
npx --no-install wrangler versions upload --dry-run --keep-vars \
  --config review/commercial-license-payment/wrangler.secondary.jsonc
# WRITE: separate owner approval and exact inactive-config review required.
npx --no-install wrangler versions upload --keep-vars \
  --config review/commercial-license-payment/wrangler.secondary.jsonc
```

Upload is **not deployment or traffic activation**. Verify the candidate
version's source revision, mode/qualification OFF, compatibility date/flags,
bindings, existing secret names, and absent public/preview URLs. Verify the
current deployment remains the same predecessor at 100%. If anything differs,
stop. Never substitute standalone `apps/control-plane/worker.mjs`, run
`wrangler deploy`, or switch traffic from this review. An actual qualified
Access/issuer/rate-limit/route activation overlay must be reviewed separately;
no live hostname, Access audience, service token or namespace is guessed.

### 3. Dashboard configuration and secure secrets (future authorized enablement)

In the verified secondary Cloudflare account, Workers & Pages →
`joslink-commercial-erp` → Settings → Variables and Secrets, existing
`CONTROL_DB` binding must be the target above. The review's license mode stays
OFF. Configure only after a separate activation review:
- `JOSLINK_LICENSE_MODE`: `off` until qualified; active mode
  `isolated-license-v1` is not approved here.
- `JOSLINK_LICENSE_API_ORIGIN`: actual approved HTTPS authority origin.
- `JOSLINK_LICENSE_CORS_ORIGINS`: explicit exact approved HTTPS origin list;
  no wildcard (server-to-server validation still authenticates installation).
- `MASTER_ORIGIN`, `MASTER_ACCESS_AUD`, `MASTER_EMAIL_ALLOWLIST`: actual
  approved owner Access identity configuration from existing broker review;
  commercial/buyer panels have no Master owner authority. Also satisfy
  actual private broker qualification/access guard and
  `JOSLINK_LICENSE_RATE_LIMIT` binding; no guessed namespace.
- `SIGNING_SECRET` (Secret): independent cryptographically random 32 bytes,
  canonical base64url (43 characters). This is **control-plane-only**.
  Generate in a trusted local password manager or protected local terminal
  with Node's `randomBytes(32).toString("base64url")`; transfer only directly
  into the protected secret editor, never stdout/chat/logs/repository, clipboard
  history or browser clients. Store only in an authorized vault.
- Dashboard Save/Deploy or `wrangler secret put` may activate a new Worker
  version. Do not use them during upload-only preparation. Secret changes
  require a separately approved version-stage workflow; never copy existing
  primary native license or gateway secrets.

In each individually approved ERP installation's own Cloudflare Worker settings:
- `JOSLINK_COMMERCIAL_PROVISIONING=false` by default; only change after exact
  native legacy authorization and full route/gate qualification.
- `JOSLINK_API_ORIGIN` and `LICENSE_SERVER_URL`: same exact approved HTTPS
  authority origin; no path/query/credential.
- `ERP_INSTALL_ORIGIN`, `JOSLINK_INSTALLATION_ID`,
  `PAYMENT_POLICY_TENANT_ID`: the trusted canonical installation origin and
  exact pre-enrolled installation/tenant IDs, not request Host.
- `LICENSE_KEY` (Secret): individually issued/pre-enrolled key from the real
  owner-approved authority workflow, not a shared manually invented key.
- `JOSLINK_LICENSE_STORAGE_KEY` (Secret): independent 32-byte random key,
  64 hex characters, generated via a protected local password manager or
  Node `randomBytes(32).toString("hex")`; keep stable per installation for
  encrypted CAS storage. Never expose, share or log.
- `JOSLINK_FIRST_PARTY_INSTALLATION` and `JOSLINK_FIRST_PARTY_DOMAINS`: only
  owner-authorized deployment metadata, explicit first-party flag and canonical
  apex list for the approved domains (jupiterbd.net and joslinkbd.com). The
  new layer checks exact configured canonical origin and apex/dot-suffix,
  not Host/forwarded metadata. Do not set first-party on buyers.
- Keep existing native legacy license gate, signed entitlement and primary
  Master authority unchanged. The new first-party exemption is not proof
  of legacy keyless JOSLink. Legitimately preprovision the separately issued
  native entitlement before first-party commercial installation handoff;
  never set MASTER_INSTALLATION on JOSLink or buyer Workers.

Payment/contact settings are dynamically configured through the authenticated
owner-controlled service; verify bKash/Nagad numbers, payment URL and public
contact fields before enablement. Pending TrxID records never activate a
license; only manual verified owner approval issues a distinct key. No real
payments, emails, or test provider traffic in CI. Frozen payment forms,
legacy provisioning entrypoints, unavailable E-Commerce route and real
broker/Access/issuer activation remain HOLD until their separately approved
coverage and qualification. Full mandatory hosted CI and exact-tree approval
remain required before any live action.
