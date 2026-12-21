# Shared Monitoring roster and SMS review candidate

Base: main `ba4cfbea204315296cf3e541ec10287dcb27bccf`. This is a review-only
candidate, not a deployment or production migration.

## Changes
- Use one staff/tenant-scoped personal roster preference for the three flat
  operational views. Legacy Monitoring preferences are adopted only on first
  use. Retire the older per-list local UI preference keys; do not delete D1,
  customer data, encrypted credentials, recovery files, or backups.
- Soft theme-driven rail/header, workspace and table headings; native table
  pre-hydration fallback and measured pinned cells. Client and Monitoring
  membership is unchanged; Billing only includes existing non-cancelled
  invoices for the chosen month, under its previous account and access scope.
- Standalone SMS uses the existing route/API, master SMS switch, gateway
  encryption and send claims. Existing SMS settings are not migrated or
  overwritten. The legacy SMS Management route redirects to the module.
- Fix malformed Unicode navigation labels and extend the BN/EN dictionary.
- Add targeted isolated browser checks and update billing scope regression
  assertions for the owner-confirmed membership change.

## Read-only production SMS inventory
The schema contains invoice_notifications, notification_settings,
notification_outbox, customer_notification_consent,
invoice_notification_queue and mfs_personal_sms_logs. The latter is payment
evidence and must not be treated as outgoing SMS. Existing settings key
inspection found the SMS master setting and no saved SMS vault profile in
this installation; four SMS-settings audit records were present. The new
view uses the existing settings-backed encrypted vault if configured.
No production SMS or provider connection was attempted. Provider endpoints
must be independently approved and the existing SMS vault must be provisioned;
a provider accepting a request is not proof of phone delivery.

## Remaining acceptance work
The static scan of 396 TSX files identified 2,599 literal English-looking
JSX text/label occurrences, 385 exact dictionary matches and 1,987 unique
unmapped candidates. Some are proper names, technical terms or intentional
English. This is an inventory rather than a declaration that all pages are
translated. The review covers navigation and the affected roster/SMS controls,
not complete translation of all 396 files.
SMS event template drafts are persisted but new automatic dispatch wiring
for all six events remains pending; legacy invoice/suspension notifications
are unchanged. Manual sending uses existing authorized customer contacts
and bounded batches, including search, POP and due filters. Custom arbitrary
numbers, provider-specific balance and delivery receipts, and a fully
automatic active-provider route are not complete; do not interpret them as
available. Existing MFS, payments, billing, and MikroTik behavior is not
modified by this SMS review.
