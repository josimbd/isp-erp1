# Public product website (review only)

A separate Worker for the commercial product domain: home, software list, pricing, contact and self-service registration in Bengali and English. It is not the ERP and not the private registration/email broker; never deploy it over either.

## What it reads and writes

- Binds only the isolated control-plane database as `CONTROL_DB`, never an ERP business database.
- Reads enabled services and plans of `PLATFORM_CATALOG_TENANT_ID` (`saas_services`, `saas_service_plans`), managed in Master Admin `/saas`. Products, prices, limits and trial days are never hardcoded.
- Writes only `site_signup_requests` and `site_signup_throttle` (migration `apps/control-plane/migrations/2027-01-01-public-site-signups.sql`). A request is a lead. It creates no tenant, license, module grant, resource, credential, payment, email or SMS.
- Master Admin `/tenants/signups` lists requests. **Create pending ISP** writes the same pending tenant, unverified domain and audit rows as `/tenants`. License, modules and limits are then set in the existing `/tenants/configure`.

## Registration safety

Registration fails closed. It opens only when `SITE_REGISTRATION=on` and the catalog issuer, Turnstile site key and secret, and a 32+ character `SITE_HASH_SECRET` are all present. Posts must come from `SITE_ORIGIN`, be form-encoded and under 16 KB. Turnstile is verified server-side with the exact site hostname. Daily per-IP and per-phone counters use secret-keyed hashes (no raw IP or phone stored). One open request per phone and product; retries return the same reference.

## Configuration

| Name | Kind | Purpose |
| --- | --- | --- |
| `SITE_ORIGIN` | var | Exact canonical HTTPS origin. Other hosts get 404. |
| `SITE_ALIAS_HOSTS` | var | Comma list of hostnames redirected (301) to `SITE_ORIGIN`, such as the `www` name. |
| `PLATFORM_CATALOG_TENANT_ID` | var | Existing catalog issuer tenant, same value as Master Admin. |
| `SITE_REGISTRATION` | var | `on` to open registration; anything else keeps it closed. |
| `SITE_BRAND_NAME`, `SITE_LOGO_URL` | var | Brand shown in the header and footer. |
| `SITE_PRIMARY_COLOR`, `SITE_SECONDARY_COLOR` | var | Optional `#RRGGBB` overrides of the plum and cyan brand tokens. |
| `SITE_HERO_TEXT_BN`, `SITE_HERO_TEXT_EN` | var | Optional hero text overrides. |
| `SITE_LOGIN_URL` | var | HTTPS ERP sign-in page for the Log in button; hidden when unset. |
| `SITE_WORKSPACE_SUFFIX` | var | Domain suffix for requested workspace names; the field is hidden when unset. Also set on Master Admin to prefill hostnames. |
| `SITE_SUPPORT_PHONE`, `SITE_SUPPORT_EMAIL`, `SITE_WHATSAPP`, `SITE_ADDRESS` | var | Contact channels; each is hidden when unset. |
| `SITE_IP_DAILY_LIMIT`, `SITE_PHONE_DAILY_LIMIT` | var | Daily limits (defaults 5 and 3). |
| `TURNSTILE_SITE_KEY` | var | Public Turnstile key. |
| `TURNSTILE_SECRET`, `SITE_HASH_SECRET` | secret | Turnstile secret and the throttle hashing key. |

`wrangler.review.jsonc` is inert: no routes, custom domains, account or database IDs.

## Tests

`npm run test:public-site` runs the site and Master Admin review against the real control-plane schema and migration in in-memory SQLite, with a stubbed Turnstile response. No real provider, domain or person is contacted.
