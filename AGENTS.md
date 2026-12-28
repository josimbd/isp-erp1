# JupiterBD ERP

## Configurable interface

Use the ERP shell's Normal and Dark modes throughout staff menus and pages. Integrate new menus, sections, cards and fields with the shared appearance settings. Give new controls stable names or menu keys for individual color and background overrides. Keep field ordering, visibility, validation and section editing available to authorized staff where the workflow allows customization. Enforce permissions and validation on the server. Preserve data already stored against a field. Show a local preview before publishing interface changes.

## Default staff theme

Use the shared Appearance Studio tokens and staff shell for staff pages. The default gradient is JupiterBD Blue (#0088CC) to Purple (#7A2382). Default navigation uses #10233F and #13294B, with #F3F6FA behind white cards, #E2E8F0 borders and 12–14 px corners. Keep tenant overrides, dark mode, per-role visibility and existing router, payment and form controls intact. Render traffic charts only from recorded samples. Run the brand and responsive browser regression checks when changing the shell or a staff workspace.

## Future UI changes

Follow the permanent JupiterBD brand and layout rule in AI_RULES.md on every UI change without a reminder. Match the approved Dashboard, Sidebar and menus using shared components and theme tokens. Preserve tenant overrides and verify desktop and mobile in both themes. Include visual regression evidence in the PR.

## Human-style code quality and maintainability

- Write clean, modular, production-grade code that fits the existing architecture. Avoid over-engineering, unnecessary abstractions and repetitive boilerplate. Verify the build and affected behavior without breaking working features or unexpectedly altering database schemas.
- Use short, meaningful, domain-specific names such as `getActiveClients`, `calcDueAmount` and `syncMikrotikPppoe`. Avoid verbose names that repeat implementation details and short names that obscure intent.
- Do not add obvious, line-by-line or self-explanatory comments. Keep brief, high-value comments where needed to explain security and access-control invariants (RBAC, tenant isolation, PIN/2FA), financial calculations and idempotency (prorated billing, settlement, rounding, webhooks), and complex network/hardware behavior (MikroTik edge cases, OLT SNMP parsing, BTRC log rotation). Preserve existing meaningful security and operational documentation.
- Write simple, polite and natural Bangla and English messages, button labels, alerts and notifications for Bangladeshi ISP staff and subscribers. Avoid stiff or robotic phrasing. Preserve the central localization approach and strict ON = show / OFF = completely hide behavior.
- These guidelines supplement the existing AI_RULES.md, security, data-preservation and release requirements. Do not waive any existing permission, test or deployment gate for style changes.
