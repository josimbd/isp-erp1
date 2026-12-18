# AI & Access Management (offline feature candidate)

The existing ERP Master Settings links to **AI & Access Management** for an
active, unscoped platform owner. It is not a separate application or identity
provider. Administrative changes use the existing staff login, same-origin
checks, password proof for permission expansion, revision checks and ERP
security audit. A stop or revoke can tighten access immediately without a
password prompt. Raw third-party account credentials do not belong in this
registry or its audit.

An operator may register an independent machine credential's SHA-256, give it
a finite lifetime and rotate/revoke it. The machine secret is generated and
held outside the ERP browser; existing credentials are not readable from the
settings page. A registered client starts without grants. A permission matches
exact tenant, enrolled server, account and named operation; no wildcard,
shell, self-administration or secret-export operation exists. Privileged
operations require human approval as well as all existing module guards.
The deployment.review operation is not a production publish command.

The emergency setting defaults to stopped. Clearing it does not connect
a transport or launch a job. Human terminal access continues through
the existing Cloudflare Access-protected Cockpit, with its existing OS login
and separate authorization. Do not remove recovery SSH or create a backdoor.

**Activity, Tasks & Audit** currently shows real recent ERP permission changes
and marks unavailable Gateway activity, sessions, progress and usage as Unknown.
The isolated SQLite queue and authenticated audit ledger are local libraries,
not live receiver endpoints. Their tests do not verify Oracle, an AI account or
execution through ERP. No new Worker, scheduled service, D1 binding or paid
provider is required by these libraries. Production approval, database
protection and existing Collector enrollment remain unchanged.

Complete the existing authenticated receiver integration, approval evidence,
performer/independent reviewer handoff, audit head anchoring, report export
and notification routes before enabling any operation. Do not emit an external
notification in QA, and keep detailed operational records off D1.
