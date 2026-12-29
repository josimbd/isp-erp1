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
