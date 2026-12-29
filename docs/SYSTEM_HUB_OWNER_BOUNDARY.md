# Owner System Hub control boundary (review only)

Owner-only installation controls use /system-hub and the existing authoritative
staff session, owner_standalone authority, unscoped super_admin, passkey/PIN
configuration and session-bound entry grant. Native license mutations also
verify a fresh PIN and fence the D1 batch against the current grant and account
revision. The existing native settings URLs stay available to authorized
unlocked owners; normal ISP settings and existing tenant-native controls stay
in the ordinary settings workspace.

- /system-hub?section=licenses: existing native License & Expiry Manager and
  commercial lifecycle review only when the applicable owner authority exists.
- /system-hub?section=collector: existing authorized collector and cache
  enrollment/licensing tools.
- /system-hub?section=module-health: existing health module, not a global
  synthetic commercial health summary.
- /api/system-hub: metadata projection, setup, unlock and lock; existing
  secure session and redacted audit review.
- /api/license/manage: existing local legacy license registry, not a proxy for
  shared commercial ERP business records.

Central managed Email, WhatsApp and SMS quota controls require the separate
commercial control-plane owner authority and qualified adapters. This review
does not connect to those draft routes, read their registries or secrets, grant
a new role, create a new data binding, send a message, or change a tenant
subscription. No activation controls or quota values are rendered. The owner
overview reports that those integrations are OFF and unqualified.

The separate private commercial reviews are prerequisites, not this release:
the managed messaging review must qualify central owner authorization, channel
limits and delivery accounting, and the managed email review must qualify
delivery and tenant-scoped quota accounting. Connect only via an authenticated
commercial control-plane contract after its own review, with no primary ERP
business D1 access. Keep the section hidden for customer ISPs; never derive
owner eligibility from a tenant administrator role or browser-only flag.

This review needs exact-head full release gates and the existing deployment
authorizations when eventually selected. No production migration is included.

## Release & QA Tracker (separate stacked review)

The owner-authorized source is the existing private ChatGPT Site:
https://jupiterbd-erp-release-tracker.considerategourd2.chatgpt.site/

When this separate review is selected for release, configure the existing
owner installation's server-only Worker variable
`SYSTEM_HUB_RELEASE_TRACKER_URL` to that exact URL. It is unset by default in
source and this review does not set a production variable. With no valid HTTPS
ChatGPT Site root URL configured, nav and direct API access stay OFF. Do not
publish this config to any customer's installer or public browser bundle.

The unlocked owner section opens the separate Site explicitly, in its own tab
with no opener or referrer. It does not iframe, prefetch, or pull its database,
and passes neither session tokens nor ERP business data. The existing Site
retains its own authentication and sharing settings. Tracker entries (PRs,
branches, build/preflight/QA, runners, migration/recovery, Cloudflare versions,
previews, issues and workflow status) remain the Site's separately maintained
records, not proof of live ERP deployment.

The user may explicitly check the currently responding Worker's exact
`X-Jupiter-Release-SHA` header through the existing owner-PIN System Hub API.
Only a successful response with a validated 40-character Git SHA is shown.
This is identity evidence, not CI, QA, recovery or Cloudflare version evidence.
Native persistence, GitHub/Cloudflare evidence connectors and Site database
synchronization would require their own separately qualified authorization,
review and data boundary; none is added here.
