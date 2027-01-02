# JupiterBD ERP

## Configurable interface

Use the ERP shell's Normal and Dark modes throughout staff menus and pages. Integrate new menus, sections, cards and fields with the shared appearance settings. Give new controls stable names or menu keys for individual color and background overrides. Keep field ordering, visibility, validation and section editing available to authorized staff where the workflow allows customization. Enforce permissions and validation on the server. Preserve data already stored against a field. Show a local preview before publishing interface changes.

## Default staff theme

Use the shared Appearance Studio tokens and staff shell for staff pages. The default gradient is JupiterBD Blue (#0088CC) to Purple (#7A2382). Default navigation uses #10233F and #13294B, with #F3F6FA behind white cards, #E2E8F0 borders and 12–14 px corners. Keep tenant overrides, dark mode, per-role visibility and existing router, payment and form controls intact. Render traffic charts only from recorded samples. Run the brand and responsive browser regression checks when changing the shell or a staff workspace.

## Future UI changes

Follow the permanent JupiterBD brand and layout rule in AI_RULES.md on every UI change without a reminder. Match the approved Dashboard, Sidebar and menus using shared components and theme tokens. Preserve tenant overrides and verify desktop and mobile in both themes. Include visual regression evidence in the PR.

- Preserve the logo-derived Cyan–Plum gradient and palette from the existing central brand tokens (`--jos-logo-cyan`, `--jos-logo-plum`, `--jos-connector`). Do not hardcode a replacement palette or flatten semantically distinct chart, KPI or status categories to one color. A published layout, background, font or unrelated revision does not itself select new brand colors. Honor deliberately saved tenant and per-card color overrides without changing the meaning of status/chart legends. Keep Pending orange, Active/Online/Paid green, Blocked/Offline/Unpaid red, Inactive grey, Left purple, Free blue, and unknown/unavailable neutral; separate Discount and Due by meaning. Verify distinct computed colors, readable text/marker contrast, matching chart legends, unchanged authorized data and responsive Light/Dark layouts on desktop and mobile in EN/BN with the canonical Brand regression; do not create duplicate CI.

## Own brand only

Use only JupiterBD ERP, JOSLink and the tenant's own configured name in code, comments, identifiers, API names, database tables, UI text, documentation and plans. Never write the name, link, copyright line or branding of another ISP ERP or reference platform there; describe the behaviour instead. Do not hardcode a tenant name. Keep the licence notices of open-source dependencies.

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
- Browser QA must create and validate the canonical synthetic evidence directory before tests, verify every generated source file against the complete SHA256 inventory, retain the exact-tree 1-day compact success report (full inventory, outcomes, metrics and required original screenshots; not full screenshot archive), preserve complete evidence for failures, and use the same normalized path for generation, verification, storage and the blocking evidence gate. Measure complete compressed evidence before quota admission; retry only classified transient errors (at most three attempts with backoff), reconcile an ambiguously accepted upload by exact verified artifact, and never bypass missing, tampered or over-budget evidence. The primary GitHub Actions artifact inventory ceiling is 500 MB (495 MB admission with an additional 1 MB packaging reserve; cleanup targets 450 MB using only disposable QA evidence). Preserve signed releases, recovery backups, and the 30-day Android release manifest. This repository-local budget does not change the account-wide GitHub allowance or the D1 storage guard.


## Release status polling and duplicate work

- When ChatGPT, Codex or any agent opens, updates or merges a PR while GitHub CI and/or Cloudflare build or deployment is active, check the relevant exact commit, run and Worker version together in one consolidated status poll no more frequently than every five minutes. Do not busy-loop or create duplicate builds, test runs or deployment attempts.
- Stop polling when the tracked work reaches a terminal state and report the actual meaningful progress or blocker. A fresh direct owner request or actionable event may justify an immediate check; do not repeatedly inspect unchanged idle systems. Preserve every mandatory QA, approval, evidence, recovery and deployment safety gate.
- On the same exact commit, tested tree, workflow inputs and lock, retry a classified transient failure through GitHub's failed-job or specific failed-job re-run, not all jobs or a duplicate run. Preserve successful unrelated jobs; rerun only the failed jobs and provider-required dependent checks. Never retry a deterministic assertion repeatedly to get a green result. When code or tests change, require fresh affected dependency checks and mandatory core/security, with complete QA for unknown, shared, sensitive, test/workflow or schema changes. Do not reuse failed, stale, missing or different-tree evidence; retain the existing complete PR and release gates. If the failed job contains multiple tests, GitHub cannot retry an interior step; do not invent a successful prior step receipt.
- Before the initial PR push and any fix that changes UI imports, routes or dependencies, enumerate the actual workflow-selected affected QA groups and all strict VM fixtures that directly or transitively load the changed modules. In the exact pinned Linux/Node/dependency environment, run the complete affected group command chains locally, including commands after an earlier failure, and record every command and result. Resolve the discovered failures together and reverify affected results before pushing; do not make successive one-error pushes after testing only the last reported failure. Fast preflight alone does not establish full group coverage. If the environment, dependency scope or complete group cannot be verified, explicitly report the limitation and require the existing canonical full fallback; do not claim complete QA. The same-SHA/tree transient failed-job retry rule applies only to unchanged inputs; a new commit requires fresh evidence for affected inputs plus all mandatory safety gates.

- Use `node scripts/smart-test.mjs --plan-module <base-sha>` before pushing to enumerate the canonical affected job inventories (including Monitoring Native/Brand/Cross-list and dependent VM fixtures); `--run-module` is native feedback only, not completion of those whole job chains. Preserve fresh core/security and full fallback.

## স্থায়ী আর্কিটেকচার নিয়ম (Permanent Constitution)

মালিকের নির্দেশ, ২ জানুয়ারি ২০২৭ (Asia/Dhaka)। Owner's permanent architecture rules; they apply to every task in this repository.

### ১. ১০০% নো-কোড System Hub নিয়ন্ত্রণ (Zero Hardcoding)

- সব পেমেন্ট গেটওয়ে (bKash, PayBill, Nagad, Upay, SSLCOMMERZ ও ভবিষ্যতের যেকোনো গেটওয়ে), সব SMS গেটওয়ে (Masking/Non-Masking, Operator-wise rate), এবং সব বাহ্যিক API (MikroTik, OLT, WhatsApp, Email, Webhook, Proxy/Relay)-এর URL, Port, IP, API Key, Secret, On/Off সুইচ, এবং হেলথ স্ট্যাটাস সরাসরি **System Hub** UI থেকে নিয়ন্ত্রণযোগ্য হতে হবে।
- কখনোই কোনো IP, URL, Port, Gateway সেটিং বা ISP-নির্দিষ্ট তথ্য ব্যাকএন্ড কোডে হার্ডকোড করা যাবে না।
- প্রতিটি Payment ও SMS রিকোয়েস্ট কোন আউটগোয়িং IP দিয়ে যাচ্ছে (সরাসরি নাকি Proxy দিয়ে), তার রিয়েল-টাইম লগ এবং Sandbox/Live UAT টেস্ট ও রিপোর্ট ডাউনলোড টুল System Hub-এ স্থায়ীভাবে থাকতে হবে।

### ২. মডিউল আইসোলেশন (Independent Modules)

- সিস্টেমের প্রতিটি মডিউল (Billing, Clients, MikroTik/OLT, SMS, Payment Gateway, Inventory, BTRC Reports, System Hub) সম্পূর্ণ আলাদা ও স্বতন্ত্র থাকতে হবে।
- একটি মডিউলে কোনো এরর, লোডিং সমস্যা বা কাজ চললে তা যেন অন্য কোনো মডিউলের স্বাভাবিক কাজ বা সাইটের মূল কার্যক্রমে কোনো বাধা না দেয় (Error Boundary ও Fail-safe আর্কিটেকচার মেনে চলতে হবে)।

### ৩. সুপার-ফাস্ট পারফরম্যান্স ও স্পিড নিয়ম

- সাইটের প্রতিটি পেজ ও মেনু ক্লিক যেন ১ সেকেন্ডের মধ্যে লোড হয়।
- অপ্রয়োজনীয় বারবার ডেটাবেস কোয়েরি (N+1 বা প্রতি ক্লিকে পুরো লেআউট রিলোড) এড়িয়ে চলতে হবে, প্রয়োজনীয় ডেটা ক্যাশ (KV/Memoization) করতে হবে এবং ডেটাবেস লোকেশনের (Singapore) সাথে সামঞ্জস্য রেখে দ্রুতগতির কোড লিখতে হবে।
- লিস্ট বা ভারী পেজে একবারে সব ডেটা না এনে Pagination বা Lazy Loading ব্যবহার করতে হবে।

### ৪. GitHub-এ দ্রুত কাজ শেষ করার নিয়ম (Fast CI & PR Workflow)

- ছোট বা মাঝারি কাজের জন্য ভারী `ERP Preflight` (যা ২-৩ ঘণ্টা নেয়) ট্রিগার না করে দ্রুতগতির `Validate ERP Build` এবং নির্দিষ্ট মডিউলের টেস্ট চালাবে।
- একই PR-এ নতুন কমিট পুশ করলে আগের পেন্ডিং বা চলমান CI রান স্বয়ংক্রিয়ভাবে বাতিল (Concurrency auto-cancel) হবে।
- আগে থেকে থাকা কোনো ডেটাবেস টেবিল, কলাম, সেটিংস বা চলমান ফিচার নষ্ট বা ওভাররাইট করা যাবে না।
