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

## Permanent script registration and local preflight

- Every new executable or helper under `scripts/` must be reachable from a real entrypoint: an executable `package.json` script, an active GitHub workflow or runner command, or a reachable existing script that invokes or imports it. Merely documenting a filename or adding it to an orphan exception list does not satisfy this rule. Do not weaken `checkOrphans()` or register a dummy entrypoint.
- Run the actual `node scripts/preflight.js --bail` in isolated Linux with Node 22.18+ (22.x) before pushing. Fix failures before pushing. Preserve architecture, checkOrphans(), full CI, build, security and release gates.
- The owner permits one exception when that local environment is unavailable (for example Windows without Linux). Push only to a dedicated `qa/<topic>` branch in `josimbd/isp-erp1`, then immediately open or update a same-repository PR to main. The PR runs the unchanged preflight in the GitHub-hosted Ubuntu Node 22 job in `.github/workflows/validate.yml`. Keep QA branches isolated from deployment, production secrets, migrations and live services. Never change platform assertions, skip checks, or treat an unavailable local check as passed.
- Before any merge or deployment, verify the latest PR head, tested candidate tree and current base, successful Linux preflight, Validate ERP Build, ERP Preflight and all required QA and release evidence. Missing, skipped required checks, cancelled, stale, failed, or pending evidence blocks promotion. A changed candidate requires fresh verification. This exception gives no direct push to main, other branches, merge or deployment authority.
- Browser QA must create and validate the canonical synthetic evidence directory before tests, verify every generated source file against the complete SHA256 inventory, retain the exact-tree 30-day compact success report (full inventory, outcomes, metrics and required original screenshots; not full screenshot archive), preserve complete evidence for failures, and use the same normalized path for generation, verification, storage and the blocking evidence gate. Measure complete compressed evidence before quota admission; retry only classified transient errors (at most three attempts with backoff), reconcile an ambiguously accepted upload by exact verified artifact, and never bypass missing, tampered or over-budget evidence.
