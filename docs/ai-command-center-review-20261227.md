# AI Command Center — review only
Base: `main` f5c65735d424364ddb1b64a5493ff7d29c411275. This review is not a live release; the Optical Distribution review is independent. No production D1 migration, actual provider call, real email/WhatsApp, token provisioning, runner configuration, or cloud deployment is authorized here.

## Architecture and guardrails
- New tenant-local tables, composite tenant-scoped relations, migration defaults OFF. Existing PostgreSQL/SQLite/D1 tables, billing, PPPoE and collector transport behavior remain unchanged. The separate control-plane migration supports proposed versioned global rules and explicit tenant grants, not cross-tenant private memory.
- Entitlement `ai_support`, explicit central AI feature grant, installation identity, existing cascade/RBAC and unscoped tenant settings administrator gate. New permissions: ai.command.view, configure, operate, approve, history, release. All operational routes independently enforce the module switch; configuration is owner-only while OFF.
- Tenant/record/config-bound AES-GCM envelope via existing codec and dedicated root secret. Key/token values are write-only; no raw prompt or credential enters logs. Missing vault secret fails closed. Existing payment key and provider tokens are not reused.
- Local deterministic D1 approved-rule guidance and starter troubleshooting rules are not a general-purpose LLM. External dispatch, paid use, global synchronization, actual automated repository mutation and deployment are unavailable until independently verified; no code is merged by this branch. Unknown provider cost/availability and unknown prior outcome must not trigger paid fallback.
- External provider payloads must be structurally allowlisted, not merely regex-redacted. Never send raw chat text, customer records, passwords, access tokens, PPPoE credentials, internal URLs, source code or private topology to a third party. Arbitrary configurable endpoints need separate trusted egress/SSRF controls; no redirects.
- Provider models, passwords, IPs, endpoints and tenant names come from owner settings. Google AI Studio Gemini and Google Antigravity are distinct products. Managed Agents requires its documented project/location/authentication context, not a promise that a Gemini key alone works; Copilot SDK has its own authentication, not retired GitHub Models inference.
- Archive settings and immutable receipts are separate from approved solutions and audit. Any future pruning must require same-tenant encrypted archive, verified digest/read-back, idempotent receipt, retention policy and crash recovery. Never discard records merely because a quota or age limit is reached.
- UI uses existing white-label variables, no production logo or color overrides; browser tests use isolated fixtures. No real storage adapter credentials or production content are used by tests.

## Provider documentation
- https://docs.github.com/en/github-models
- https://docs.github.com/en/copilot/how-tos/copilot-sdk/auth/authenticate
- https://ai.google.dev/gemini-api/docs/get-started
- https://docs.cloud.google.com/gemini/platform/build/managed-agents/interact-with-agents
- https://developers.cloudflare.com/workers-ai/platform/pricing/

## Review procedure
1. Review additive tenant migration(s) and central migration separately. No production apply until exact candidate QA, recovery bookmark, verified isolated restore and owner approval.
2. Review `app/lib/ai-command/` and `app/routes/api.ai-command.*` for auth, stored secret boundary, network egress, archival and approval. Inspect `settings.ai-command-center.tsx` and shared component for responsive UI, setup vs runtime controls, and honest connector readiness.
3. Review registry/router/menu/action catalog changes, exact migration hash manifest, and additions to isolated test suite. No runner label changes or bypass of required checks.
4. Only after exact-head required checks pass and production readiness is separately proven, consider merge via existing protected workflow. Do not treat a synthetic local screenshot, preset, config row, or PR as a qualified live connector.
