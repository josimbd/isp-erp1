# Canonical ERP QA: avoid duplicate feature-branch builds

Owner direction, 28 December 2026: do not run the same full ERP Preflight twice
for every feature-branch push and its pull request. Use the PR review revision
as the canonical qualification of incoming work.

| Event | ERP Preflight policy |
| --- | --- |
| Push to an ordinary feature/review branch | No automatic duplicate workflow; open/update a PR, or explicitly dispatch if a pre-PR check is needed. |
| Open, reopen or synchronize a PR (including a stacked PR) | Run the existing exact event-SHA Preflight and path-selected/full suites. A newer revision supersedes the older run for that same PR only. |
| Push to `main` | Run the existing exact-Main Preflight and full qualification. Keep independent Fast ERP checks. Never cancel a Main run through this deduplication rule. |
| Merge group | Keep the existing exact merge-group qualification. |
| Manual workflow dispatch | Keep the existing explicit diagnostic/qualification path. Separate run identity; never count this as automatic production release. |

This changes scheduling, not the qualification standard. The PR's merge tree
can differ from the branch tip and Main can change after review; do not reuse
an old success, skip a required lane, or claim a review SHA is live. Branch
push alone is no longer a release-quality signal. For branches that retain the
old trigger until rebased, existing runs remain historical evidence; do not
cancel a unique required check or in-flight publisher. The one Oracle publisher,
protected release identity, non-destructive migration/recovery policy, fork
denial, existing runner selectors and all job names/assertions stay unchanged.

The trigger/concurrency contract is checked in `scripts/test-preflight-policy.mjs`.
No new repository secret, cache of trusted results or paid runner is required.
