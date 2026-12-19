# Enterprise Inventory setup foundation

This change adds the setup foundation, not a production-ready Enterprise release. Do not apply the migration to live D1 on the strength of this change alone.

## Isolated validation

Run `npm ci`, `npm run typecheck`, `npm run build`, `python scripts/test-enterprise-migrations.py`, and `node scripts/test-enterprise-contracts.mjs` from the repository root. Use a new local Wrangler persistence directory with `d1 execute DB --local --persist-to <isolated-directory> --file migrations/enterprise/0001_inv_setup.sql`; never use the production binding remotely for these tests. Apply the same file again to check idempotency. Do not apply the entire legacy migration directory as an Enterprise migration.

## Setup UI in an isolated ERP installation

1. Sign in as an installation-wide administrator. A centrally managed installation also needs an explicit `feature.inventory_setup` policy admitting access. Branch/POP-scoped administrators are denied.
2. Open **Settings → Master Settings → Enterprise Control & Setup**. The shortcut is hidden when the setup schema or applicable entitlement is unavailable.
3. Enter the business name, currency symbol and time zone, then preview and publish. The POS switch controls an optional business-name label on the existing POS only. It does not change existing receipt currency, time zone, numbering, prices, or stock behavior.
4. Add and activate/deactivate master-list entries, vendors, warranty policies and categories. These are setup records; the existing inventory, payment, or accounting paths do not consume them yet.

## Public invoice verification in isolation

After the setup migration and the existing POS schema are present, apply `migrations/enterprise/0002_inv_public_tokens.sql` to the same isolated database. Publish the business profile and enable **Public POS invoice verification** in **Master Settings → Enterprise features** as the platform owner. Open a sales invoice in the existing POS and use **Issue link**. Keep the resulting link private except when intentionally sharing it with the customer. Reissuing or revoking a link invalidates its old token. Switch the feature OFF to suspend all public reads. The page verifies limited sales invoice metadata only; it does not render a printed QR code or expose warranty or online payment.

The release still requires the remaining Inventory/POS, EMI, QR, finance, HRM, backup, license and standalone integrations, integrated tests, verified recovery, and an exact artifact that passes the production checks. No automatic live release entry point is added here.

## Inventory CRM, promotional campaigns and POS receipt branding

Apply `migrations/enterprise/0003_inv_crm.sql` only after the existing POS document/line schema and Enterprise setup schema have been verified. The migration adds tables and triggers; it does not update existing invoices or attempt to deduplicate old buyers by name. Run `node scripts/test-enterprise-contracts.mjs` with an isolated SQLite fixture; its outbound gateway is stubbed.

- **Point of Sale → Customer CRM:** create a customer with an international phone number. Only installation-wide admins with POS permission can access CRM data. Search by name or phone to open the profile or attach a customer to a new sale. Record a gift explicitly on a zero-price line; optionally choose a warranty policy to snapshot its name and expiry on the sale. Amount collected is optional CRM evidence at checkout, not a payment transaction. Unrecorded collections are shown as unknown; there is no later settlement integration in this change.
- **Customer CRM → Promotional Campaign:** confirm channel-specific customer opt-in. Choose all opted-in customers, a product, or recorded dues; preview and confirm one bounded batch at a time. For now, live sends require an isolated installation and an approved preconfigured `custom_bd_http` or `whatsapp_qr_api` vault gateway. Do not use Meta free-form messaging for promotional blasts. A gateway acceptance is not a delivery receipt. Preserve opt-out records and investigate unknown submissions rather than replaying them.
- **Master Settings → Enterprise Control & Setup → POS receipt branding:** preview and publish an optional primary accent, header, footer, and uploaded logo. The ERP-wide theme and legacy invoice branding remain separate.

### Inventory CRM permissions

Apply `migrations/enterprise/0004_inv_campaign_permission.sql` after the existing ERP permissions schema. It registers `inventory.campaign.manage` without granting it to existing roles. In **Staff Permissions**, grant it only to approved campaign operators. They still need installation-wide admin scope, `inventory.pos.manage`, `roles.manage`, and `billing.create_invoice`; the same checks govern the tab, preview, send and promotional consent. Receipt branding requires installation-wide admin scope and the existing `settings.invoice_brand.manage` permission. The published branding still displays on POS receipts for staff who can view the invoice; permission to view a receipt does not allow editing the branding.

