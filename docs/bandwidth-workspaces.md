# Bandwidth Buy and Sale workspaces

The existing `/modules/bandwidth-buy` and `/modules/bandwidth-sale` bookmarks remain valid. The staff sidebar derives both groups from the existing, authorized menu nodes; it does not create a new grant or revive an OFF ancestor. Presentation uses JupiterBD's own theme and built-in EN/BN labels.

## Workflow

- **Buy:** Item, Item Category, Provider and Purchase Bill. The service catalog carries a code, unit, VAT rate and account mapping. Provider information is tenant-bound. Purchase bills snapshot items, quantity, unit rate, tax and service dates. Posted finance documents must remain immutable; correction/reversal retains history. Do not treat a discount as a cash payment.
- **Sale:** POP billing profile, Sales Invoice, Bill Collection and Recurring Invoice. POP identity and reseller references remain separate from the existing customer portal and wallet accounts. A sales invoice establishes a BW receivable; receipts reduce it once, after authorized approval. Do not invoke retail customer settlement or router renewal from a BW receipt. Repeated recurrence attempts must not create duplicate invoices for the same template and month.
- **Calculation:** integer paisa, thousandths of a unit, VAT in basis points. For daily billing, inclusive service days are divided by actual days in the billing month. For a synthetic 10 Mbps at BDT 100/Mbps, 5% VAT, 15 days of a 31-day month, the line total is BDT 508.06. Tax and total are rounded using the shared helper, never a browser-supplied total.

## Boundaries

Do not import legacy customer/provider data, financial balances, credentials, contact details, or attachments into fixtures or source control. Existing provider, reseller, POP, retail Billing, Payments, inventory stock, RouterOS, BTRC reports and wallet tables must not be overwritten or silently adopted. Legacy balances require separately approved reconciliation and a migration plan, not an opening balance edit.

The schema additions are subject to exact SQL review, digest pins, migration rehearsal, configured installation identity, backup and owner-controlled activation. A PR build or merge is not authorization to execute a production migration. Do not advertise complete workflow parity until the relevant financial, permission, recurring, and browser checks have been exercised. Any operations not supported by the reviewed accounting and credential boundaries must fail closed with honest UI feedback.

## Review limitations

- Buy currently assigns a primary category; provider logos and bill attachment uploads are not implemented. Item income/expense mapping is reference metadata, not arbitrary journal routing. Discount correction is limited to an unpaid VAT-free bill with the appropriate finance permission.
- Sale currently links an existing physical POP and optional reseller rather than creating a second network identity or portal login. Collection supports cash; taxable invoices are full-payment-only with an explicit accounting return note. Recurrence is manually previewed and run, not an active production scheduler. External portal credentials and uploads are not included.
- The existing workspace route loaders now enforce live cascading permissions, explicit export authorization and redacted authorization audit; denied actions return HTTP 403, and absent migration schema returns a specific 503. Synthetic route, migration rehearsal and privacy checks are required; exact integrated Build and browser review (mobile and both themes) remain necessary. The candidate is not a production release; no old records are migrated by these changes.
