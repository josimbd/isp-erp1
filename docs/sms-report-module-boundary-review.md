# SMS delivery report optional leaf

The existing Live SMS API & Delivery Logs view and native read-only
`/api/sms-logs` report projection now use an optional Vite UI/server pair.
Both files must exist. Authentication, unscoped settings administrator
permission and isolated standalone installation are checked at the native
route; the actual persisted master SMS ON setting is required for the
report. OFF, absence, denial and reader failure never expose the report
or trigger its queries when the fence fails. The server-projected native
SMS workspace hides the report tab and counters when unavailable. Revocation
or package/render fault clears restricted report data, stops its refresh
and returns to the existing gateway configuration. No provider actions,
settings writes, queue writes or schema changes.

The seven-source bounded SQL, masked log metadata, failure coverage,
definitive rejection/DLR eligibility and counting are retained. The
existing cached-balance normalization is extracted once and shared by
the full report and a separate `?scope=balances` metadata-only GET mode.
The latter requires the exact original administrator and installation
authority, returns only previously stored balance metadata, and keeps
gateway configuration usable with report OFF or absent. No provider
lookup or actual sending is initiated by this read. This mode never
returns rows, diagnostic payloads or report KPI. The existing separately
authorized send/retry/delivery workflow and gateway editor remain in
the native workspace; no new provider capability is introduced.

The targeted local fixture uses actual native route loader and workspace
UI, Vite, SQLite and Chromium with synthetic data, blocked network
mutations and a hard-deny Cloudflare socket adapter. It covers file
absence, incomplete UI/server pair, OFF, owner/role/POP/installation
scope, masked diagnostics, cached balance and render/reader fault. Existing
master-switch, SQL regression, preview and reliability tests execute the
extracted implementation. Mandatory hosted full PR QA gates remain; no
selective production QA or whole-module rollback claim.
