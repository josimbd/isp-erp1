# Master Settings: role-separated directory
The Master Settings directory retains the published route keys, bilingual titles, and existing URLs. Six headings have a fixed order; only eligible published links are included. Mobile app links are excluded, not disabled. Existing download and app routes are unchanged. The bKash v1.4 setup link is separate from legacy merchant settings. Search settings finds the setup by “Outbound API”, “Pay Bill”, and “বিকাশ পে বিল” when the link is allowed; these aliases do not add a global search result or override visibility.

- Platform-only access requires the standalone platform installation, an active unscoped Super Admin and the existing route-specific permissions. A managed ISP’s local Super Admin or wildcard grant is not platform ownership. License management keeps its additional authority-domain check.
- A managed ISP can receive the narrow tenant-owned full UI Studio surface via an active central subscription control `feature.tenant_ui_studio=default_on`, with local OFF still respected. This does not delegate shared collector, storage, recovery or license administration. There is no automatic delegation from generic brand, backup, or other module permissions. Tenant Theme, Dictionary and localization remain on the existing URLs with separately scoped operations.
- The Vendor MIB URL continues to work for eligible tenants as a published read-only catalog. Core host/proxy administration and infrastructure preflight stay owner-only; enrolled-machine callbacks and tenant-scoped telemetry retain their existing auth. Existing tenant backup UI remains available separately.
- Existing URL paths, database schemas, production writes, secrets and theme tokens remain unchanged. No data migration is required.

## Verification
- `npm run typecheck`
- `node scripts/test-master-settings-isolation.mjs`
- `node scripts/test-master-settings-workspace.mjs`
- `node scripts/test-master-settings-groups-browser.cjs` with installed Playwright/Chromium
- Existing sidebar, payment logo, PayBill default-OFF worker smoke and frozen-boundary guards.
- The canonical Node 22 Cloudflare upload-only build is a separate release gate. Do not activate traffic or change any production runtime binding as part of validating the candidate.