### Industry catalog preview

Apply `apps/control-plane/migrations/2026-12-19-inv-industry.sql` only to the master registry. Apply `migrations/enterprise/0005_inv_industry.sql` once using migration history on the ERP database after Enterprise setup; the optional snapshot column is not an authorization source. With the existing Master Access identity, open `/tenants/industry-presets`, then **Load or upgrade unedited starter presets**. The starter catalog has 25 industries, 216 category entries and 1,160 examples. It upgrades only exact matches of active, unedited legacy presets; it does not replace edited presets or rewrite assignments. Assign an industry or **Fresh / Blank Start** to an existing tenant. Blank Start never supplies samples or reveals other industries. In a centrally managed installation, an installation-wide POS admin can open **Master Settings → Enterprise Control & Setup → Industry catalog**. The catalog always checks the active central license and assignment, even for a directly requested URL. `ALL_ACCESS` is an explicit master assignment. The **Sync assigned industry to setup** action writes only a local display snapshot.

Use **Add missing categories, units and warranty policies** to import the selected preset's setup defaults into that tenant. The import does not overwrite matching rows, reactivate disabled rows, or create stock. Reimporting reports only the number of new rows. If an industry is later reassigned, previously imported setup records are retained; the previous master preset is no longer available to preview or import.

Apply `migrations/enterprise/0006_inv_products.sql` after the existing POS documents, lines, stock and ledger migrations. Use **Add sample products to POS** to set purchase price, selling price, and opening stock in a selected branch. Repeat import skips matching tenant/industry/source keys. Opening stock uses the existing POS purchase receipt and stock ledger, not a second balance. Under **Imported products**, edit names, categories, units, prices, and PNG/JPEG/WebP images (up to 40 KB). Edits do not rewrite receipts. Adjust additional stock through the existing stock receipt flow.

The **Product price and opening stock sheet** accepts the downloaded four-column template as CSV, Excel, or text-based PDF. After preview it imports only approved preset keys and never overwrites existing rows. It does not import arbitrary products, serials, customers or dues, and does not provide an import undo. Starter pictures are category illustrations. Industry feature tags are not deployed workflows.

### Inventory navigation transition

The Inventory & POS sidebar uses the existing stock/serial and POS routes. Obsolete Purchase, Assets and Sales & Service shortcuts are retired from new and published navigation; existing URLs and stored layout keys are retained for compatibility. CRM and Enterprise Setup are exposed only for eligible installation-wide admins and available schema. Existing POS purchases, sales, serial records and imported opening balances still require `inventory_items`, `inventory_pos_documents`, `inventory_pos_lines`, `jos_inventory_branch_stock`, `jos_inventory_serial_units` and `jos_inventory_stock_ledger`. Do not drop/reset these tables or delete their migration history. A physically separate fresh inventory implementation would need its own complete receipt, reconciliation and consumer cutover before any legacy decommission.

### GitHub Actions release gate

The inventory migration-check workflow rehearses the ERP inventory schema and the separate registry seed on isolated databases. It has no production credentials or write steps. The existing emergency release is manual and does not apply these Enterprise migrations or deploy a registry Worker. Do not enable deployment on push or dispatch the older inventory-only migration for this suite.

A production run requires the exact reviewed candidate, verified production ERP and separate `CONTROL_DB` account/database bindings, verified backups and isolated restore evidence for both targets, and staging verification of the registry Worker and its Access policy. Follow the existing owner-approved release path, checking for overlapping Cloudflare deploys before activation. Apply ERP migrations in order, tracking `0005` as a one-time nullable `ALTER TABLE`; registry SQL and starter seeding belong only on `CONTROL_DB`. Verify registry counts and unchanged assignments, and confirm the deployed ERP release SHA on the configured origin. Local fixture success is not proof of production credentials, backup, restore, binding, or traffic activation.

For `owner_standalone`, use the ERP's separate `CONTROL_DB` binding without changing `PAYMENT_POLICY_MODE` or adding a `PAYMENT_POLICY_DB` binding. The existing platform owner check gates catalog administration and import. No tenant or license row is needed or seeded for the owner. Ordinary POS operators can only use products already imported into their authorized POS context, not browse the master preset catalog. The centrally managed path continues to require a valid central license and assigned industry. Seed the preset table only; do not promote the staging registry or seed active license records.