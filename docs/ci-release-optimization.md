# CI and release efficiency (new repository only)

## Safety gates

The canonical Main build, initial/isolated preflight and selected checks remain mandatory for code/schema changes. Full heavy QA is reused only for a normal two-parent, same-repository PR merge when the exact tree and parents match a recent proof, the exact PR Build and all four full QA jobs passed, and the GitHub API confirms the synthetic tested merge. Reuse is **off by default**; enable repository variable `ERP_TREE_QA_REUSE_ENABLED=true` only after a real proof was generated, inspected and independently verified. Unknown API response, stale evidence, missing logs, ambiguous PR, direct push, squash/rebase, different tree/parent, changed CI/test/policy/config/dependency, or D1 schema change means full QA. No artifact is added by QA proofs; the dedicated successful job log holds the proof for the configured retention period.

Only allowlisted docs text changes qualify for lighter checks. Any other path, deletion or mixed change receives full qualification.

## npm cache

The eight canonical QA/build jobs restore only npm content cache in runner scratch with a lock-keyed OS/architecture/Node22 key; npm ci still runs. The save gate checks repository cache occupancy below 7 decimal GB (3 GB headroom for five existing runner slots) with an individual 600 MB maximum, and includes the full visual evidence cache in the budget; unknown/high usage disables cache writes. The Actions read-only storage-limit endpoint must confirm a configured limit of at most 10 GB; no paid increase. Concurrent uploads/eviction are external, so the guard is headroom, not an unlimited storage guarantee.

## Production checkpoint and concurrency

Before a release, set repository variable `ERP_RELEASE_HEALTH_URL` to the existing verified HTTPS ERP login/health URL that returns its actual `X-Jupiter-Release-Sha`. Do not create a new Worker or D1 database. Verify the current deployed source/Worker version and candidate SHA; run the manual **Record verified stable source before production release** workflow with the prior live SHA, candidate Main SHA and confirmation `RECORD-STABLE-CHECKPOINT`. It refuses different live source, nonancestor, changed Main or non-HTTPS/redirect. It creates and reads back a dated annotated tag bound to both commits. Keep the returned tag for the manual ERP publisher. The first repository cutover may have an old-repo live source header; reconcile the source-tree identity explicitly rather than bypass the check.

All ERP GitHub publishers use `isp-erp-production` concurrency, without cancellation. Old PR QA revisions cancel only their own superseded run. The historical one-time bKash workflow remains unchanged and must not be reactivated. Native Cloudflare Builds and Oracle services are separate systems: before native upload or activation independently verify the tag, active publisher/build state, exact CI, D1 recovery checkpoint, migration scope and binding/secret metadata. Never run multiple publishers. The Git tag does not back up production D1, object storage, or secrets; retain independently verified recovery evidence. No production build, migration or activation is triggered by creating this review PR.
