# Missing Client ID: local review draft

A provider receipt without a Client ID stays in the existing unmatched queue.
The local review service validates an explicitly chosen customer and payable
invoice; it never searches by payer wallet to assign money automatically.
One authorized staff member records a proposal and another may accept or
reject it with a reason. The review is an audit record, not a settlement.

| State | What it authorizes |
| --- | --- |
| Pending review | A proposed customer and invoice only |
| Review approved | Approval of the proposed assignment only; no money posted |
| Review rejected | No assignment; a new proposal may be submitted |

No route, scheduled job, provider credentials, migration, financial write, or
router command is added. An approved review does not consume the underlying
unmatched receipt or make the invoice Paid. Current intake, Paybill,
settlement and renewal code is unchanged.

## Evidence expected from a future adapter

The provider contract is not inferred. After the merchant config is supplied
and approved, an independently verified server adapter must atomically record
the unmatched receipt and reserve the existing normalized reference, with
an immutable system audit attestation tied to the receipt. This prototype
expects `payment.unmatched.webhook_verified` and an exact tenant,
gateway, registered merchant account, provider transaction reference,
amount in paisa and currency. It does not write those attestations. A staff
note, SMS, callback body, or a similarly named legacy audit event is not
verification. A future integration must confirm the actual merchant contract,
link the verified evidence and registered merchant, and provide a separate
authorized posting handoff to the existing financial pipeline; do not switch
this test draft on to collect real money.

## Run locally

```sh
node --test scripts/test-missing-client-webhook-review.mjs
```

In-memory SQLite tests cover replay, separate staff decisions, Branch/POP
and merchant scope, explicit invoice ownership, insufficient balances,
stale reservations and missing/mismatched proof. They verify no payment,
settlement, ledger, invoice, expiry or router write is made.
