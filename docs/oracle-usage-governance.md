# Optional Oracle Cloud governance snapshot

An owner can view an independently staged Oracle Cloud usage and cost export in
**Storage & Retention Control**. This is read-only and optional. It does not create
an OCI API identity, collect live metrics, apply quotas, or claim Free Tier
eligibility or idle-reclamation status. Missing or invalid evidence is Unknown.

An approved external exporter must sign the exact UTF-8 bytes of
`jupiter-oci-governance-v1`, a newline, and the JSON payload with its dedicated
Ed25519 key. Provision the raw public key (64 hex digits) and detached signature
(128 hex digits) as `OCI_GOVERNANCE_PUBLIC_KEY` and `OCI_GOVERNANCE_SIGNATURE`.
Stage the exact JSON as `OCI_GOVERNANCE_PAYLOAD` and the separately approved
non-secret tenancy alias as `OCI_GOVERNANCE_TENANCY_ALIAS`. Keep the signer
private key outside ERP. There is no browser upload or signing operation.

The payload must match the ERP installation tenant and the approved alias, use
`source: "oci-read-only-export"`, include `observed_at` in canonical UTC ISO 8601
with milliseconds (no future timestamp, at most 24 hours old), and use a
`period` matching its observation month (YYYY-MM). Use integer usage and
allowance in each `metrics` entry. OCPU and memory GB-hours are thousandths,
egress is in bytes for the reporting month, and boot/block volume bytes are
observations at snapshot time. Never substitute guessed allowances. A missing
value is Unknown. OCI Usage API cost, if supplied, must declare
`source: "oci-usage-api"`, the same period, USD, and a nonnegative integer
`amount_usd_micros`. This is shown as a cost estimate, not a finalized invoice.

Use official [OCI Cost Analysis](https://docs.oracle.com/en-us/iaas/Content/Billing/Concepts/costanalysisoverview.htm)
and [resource availability](https://docs.oracle.com/en-us/iaas/tools/oci-cli/latest/oci_cli_docs/cmdref/limits/resource-availability/get.html)
as inputs only when the tenancy owner provisions trusted read-only export access.
An exporter, live scheduling and production provisioning are not supplied by this change.
