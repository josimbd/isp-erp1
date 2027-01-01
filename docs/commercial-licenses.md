# Commercial licenses

## Publisher setup

The public destinations are in `app/config/license-authority.json`. The publisher name on the activation screen is there too. Keep the authority origin and the owner's WebAuthn origin aligned. Only the ERP owner deployment receives the two Cloudflare **secret_text** bindings below.

| Secret | Purpose |
| --- | --- |
| `MASTER_INSTALLATION` | Set to `true` only on the original installation. The configured authority must match the exact request origin. |
| `LICENSE_SIGNING_SECRET` | Unique random 32-byte value encoded as 64 hexadecimal characters. Generate in the trusted provisioner, retain across releases and store only as a Worker secret. |

The owner-operated Oracle release helper validates the previous deployment and pinned artifacts. It provisions the owner secrets, preserves an existing signing secret and uses the normal supervised release with the reviewed additive migration. The migration creates `commercial_licenses` in the owner business database. Existing billing, payment, staff and customer records are untouched. Keep the normal backup, rehearsal, schema readback and live SHA checks enabled. If a check fails, reconcile the release log before retrying. Never put either binding in Vite, plain Worker variables, browser storage, build logs or customer bundles.

The owner can access the ERP even if issuance is temporarily unavailable. Key issuance and verification require the signing secret. After publication confirm that `GET /api/license/status` returns an active result, ordinary owner sign-in is reachable, and staff without owner authority cannot manage licenses. Keep the previous Worker version and the additive table for rollback. An intentional signing key rotation requires customer re-enrollment, including updating any separately pinned public key.

## Issuing and managing a subscription

1. Sign in as the active, unrestricted Super Admin of the original installation. Open **Settings → Software Subscription → License Manager** or use the link under **Master Settings**.
2. Enter the customer's name, the exact lowercase DNS hostname without a scheme, path, wildcard or port, a calendar expiry date, and the status. Use the ASCII IDNA form of an internationalized hostname. The customer can use the software through the selected day in Asia/Dhaka.
3. Copy the generated key once and deliver it privately. The registry stores only the high-entropy key's SHA-256 digest. Rotation invalidates the previous key. A domain change requires suspending the old entry and issuing a new license.
4. Use Edit to renew, suspend or resume. Mutations require the last revision. Reload after a conflict. Changes are recorded in the ERP audit log without customer names or key material.

## What a license is bound to

| Bound to | Where in the signed token | In License Manager |
| --- | --- | --- |
| Domain | `aud` | Set once, cannot change |
| License key | `sub`, its SHA-256 digest | Generate or rotate |
| Tenant ID | `license.tenant_id` | Set once, cannot change after saving |
| Expiry date | `license.expiry_date` and `exp` | Editable |
| Allowed modules | `license.module_flags`, `null` means all | Editable, the dashboard is always included |
| Client limit | `license.client_limit`, `null` means none | Editable, 1 to 1,000,000 |

The last four need `migrations/2026-12-31-commercial-license-scopes.sql` in the owner business database. It only adds the table `commercial_license_scopes`. Before it is applied, existing licenses work as before and the form says that the limits are not available yet. A license without a row in that table has every module and no client limit.

- **Tenant.** An installation with its own `PAYMENT_POLICY_TENANT_ID` refuses a license issued for another tenant.
- **Modules.** A license can only narrow what the installation already has. A module that is off disappears from navigation and forms, and its pages and API return 403.
- **Client limit.** Archived and Left clients do not count. At the limit, the form, the API and the import refuse to add clients. Existing clients, edits and returning Left clients are never blocked, also after the limit is lowered. The check runs again inside the database write, so two people adding at once cannot pass it.
- **Unlicensed copy.** Every page shows "Unlicensed Domain, Activation Required" with the key field, and every API call and scheduled job is refused. No data is deleted or changed. If the owner reactivates or renews the license, the installation unlocks by itself within about a minute.
- **Owner access.** The original installation never locks, also when the signing secret is missing or issuing fails. There is no master password or hidden bypass for other installations.

The original **General Settings** directory remains at `/settings`. Installation-wide controls are under `/settings/master`. The previous login-location bookmark redirects there. The release preserves the saved login-location policy.

## Customer deployment

Use a dedicated customer Worker, isolated D1, KV and storage credentials. Keep the existing tenant identity, enrollment and feature grants intact. Never copy the owner's database, bindings or secrets. Leave both master secrets unset. Configure the exact public HTTPS origin using `ERP_INSTALL_ORIGIN` or the customer's `STAFF_WEBAUTHN_ORIGIN`. Use the existing customer-local 256-bit encryption binding or provision a dedicated random `LICENSE_STORAGE_SECRET` of at least 32 bytes. Keep it stable. A separate public verification key can be pinned out of band using `LICENSE_VERIFY_PUBLIC_KEY`. Only the master signs.

Open the customer origin, enter the key and select **Activate**. The screen is in Bangla and English, and its 12-second redirect to the publisher's website stops on interaction. Successful validation stores the license and signed response together in an authenticated AES-GCM envelope in the local settings table. Activation grants access to the normal sign-in or installation flow. All local authentication, location, permissions, legacy installation checks and payment policies still apply.

## Verification and suspension

- The owner accepts `POST /api/license/verify` as JSON with `domain`, `licenseKey` and an optional random `nonce`. Send no key in a URL. Success returns an HS256 JWT in `token`, an Ed25519 signature of the exact token, the public verification key and an expiry in milliseconds. Reject redirects. Failure never returns the stored customer record.
- The JWT binds the issuer, exact audience origin, key digest, nonce and expiry. Its maximum lifetime is 90 seconds and it cannot outlive the subscription. An independently derived Ed25519 key authenticates the entire JWT without distributing the HMAC secret. The customer's first request must contact the configured HTTPS authority. The public key learned during activation is pinned for renewals.
- A warm customer Worker verifies the encrypted token and signature. From 30 seconds it can refresh in the background. From 45 seconds the next request waits for a refresh. The existing minute cron rechecks and scheduled business work requires fresh authorization. Signed ordinary reads may survive temporary authority unavailability only until expiry. Explicit refusal removes authorization. React pages check for suspension every minute and on return to the tab.
- Monthly billing, receiving payments and selected MikroTik synchronization independently revalidate online. Removing browser scripts cannot unlock the API. The activation endpoint accepts only same-origin JSON. Admin management uses `GET` and `POST /api/license/manage` on the original installation only.
- Verification attempts are bounded per Worker isolate. Use an edge rate limit for additional distributed abuse controls. Keep the authority and Worker deployment access under publisher control. Anyone who controls an entire server and its source can replace enforcement logic. Minification does not give an open-source distribution tamper-proof guarantees.

## Production build

`npm run build` minifies the Worker and browser bundles without source maps and removes our own comments, also from inline styles. Third-party license notices stay, as their licenses require. `scripts/check-production-output.mjs` then fails the build if a public file contains a source map, a TypeScript source file, one of our source comments, license-signing code or a private key. Signing, verification and gateway secrets exist only in the Worker and its secret bindings. The browser receives only the activation form.

## Checks

The worker navigation suite exercises the compiled issuer, enrollment, rejection, expiry, suspension, cache refresh, core actions and scheduled jobs with isolated databases. The registry, activation browser, manager browser and workerd suites cover permission boundaries, race handling, rollback, key handling, mobile layouts, CSP and the actual Workers crypto/fetch runtime. The owner authorized skipping only the three virtual QEMU CHR tests for this particular Oracle release. The checked-in test selection for future releases is unchanged.
