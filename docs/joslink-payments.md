# Paying for JOSLink software

An ISP whose licence has run out, or was switched off in System Hub, sees a payment
notice at its own address. When the gateway confirms the payment, the licence is
extended and the ISP switches on by itself. Lifetime licences and ISPs never switched
on have nothing to pay. The price is the ISP's custom price, else its package's slab.

## Before release
- Apply `apps/control-plane/migrations/joslink-packages/0004_software_payments.sql` to
  the central database.

## bKash (tokenized checkout)
Set these on `joslink-commercial-erp`, all as secrets. Use your own merchant account.
`JOSLINK_BKASH_MODE` (`sandbox` first, then `live`), `JOSLINK_BKASH_BASE_URL`,
`JOSLINK_BKASH_APP_KEY`, `JOSLINK_BKASH_APP_SECRET`, `JOSLINK_BKASH_USERNAME`,
`JOSLINK_BKASH_PASSWORD`. Without them the notice shows no pay button.

## Another gateway
Add one file in `app/lib/isp-packages/gateways/` that fills in `types.ts`, and list it
in `index.server.ts`. The notice, the records, the licence extension and the scheduled
check need no change. Each gateway needs its own code and merchant account.

## The ISP's own bill page
A running ISP finds its bill under Settings, Software Subscription: total due, monthly
charge, validity, paid invoices and early payment. Only staff with the subscription
permission see it. Invoices are the payments made here. ISPs whose database is on
another account's node do not have the page yet.

## The billing portal
`crm.<base domain>` shows an ISP the same bill. The ISP signs in with its ERP user and
password (Super Admin, or staff with the subscription permission); the ERP's own login
does the check, so second factor and attempt limits apply. It works while the ISP is
switched off. Every hosted ISP on the main account has it without any setup. System Hub,
ISP Packages, can close it for everyone or for one ISP. It needs no new route where
`*.<base domain>` already reaches the Worker.
