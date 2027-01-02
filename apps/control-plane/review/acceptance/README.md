# Stage1C acceptance evidence review (default OFF)
Separate issuer ERP DB / CONTROL_DB companion proposals, no manifest.
The existing legacy outbox and receipt reserve exact verified references.
A future approved acceptance-time policy can explicitly record the first
server-side successful verification instant (verified_at), not claim the
provider's original payment time. Only the existing admitted live merchant
callback/inquiry verifier may supply authenticated evidence. Its legacy
paid_at_ms is retained for compatibility in this candidate. Renewal begins
at max(first acceptance, previous expiry), never redelivery time.
An issuer D1 batch must insert original outbox and immutable quote extension;
read both on retry, reject missing/conflicting extension, never reconstruct
a prior record. A separate CONTROL_DB batch inserts original receipt and
quote extension; both rollback if any guard fails. If interrupted, replay
the identical issuer pair, never a second renewal or new charge. The existing
receipt CAS checks previous expiry. Duplicate/late/unknown references require
reconciliation, not a manufactured settlement.

This review is not a new payment engine, not an authentication boundary, not
a registered route. SQL companion trigger alone cannot enforce atomic
parent/child insertion across all callers; existing workflow must be reviewed
and modified to write both in guaranteed same-DB batches. Stage1B order HOLD
remains unchanged, registration HOLD remains unchanged. Real provider
acceptance policy, two-DB deployment identity, rollback and exact Node22 QA
require separate owner approval. No provider event, live migration, charge,
registration, ERP lock or release happened.
