# Making this repository private: checklist

**Status:** the repository stays public by the owner's order of 31 December 2026. No setting, workflow or runner was changed. Only the owner makes the switch.

Check the code at any time. The command only reads files:

```bash
npm run -s check:private-repo
```

`FIX FIRST` lines must be gone before the switch. On 31 December 2026 there is one: 25 CI jobs carry the condition `github.event.repository.private == false`. In a private repository GitHub skips them, and [a skipped job reports "Success"](https://docs.github.com/en/actions/using-jobs/using-conditions-to-control-job-execution). A pull request would look green although no test ran.

## 1. Before the switch, while still public

These steps change nothing for today's tests, runners or previews.

- [ ] **CI condition.** Print the change, apply it in its own pull request, and merge it after a full green run:

  ```bash
  npm run -s check:private-repo -- --patch > /tmp/private-ci.patch
  git apply /tmp/private-ci.patch
  ```

  Each condition becomes `(github.event.repository.private == false || vars.ERP_PRIVATE_QA_ENABLED == 'true')`. The left side stays true while the repository is public, so every job runs as before. The patch also updates the test that pins the condition. In the same pull request, update [hosted-qa-policy.md](hosted-qa-policy.md), which today does not authorise private CI.
- [ ] **CI allowance.** Standard runners are free only for public repositories. In a private one they use a [monthly allowance](https://docs.github.com/en/billing/concepts/product-billing/github-actions):

  | Plan | Included each month | Linux minutes at $0.006 |
  | --- | --- | --- |
  | Free | $12 | 2,000 |
  | Pro | $18 | 3,000 |

  One full pull request run used 46 billed minutes (PR 42), so about 43 runs a month on Free or 65 on Pro. Expect fewer: a [private runner has 2 cores and 8 GB](https://docs.github.com/en/actions/reference/runners/github-hosted-runners) instead of 4 cores and 16 GB. Without a payment method, jobs stop when the allowance is used up. Own runners are free, but moving a job there needs a separate reviewed workflow change.
- [ ] **Branch protection.** The ruleset "Protect Main Branch" is active. For a private repository, [rulesets](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-rulesets/available-rules-for-rulesets) and [protected branches](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-protected-branches/about-protected-branches) need GitHub Pro or higher. On Free, nothing would stop a direct push to `main`.
- [ ] **Secret scanning.** It is on now and is part of the paid security features of a private repository. Read **Security → Secret scanning** and close any open alert first.
- [ ] **Old copies.** Going private does not recall copies already taken, and [public forks stay public](https://docs.github.com/en/repositories/managing-your-repositorys-settings-and-features/managing-repository-settings/setting-repository-visibility). There was no fork on 31 December 2026. Replace any real secret that was ever in the history.
- [ ] **Cloudflare, both accounts.** On GitHub open **Settings → Applications → Cloudflare Workers and Pages → Configure**. `isp-erp1` must be under **Repository access**. Private repositories are [supported](https://developers.cloudflare.com/pages/get-started/git-integration/) and connected projects keep building. Do not uninstall the app or remove the repository: [that stops new builds of every connected Worker](https://developers.cloudflare.com/workers/ci-cd/builds/git-integration/github-integration/), while the live version keeps running. In each Cloudflare account, note the repository, branch and build command under **Worker → Settings → Build**.
- [ ] **Other GitHub apps and tokens.** Any app limited to selected repositories must include `isp-erp1`. A token that reads this repository, such as the one saved in the ERP's own security monitor, needs access to private repositories.
- [ ] **Servers.** The check finds no file here that downloads this repository without signing in. A server that pulls it by itself needs its own read-only deploy key.

## 2. The switch

- [ ] No release is open and no check is running.
- [ ] **Settings → Secrets and variables → Actions → Variables:** `ERP_PRIVATE_QA_ENABLED` = `true`.
- [ ] `npm run -s check:private-repo` on `main` shows no `FIX FIRST`.
- [ ] **Settings → General → Danger Zone → Change visibility → Make private.**

## 3. Right after

- [ ] **Settings → Actions → Runners:** every self-hosted runner is still listed and Idle.
- [ ] Open a small test pull request. ERP Preflight, Validate Build and the four QA groups must **run**. `Skipped` means the variable or the condition is missing.
- [ ] **Settings → Rules:** "Protect Main Branch" is still enforced.
- [ ] In both Cloudflare accounts, the test branch gets a new build and it finishes. A build of a branch does not change the live site.
- [ ] After one day, check **Settings → Billing → Usage**. If jobs now stop at their time limit, the smaller runner is the reason.

Not affected: live Workers, D1, KV, R2, Worker secrets, domains, licences, collectors and routers. None of them loads anything from this repository.

## 4. Going back

Change the visibility to public again. The left side of each condition is true again and every job runs as today. Then set the variable to `false`. This shows the full history to everyone again.
