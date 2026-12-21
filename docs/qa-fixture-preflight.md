# JupiterBD ERP fixture preflight

Run this diagnostic on a trusted, isolated QA checkout before starting the existing release build. It checks the canonical Node 22 target. Use a reviewed, dependency-installed tree with the lockfile version of TypeScript and standard Git metadata. Do not supply production credentials, provider settings, writable database bindings or Node preload hooks. No additional package is required.

## Automatic and manual checks

The first npm prebuild command runs fixture preflight for GitHub Actions, other CI builds and pinned releases. Both existing PR validation and Main push jobs call npm run build, including Build-Only. GitHub Actions must provide GITHUB_SHA matching the checked-out commit, including the synthetic merge commit on pull requests. The report is printed as a single JSON line in the build log. GitHub annotations flag warnings and errors. A nonzero result stops the chain before OCR staging, payment-logo validation and Vite. All existing checks remain in place. Existing workflow event, fork and path filters still apply.

Unpinned local builds outside CI retain their usual Node compatibility and print a reminder. From the ERP root on Node 22, run the following commands to collect independent evidence and test the analyzer.

```bash
npm run --silent qa:fixtures -- --sha "$CANDIDATE_SHA" --json
npm run test:qa-fixtures
```

Supply a full lowercase candidate SHA from the QA queue. Capture each exit code independently. Omit --json for interactive inspection. A manual diagnostic without a pin cannot confirm the queue identity.

## Independent QA & Release Manager

- Use the existing QA worker and a fixed argv array with a reviewed script path. Pass the queue SHA unchanged. The CLI also honors VITE_JUPITERBD_RELEASE_SHA and rejects a conflict. It uses local Git metadata only, checks HEAD before and after, verifies each inspected source blob and produces a sorted input digest. No network fetch or tree edit is needed.
- Capture stdout as one JSON object in JSON mode. Keep stderr separate for Node experimental warnings. Retain the exit status, exact expected and observed SHAs, worker architecture, tool digest, input digest, TAP output, run identifier and independent review with the queue evidence. A script checksum must be compared with a separately approved value. The input digest covers inspected paths only.
- Require schema `jupiterbd.qa.fixture-preflight.v1`, stage `fixture-preflight`, matching non-null candidate and expected SHA, all ten focused fixtures and an intact report. Reject missing output, termination, stale identities or a nonzero exit. Show warnings and route reviewRequired to the reviewer. Keep QA and publisher principals separate. No release, approval, retry or live state is written by this tool.
- Exit **0** means no blocking finding in this scan. Read warnings even on PASS. Exit **1** indicates a detected contract or source error. Exit **2** means analysis could not be completed, including missing capabilities, a setup error or a rejected candidate. Never count ERROR, an incomplete run, or skipped work as passed.
- The JSON is a proposed adapter boundary. The reviewed main tree exposes no dedicated Independent QA Manager ingestion API. No service registration, external delivery, timer, GitHub job, API call or publisher change is included.

## Canonical execution paths

| Source | Role |
| --- | --- |
| `scripts/cloudflare-workers-build.sh` | Requires Node 22. The scan reads direct pre-build Node commands, referenced npm scripts and the nested mobile Python wrapper. It never invokes this shell script. |
| `scripts/test-mobile-unified-login.py` | Invokes both geofence and VM login tests. Missing the wrapper would silently lose mobile coverage. |
| `scripts/oracle-deploy/regressions.py` | FULL_QA discovers scripts/test-* and passes --experimental-vm-modules to JS. The added test file follows that convention. The repository's release-mode file alone cannot switch the installed runner. BUILD_ONLY skips long regressions and retains its own checks. |
| `scripts/oracle-auto-deploy.sh` | Keeps typecheck, pre-regression, build, post-regression and all existing deployment controls. No qualification receipt is produced here. |
| `.github/workflows/validate.yml` and `fast-erp-checks.yml` | Preserve PR validation, exact Main build and manual full suites. The shared prebuild hook preserves workflow definitions, release modes, the publisher, freeze records and existing assertions. |

Continue to require all applicable original gates and independent verification. No existing test is replaced, skipped or given a different timeout.

## Scope and interpretation

The analyzer parses test JS and TypeScript, checks literal local dependencies, probes runtime capabilities and links selected ES module graphs without evaluating them. It models explicit TypeScript extensions, TSX, MJS, directory indexes, declaration-only imports, aliases, real exports, side-effect CSS, stub maps, specific CommonJS handlers and free web globals in the SMS contexts. It checks the Daily Collection slice against the loader's AST end. It runs no candidate regex. The TypeScript compiler and Node/Git executables must be trusted. It never installs packages or loads ERP application code for execution.

This is a bounded analysis. A dynamic import computed at runtime, arbitrary loader code, a new mock pattern, all conditional UI branches, complete external package resolution and provider behavior are outside its proof. The canonical command parser recognizes the reviewed command forms, not general shell or Python semantics. New forms require an explicit review and a test. The focused negative controls use in-memory changes to the current fixtures. A reformatted or redesigned fixture may require updating those controls.

A missing ESM binding is a link error even on an unexecuted branch. A partial CommonJS mock may be sufficient for a specific render. The latter produces a warning for dormant SMS members, while missing required controls, guards and modeled branches fail. Runtime tests remain necessary for permissions, audit redaction, financial correctness, real user flows and service behavior. The scanner is independent of D1, SMS/POS providers, Oracle and MikroTik.

## Reviewed fixture corrections

| Pull request | Observed changes | Regression coverage |
| --- | --- | --- |
| [#1074](https://github.com/jupiteronlinebd-oss/isp-erp/pull/1074) | Seven files. Real BN/EN catalog wiring and directory index resolution, billing-status helpers, isolated Nagad history with stronger visibility checks, daily loader boundary, network CSS and router/auth dependencies, and two SMS mock surfaces. | Dependency maps, emitted exports, dashboard graph, explicit stubs, isolated loader end and missing bindings. |
| [#1075](https://github.com/jupiteronlinebd-oss/isp-erp/pull/1075) | The nested mobile test now transforms TypeScript to ESNext / ES2022, checks diagnostics and resolves explicit files and index paths. The earlier strip-only graph rejects a parameter property. | Link-only graph with a shared cache, local file candidates, compiler diagnostics and a strip-only negative control. |
| [#1080](https://github.com/jupiteronlinebd-oss/isp-erp/pull/1080) | URLSearchParams enters the SMS VM. Staff scope obtains the real shared namespace, overrides external effects, expands vault stubs and strengthens Live-switch denials and request-specific, masked audit assertions. | Free globals, synthetic vs real names, stale mock checks and actual SMS route linking. Existing authorization and audit assertions stay in their original tests. |
