# ISP Quick Setup Wizard (review only)

The wizard is a guided four-step tenant Settings route, not a new installation,
payment, network or package engine. A normal authenticated first Dashboard visit
redirects only for an explicitly enabled, licensed central-managed dedicated D1
installation with no customer, invoice or payment records and no completed or
deferred wizard. Existing business installations are never interrupted. An
authorized global ISP administrator can open or resume the wizard from Settings.
The enterprise feature catalog entry `quick_setup_wizard` is OFF unless the
existing registry/local feature policy permits and enables it. OFF, locked,
unknown tenant, scoped staff, missing settings access and disabled native
capabilities fail closed. The platform must grant the existing native permissions
and modules before setup. There is no new account, permission grant, subscription
activation or login bypass.

1. **Company and support:** name, helpline, office/support address, optional
   replacement logo. A logo is required for the first ready state. The current
   immutable UI revision and native image asset writer are reused; D1 stores
   metadata and R2 stores the image, consistent with existing branding. The
   current revision and delegated Studio authority are checked before writing.
   The wizard does not overwrite custom menus, theme or an unrelated editor draft.
2. **Router connection:** explicit RouterOS API-SSL host/IP, port, username,
   password and timeout. Save & Test calls the existing encrypted native router
   workflow, with an extra guarded create-only wizard flag. Existing endpoints
   are not updated by the wizard. A previously saved successful test is shown
   as historical test evidence, not as current router availability. The native
   Router Manager handles editing, alternate transports, POP assignment and
   registration. Credentials are never placed in wizard state or frontend storage.
3. **Service package:** native package creation stores name, speed, monthly
   charge and duration. The native manager remains the place for advanced fields,
   PPPoE profile mapping and configurable VAT. The wizard does not change any
   existing package.
4. **Optional integrations:** links to authorized native payment and SMS/WhatsApp
   connector screens; no duplicate secret fields, payment send, SMS send or
   gateway activation. The managed installation's existing SMS relay support is
   available only with the existing policy and modules enabled; the legacy direct
   SMS provider vault is owner-standalone only. If no eligible adapter is present,
   the controls remain hidden. Completion records optional review/defer, never a
   successful live gateway test. Skip and Continue later are available.

Progress uses a namespaced record in the existing `settings` table and the
existing audit log. It cannot write another installation's tenant identity.
A compare-and-set prevents stale progress writes; prerequisites are evaluated
from current saved evidence rather than the UI's submitted state. No database
schema migration, production data, real credentials, actual router test or real
payment/notification execution occurred in this review. Existing D1 records and
settings stay intact. A four-step workflow does not warrant a measured 15-minute
completion claim: provider approval and router reachability remain external.

## Qualification

Run the synthetic review tests using `npm run test:quick-setup`. The local backend test is also registered in canonical auth QA; the browser test is registered in the hosted Browser job separately, without rerunning the backend there:
- `node scripts/test-quick-setup.mjs` — real local SQLite policy fixtures, native
  adapter mocks, route loaders/actions, default OFF, central lock, tenant scope,
  direct requests, CSRF, stale revision, prerequisites and audit.
- `node scripts/test-quick-setup-browser.cjs` — local Chromium memory router and
  intercepted synthetic API; 360/1280 layouts, Light/Dark and Bangla/English,
  blank router endpoint fields, password clearing, saved router protection,
  package creation and optional skip. If required, set PLAYWRIGHT_MODULE and
  BROWSER_BIN to local browser dependencies. All four required viewport originals
  and their outcome metrics use the existing `artifacts/client-roster` directory
  and are retained by the existing compact 30-day evidence gate.
- Existing first-installation and frozen MikroTik boundary suites.

This is intentionally a separate draft PR. Full canonical CI and a real approved
staging installation with configured adapters are still required before any live
release. Roll back by keeping the feature OFF or reverting the review changes;
existing wizard progress can remain as harmless settings metadata. Do not apply
a production migration or change integration settings as part of qualification.
