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
