# Primary installation email delivery

This is a review-only rollout contract. Do not activate a provider before the
exact release and its free-plan limits have been verified. No domain, sender,
credential or recipient value belongs in the repository.

## Transactional account email

The primary Worker uses a dedicated sending-only Resend secret, rather than
the invoice sender's credential. Configure these Worker values only through the
approved release/settings path:

- `OTP_EMAIL_ENABLED`: deployment provisioning gate, absent or false retains the legacy flow. The owner must separately enable the managed Email lane in the existing Email Settings UI; no default sends.
- `OTP_RESEND_API_KEY`: secret restricted to the verified sender domain.
- `OTP_RESEND_FROM`: verified sender email address.
- `OTP_EMAIL_FROM_NAME`: configurable owner brand display name, editable in
  ERP Email Settings. It changes only the display label, not a verified address.
- `OTP_EMAIL_DAILY_CAP`: deployment ceiling 1–40, default 40. The ERP Email Settings limit may lower it; atomic reservation in the existing
  installation settings table. Failed and uncertain provider attempts consume
  the reservation. Provider account quotas still apply.
- `OTP_EMAIL_CF`: optional future native Cloudflare Email Sending binding.
  This review does not add a production or preview binding. The alternative
  uses private `OTP_CLOUDFLARE_ACCOUNT_ID` and `OTP_CLOUDFLARE_API_TOKEN` secrets
  scoped to Email Sending Write on the owner account only. Use one transport,
  never both for the same notification. No credentials are stored in source.
- `OTP_CLOUDFLARE_VERIFIED`, `OTP_CLOUDFLARE_FROM` and `OTP_CLOUDFLARE_RECIPIENTS`: delivery-evidence flag, optional verified sender
  and exact comma-separated verified destinations. Leave unset until delivery
  has actually been verified. Free Cloudflare mail is not an arbitrary-recipient
  substitute for Resend.

The dedicated route handles verification and unified account recovery, not invoices.
Keep the merged opaque request ID and six-digit password recovery, login ID
lookup, rate limits, token consumption and account revocation. No legacy reset
links are reintroduced. Login ID messages are restricted to accounts whose
recorded contact actually matches the supplied mobile/email, not a login that
happens to look like a contact. A managed provider unknown outcome keeps the
current challenge valid until its normal expiry, without sending another mail
or SMS. Users receive recovery only at their recorded address. Cloudflare failover is
allowed for a documented Resend 429 rejection and a destination on the explicit
verified list; an uncertain submission never initiates another email. The
primary credentials and binding are stripped from hosted ISP request contexts.
Preview and the commercial installation do not get the sending lane. Cloudflare activation remains a separate verified provisioning step. Native
binding is optional; private REST credentials avoid a public infrastructure
config change. Only accepted or queued status is recorded as acceptance;
that is not proof of final delivery.

## Activation checklist

1. Validate the exact code with synthetic inputs only, including browser recovery
   and tenant isolation. Preserve the required QA, current-base and release gates.
2. Create and securely store a dedicated sending-only key; never use an OTP test
   key, another installation's sender, or the billing key.
3. Verify the free plan and explicit recipient rule; leave the Cloudflare lane
   unavailable if delivery remains unconfirmed. Do not upgrade a paid plan.
4. Enable the owner installation only. Verify the expected version, bindings and
   registered-address recovery using an owner-authorized single recipient.
5. For billing and other modules, use separately authorized notification types
   with default OFF, explicit recipient preference/consent, a new-event cutoff,
   bounded durable deduplication, no historical replay and redacted status logs.
   Never let notices modify billing, payments, router state or staff records.

## Notification rollout scope

| Domain | Notification types | Status of scope |
| --- | --- | --- |
| Identity | Email verification, staff/client password recovery | Review candidate |
| Client lifecycle | Registration/welcome, activation, expiry, renewal, package change | Separate review required |
| Billing | Issued invoice, confirmed paid receipt, unpaid reminder | Separate consent/activation review |
| Service | Support ticket, maintenance and outage status | Separate review required |
| HRM | Attendance, leave and payslip notifications | Separate review required; sensitive content must not be included in plaintext |
| Owner operations | Security and system error alerts | Separate review required; do not include secrets or personal records |

Each domain requires its own server permission checks, notification template,
ON/OFF, rate limits, outcome/history and tests. One failed module may not prevent
another from functioning. A queued or unknown provider outcome is not a
confirmed delivery. Do not turn on all senders in a single uncontrolled release.

The separate all-ISP rollout must use tenant-resolved dedicated provider
configuration and isolated immutable claims, rather than sharing this primary
installation's sender, secret or quota. Hosted and dedicated tenant activation
requires separate sender verification, consent and exact tenant-bound QA.
