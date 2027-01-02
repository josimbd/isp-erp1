import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {dirname,resolve} from "node:path";
import {fileURLToPath} from "node:url";

// The owner accepted this already-live source before Phase 1 API work began.
// This complements the canonical 67-boundary guard; it never resets its hashes.
// The owner separately approved only this publisher candidate on 2026-12-15.
const root=resolve(dirname(fileURLToPath(import.meta.url)),"..");
const manifest=JSON.parse(readFileSync(resolve(root,"docs/mikrotik-pppoe-installer-freeze.json"),"utf8"));
const hash=value=>createHash("sha256").update(value).digest("hex");
const approvalId="owner-20261215-storage-vault-publisher";
const approvedChange={
  path:"scripts/oracle-auto-deploy.sh",
  baseline_sha256:"1889aa66138e947c6e35b5e97f7cb797a15a7e4ad6512647f89b92dde2e5c754",
  candidate_sha256:"7fb73afb35cf99b58eb351edb70b9536517c6a70d95de507b651f56c7325f04e",
  candidate_source_commit:"deaae113b1189a7b21a40a83ba3f38b77ac067ff",
};
const approvedFiles=[approvedChange.path,"docs/mikrotik-pppoe-installer-freeze.json","scripts/test-phase1-api-baseline.mjs"];
const approvedBoundary="phase1-additional-oracle-publisher";
const approvalKeys=["id","status","owner_reply","owner_warning","owner_approval","reason","previous_baseline","affected_boundaries","affected_files","approved_change","acceptance_evidence"].sort();


// Candidate-only literal day display, explicitly approved on 2026-12-16.
const timerApproval={
  "id": "owner-20261216-timer-literal-day-display",
  "status": "approved-pending-live-confirmation",
  "owner_warning": "Sentinel_6d2714d114548191967e9e9df3ced7a5",
  "owner_approval": "Sentinel_809026d714208191b1c7d83040efe7a3",
  "reason": "Literal day suffix and full clock only; preserve canonical accessibility label, clock, switch, row geometry and strict historical guards.",
  "previous_baseline": "d9700686978a56f59d04cb6ab2ef107ad2470b18; historical owner-confirmed 2044cc42f499555cc7bee646e24a92b6d878ce38 remains immutable.",
  "affected_boundaries": [
    "phase1-additional-timer-display",
    "connection-control-browser-regressions"
  ],
  "affected_files": [
    "app/components/connection-duration.tsx",
    "scripts/test-connection-duration-clock.mjs",
    "scripts/test-client-roster-browser.cjs",
    "docs/mikrotik-pppoe-installer-freeze.json",
    "scripts/test-phase1-api-baseline.mjs"
  ],
  "approved_changes": [
    {
      "path": "app/components/connection-duration.tsx",
      "baseline_sha256": "35674aed6c998a97fcc521d8b7d0b5a7348dabd4600e17922baa103fd75caf4c",
      "candidate_sha256": "c8e0ff6d7ea5a5d9f249801f5be5f80aa7d50a73128aa66404fc57d285b98372"
    },
    {
      "path": "scripts/test-connection-duration-clock.mjs",
      "baseline_sha256": "712864decc1d91e6d880c64ecc4929a285c738670e467484d6eb8bf3c126ee36",
      "candidate_sha256": "9bbb73f097a2e55e9125df36c86b07fb82f2ef0147b5287acba1d5d88474726d"
    }
  ],
  "acceptance_evidence": "Synthetic Chromium visual/equivalence check of the candidate renderer at 360–1904 CSS px in light/dark; exact 1-day and 125-day formats fit the existing 44/48/52/56/96px switch fixtures. Oracle qualification and new post-live owner acceptance remain pending."
};
function verifyTimerApproval(value){
  const timerPaths=timerApproval.approved_changes.map(change=>change.path);
  const records=value.owner_unfreeze_records.filter(record=>record&&record.id!==v2PublisherApproval.id&&record.id!==recoveryPublisherApproval.id&&(
    record.id===timerApproval.id||record.affected_boundaries?.includes(timerApproval.affected_boundaries[0])||
    (Array.isArray(record.approved_changes)&&record.approved_changes.some(change=>timerPaths.includes(change?.path)))||
    timerPaths.includes(record.approved_change?.path)
  ));
  assert.equal(records.length,1,"Exactly one scoped timer display approval is required");
  assert.deepEqual(records[0],timerApproval,"Timer display exception exceeds the exact owner-approved scope");
}

// Candidate-only owner approval for exactly two V2 integration files.
const v2Approval={
  "id": "owner-20261220-bkash-tokenized-v2",
  "status": "approved-pending-live-confirmation",
  "owner_approval": "2026-12-20 Asia/Dhaka: owner explicitly approved only two exact V2 candidate hashes after the freeze warning: হ্যাঁ, শুধু এই দুই candidate hash-এর জন্য অনুমোদন",
  "reason": "Only isolated BKASH_TOKENIZED_CHECKOUT V2 connection test and verified live settlement branch; PayBill v1.4, Nagad and all legacy modes remain fenced.",
  "previous_baseline": "cee93216c9400c83a67b1cae1428df964b9ad1c6; historical owner-confirmed 2044cc42f499555cc7bee646e24a92b6d878ce38 remains immutable.",
  "affected_boundaries": [
    "phase1-additional-bkash-v2-settings",
    "phase1-additional-bkash-v2-settlement"
  ],
  "affected_files": [
    "app/routes/settings-payments.tsx",
    "app/lib/payment-settlement.server.ts",
    "docs/mikrotik-pppoe-installer-freeze.json",
    "scripts/test-phase1-api-baseline.mjs"
  ],
  "approved_changes": [
    {
      "path": "app/routes/settings-payments.tsx",
      "baseline_sha256": "61a56067c9fa1b5244efb0e318d4d4ad043d74af7a4c063c7905eddb86b1090a",
      "candidate_sha256": "1270b212227aff72b37d041f5849275618284582cf900a739eb77b0302d69844"
    },
    {
      "path": "app/lib/payment-settlement.server.ts",
      "baseline_sha256": "e56cce4fbd5cc6e78315650dac16be3af4955f1077f3dcbf72b9eecd8b5002cc",
      "candidate_sha256": "f37505b5836cee0ec88376963bf25441812f9eceff3104e1f8e82f91f6c1f500"
    }
  ],
  "acceptance_evidence": "Local synthetic SQLite/Node V2 isolation tests passed: caching, Execute timeout to Query, partial/full refund timeout recovery, redaction, and no real billing writes. Actual settlement-engine SQLite fixture also passed legacy PayBill/Nagad, V2 ordinary-invoice settlement, replay denial and tariff/wallet scope denial. Full build, exact Oracle QA, actual bKash sandbox validation, production onboarding and post-live acceptance remain pending."
};
const previewApproval={
  "id": "owner-20261220-bkash-v2-test001-preview",
  "status": "approved-pending-live-confirmation",
  "owner_approval": "2026-12-20 Asia/Dhaka: explicit approval after freeze warning: হ্যাঁ, শুধু TEST-001 Preview-only settlement ও exact hash অনুমোদন",
  "reason": "Preview-only V2 provider-verified TEST-001 settlement through existing ERP engine; exact DB marker and customer isolation, no network queue, live mode and all legacy flows unchanged.",
  "previous_baseline": "7ee45636028e81f5c3e1c814b343add500e251eb; original lifetime baseline 2044cc42f499555cc7bee646e24a92b6d878ce38 remains immutable.",
  "affected_boundaries": [
    "phase1-additional-bkash-v2-test001-preview"
  ],
  "affected_files": [
    "app/lib/payment-settlement.server.ts",
    "docs/mikrotik-pppoe-installer-freeze.json",
    "scripts/test-phase1-api-baseline.mjs"
  ],
  "approved_changes": [
    {
      "path": "app/lib/payment-settlement.server.ts",
      "baseline_sha256": "e56cce4fbd5cc6e78315650dac16be3af4955f1077f3dcbf72b9eecd8b5002cc",
      "previous_candidate_sha256": "f37505b5836cee0ec88376963bf25441812f9eceff3104e1f8e82f91f6c1f500",
      "candidate_sha256": "63b23634d4612dd95ee5b6ba09c03e512450ea610ea98f60be08964eb892b478"
    }
  ],
  "acceptance_evidence": "Local real settlement engine SQLite fixture: marker, sandbox-only proof, TEST-001 and exact invoice, other-customer denial, no network queue, Paid, one receipt/ledger and expiry, replay denial. Existing PayBill/Nagad and original V2 live bridge synthetic regressions pass. Main/Production activation and actual bKash validation not authorized by this record."
};
const erpTestApproval={
  "id": "owner-20261220-bkash-v2-erp-test-cohort",
  "status": "approved-pending-live-confirmation",
  "owner_approval": "2026-12-20 Asia/Dhaka: explicitly approved existing test clients only, V2 Sandbox and exact candidate hash; future clients not automatically included; OFF/Live terminates ERP Sandbox; no network command.",
  "reason": "Separate owner-enabled ERP Sandbox scope, no legacy merchant configuration or branch edits, actual provider-verified invoice settlement via existing engine and dedicated Sandbox ledger.",
  "previous_baseline": "23dc07e396f6da6f979a528989c82cabf200620c; historical freeze unchanged.",
  "affected_boundaries": [
    "phase1-additional-bkash-v2-erp-test-cohort"
  ],
  "affected_files": [
    "app/lib/payment-settlement.server.ts",
    "docs/mikrotik-pppoe-installer-freeze.json",
    "scripts/test-phase1-api-baseline.mjs"
  ],
  "approved_changes": [
    {
      "path": "app/lib/payment-settlement.server.ts",
      "baseline_sha256": "e56cce4fbd5cc6e78315650dac16be3af4955f1077f3dcbf72b9eecd8b5002cc",
      "previous_candidate_sha256": "63b23634d4612dd95ee5b6ba09c03e512450ea610ea98f60be08964eb892b478",
      "candidate_sha256": "454c12b9d3038f2148675d008958ab92eb8bf34cb10ea1d728c31350e1bae932"
    }
  ],
  "acceptance_evidence": "Local SQLite actual engine: current cohort, new-client denial, exact proof, Master OFF and cohort OFF and Live denial, Paid, receipt row, isolated finance ledger, expiry, no network queue, replay; prior V2 and legacy local regressions passed. Canonical QA and release still required."
};
const v2PublisherApproval={
  "id": "owner-20261220-bkash-v2-secret-publisher",
  "status": "approved-pending-live-confirmation",
  "owner_approval": "2026-12-20 Asia/Dhaka: explicitly approved only V2 secret provisioning and exact publisher hash following freeze warning; preserve original Storage Vault and release gates.",
  "reason": "Separate V2 secret enrollment through the single canonical release upload; existing secret bindings inherited unchanged.",
  "previous_baseline": "23dc07e396f6da6f979a528989c82cabf200620c",
  "affected_boundaries": [
    "phase1-additional-v2-secret-publisher"
  ],
  "affected_files": [
    "scripts/oracle-auto-deploy.sh",
    "docs/mikrotik-pppoe-installer-freeze.json",
    "scripts/test-phase1-api-baseline.mjs"
  ],
  "approved_changes": [
    {
      "path": "scripts/oracle-auto-deploy.sh",
      "baseline_sha256": "1889aa66138e947c6e35b5e97f7cb797a15a7e4ad6512647f89b92dde2e5c754",
      "previous_candidate_sha256": "7fb73afb35cf99b58eb351edb70b9536517c6a70d95de507b651f56c7325f04e",
      "candidate_sha256": "2087617b5f0023722231be69a5f90cd3fb0f7bb7435710ef4b62c7b4f90422be"
    }
  ],
  "acceptance_evidence": "Candidate uses separate root credential, one release command and verify metadata; canonical QA and deployment receipts remain mandatory."
};
const recoveryPublisherApproval={
  "id": "owner-20261220-one-use-release-identity-recovery",
  "status": "approved-pending-live-confirmation",
  "owner_approval": "2026-12-20 Asia/Dhaka: owner explicitly approved one-time fixed Cloudflare deployment/version identity recovery; no general missing-header exception.",
  "reason": "Recover currently serving Worker with empty release SHA via exact version pin; preserve canonical publisher, all data, migrations and final SHA verification.",
  "previous_baseline": "a3747c263d65fb70bcb1e554eea41a7442aa3b26",
  "affected_boundaries": [
    "phase1-additional-release-identity-recovery"
  ],
  "affected_files": [
    "scripts/oracle-auto-deploy.sh",
    "docs/mikrotik-pppoe-installer-freeze.json",
    "scripts/test-phase1-api-baseline.mjs"
  ],
  "approved_changes": [
    {
      "path": "scripts/oracle-auto-deploy.sh",
      "baseline_sha256": "1889aa66138e947c6e35b5e97f7cb797a15a7e4ad6512647f89b92dde2e5c754",
      "previous_candidate_sha256": "2087617b5f0023722231be69a5f90cd3fb0f7bb7435710ef4b62c7b4f90422be",
      "candidate_sha256": "435bbd2757bbc4767e312ff2bdc8bd1c5c5691036344daaff2291201d9275368"
    }
  ],
  "acceptance_evidence": "Exact Cloudflare predecessor pin, root one-use target-bound authorization, real new compiled and live SHA required; runtime deployment not yet verified."
};
const currentPredecessorApproval={
  "id": "owner-20261228-exact-release-predecessor-recovery",
  "status": "approved-pending-live-confirmation",
  "owner_approval": "2026-12-28 16:55 Asia/Dhaka: owner approved the exact tenant release and one-time current Worker predecessor recovery, conditional on verified encrypted backup and restoration; Sentinel_4b36260297d88191ad5aa5506788ee7b. No general missing-header exception.",
  "reason": "Replace only the retired one-use predecessor Worker version literal with the verified current version 3f1ae070-fe36-4fb1-81b1-9ae940929fc6 (deployment b6be47ae-db18-4638-9b34-7be84e6c6b9d); retain every canonical publisher gate and historical approval.",
  "previous_baseline": "9bf6e631a662513c59d7a17b87521a84a0c3cb49; the owner-confirmed lifetime baseline remains immutable.",
  "affected_boundaries": [
    "phase1-additional-current-release-predecessor-recovery"
  ],
  "affected_files": [
    "scripts/oracle-auto-deploy.sh",
    "docs/mikrotik-pppoe-installer-freeze.json",
    "scripts/test-phase1-api-baseline.mjs"
  ],
  "approved_changes": [
    {
      "path": "scripts/oracle-auto-deploy.sh",
      "baseline_sha256": "1889aa66138e947c6e35b5e97f7cb797a15a7e4ad6512647f89b92dde2e5c754",
      "previous_candidate_sha256": "435bbd2757bbc4767e312ff2bdc8bd1c5c5691036344daaff2291201d9275368",
      "candidate_sha256": "8bde77a2a832a90f2ddef57c684f60f536b0d7952a8a690dee675c9d56dc919a"
    }
  ],
  "acceptance_evidence": "Candidate differs from the prior exact publisher hash solely by the fixed Worker version literal; the guard verifies both the new hash and byte-for-byte reverse-substitution to the prior approved hash. Root owner authorization, expiry, exact qualified Main, encrypted backup/restore, migration readback and actual new live identity remain required; production release not yet verified."
};
const v2RuntimeApproval={
  "id": "owner-20261221-bkash-v2-runtime-ui-control",
  "status": "approved-pending-live-confirmation",
  "owner_approval": "2026-12-21 Asia/Dhaka: explicit approval for payment-settlement.server.ts V2-only runtime guard, separate verified Production endpoint configuration and exact candidate hash exception.",
  "reason": "Replace hard-coded V2 operator activation flag with isolated Live profile and existing verified-order, merchant scope, settlement-policy and provider-server proof fences. Sandbox evidence cannot be used for Live settlement. Preserve all other paths and historic baseline.",
  "previous_baseline": "aa455bc0aea7b1e8ca0b7c8d1c70c55ab7ebfcb2",
  "affected_boundaries": [
    "phase1-additional-v2-runtime-ui-control"
  ],
  "affected_files": [
    "app/lib/payment-settlement.server.ts",
    "docs/mikrotik-pppoe-installer-freeze.json",
    "scripts/test-phase1-api-baseline.mjs"
  ],
  "approved_changes": [
    {
      "path": "app/lib/payment-settlement.server.ts",
      "baseline_sha256": "e56cce4fbd5cc6e78315650dac16be3af4955f1077f3dcbf72b9eecd8b5002cc",
      "previous_candidate_sha256": "454c12b9d3038f2148675d008958ab92eb8bf34cb10ea1d728c31350e1bae932",
      "candidate_sha256": "c70d488f55fa270e2e9e44c81eff70f6e5edf97d29b7b3e6bee256a001c772a9"
    }
  ],
  "acceptance_evidence": "Synthetic live bridge, legacy bKash/Nagad settlement, Sandbox/evidence denial, independent auto settlement, provider mismatch/replay denial and encrypted credential save/reveal tests passed. Real provider and deployment verification pending."
};
const paymentUiApproval={
  "id": "owner-20261221-payment-profile-ui-scopes",
  "status": "approved-pending-live-confirmation",
  "owner_approval": "2026-12-21 Asia/Dhaka: হ্যাঁ, শুধু এই scoped পরিবর্তন ও candidate hash",
  "reason": "Scoped global profile D1 read/write UI, re-authenticated reveal, selected environment, and explicit legacy/extended scope synchronization. No settlement engine or PayBill implementation changes.",
  "source_commit": "a822cda284cf53aa5d7107e1174f2e968529c7f7",
  "previous_baseline": "a822cda284cf53aa5d7107e1174f2e968529c7f7; previous settings-payments.tsx SHA-256 740eaaaa6ea632862123a4a05d55bc845a447fe48be15f341273556424e47921. Immutable historical owner-confirmed baseline 2044cc42f499555cc7bee646e24a92b6d878ce38 retained.",
  "affected_boundaries": [
    "phase1-payment-profile-ui-scopes"
  ],
  "affected_files": [
    "app/routes/settings-payments.tsx",
    "docs/mikrotik-pppoe-installer-freeze.json",
    "scripts/test-phase1-api-baseline.mjs"
  ],
  "approved_changes": [
    {
      "path": "app/routes/settings-payments.tsx",
      "baseline_sha256": "61a56067c9fa1b5244efb0e318d4d4ad043d74af7a4c063c7905eddb86b1090a",
      "previous_candidate_sha256": "740eaaaa6ea632862123a4a05d55bc845a447fe48be15f341273556424e47921",
      "candidate_sha256": "25779ad660ba6dde1f8dc168592581c7cb9191e37a59b9e98e1721264434c6db"
    }
  ],
  "acceptance_evidence": "Targeted synthetic profile and bKash isolation checks passed; release verification pending."
};
const nagadApproval={
  "id": "owner-20261221-nagad-checkout-provider",
  "status": "approved-pending-live-confirmation",
  "owner_approval": "2026-12-21 Asia/Dhaka: হ্যাঁ, শুধু Nagad-specific extension ও exact hash অনুমোদন",
  "reason": "Nagad v3.3 encrypted credential form, signed handshake and live verified checkout proof only. No PayBill, bKash, or baseline release guard changes.",
  "source_commit": "a769b329a6d935e8e91d74d92f6cf324a09edef0",
  "previous_baseline": "a769b329a6d935e8e91d74d92f6cf324a09edef0; previous settings-payments.tsx SHA-256 25779ad660ba6dde1f8dc168592581c7cb9191e37a59b9e98e1721264434c6db and payment-settlement.server.ts SHA-256 c70d488f55fa270e2e9e44c81eff70f6e5edf97d29b7b3e6bee256a001c772a9. Historical owner-confirmed baseline unchanged.",
  "affected_boundaries": [
    "phase1-nagad-checkout-provider"
  ],
  "affected_files": [
    "app/routes/settings-payments.tsx",
    "app/lib/payment-settlement.server.ts",
    "docs/mikrotik-pppoe-installer-freeze.json",
    "scripts/test-phase1-api-baseline.mjs"
  ],
  "approved_changes": [
    {
      "path": "app/routes/settings-payments.tsx",
      "baseline_sha256": "61a56067c9fa1b5244efb0e318d4d4ad043d74af7a4c063c7905eddb86b1090a",
      "previous_candidate_sha256": "25779ad660ba6dde1f8dc168592581c7cb9191e37a59b9e98e1721264434c6db",
      "candidate_sha256": "84c51ce41709e4d71e631f0bccd703fa07125c7e5290f719b838bd6b09408fad"
    },
    {
      "path": "app/lib/payment-settlement.server.ts",
      "baseline_sha256": "e56cce4fbd5cc6e78315650dac16be3af4955f1077f3dcbf72b9eecd8b5002cc",
      "previous_candidate_sha256": "c70d488f55fa270e2e9e44c81eff70f6e5edf97d29b7b3e6bee256a001c772a9",
      "candidate_sha256": "b29e4a9f61806272054aff7758209792f4c4ef1f48f23a839e76df6d48214347"
    }
  ],
  "acceptance_evidence": "Synthetic RSA protocol tests passed; production provider and release verification pending."
};
const nagadEgressApproval={
  "id": "owner-20261221-nagad-egress-proxy",
  "status": "approved-pending-live-confirmation",
  "owner_approval": "2026-12-21 Asia/Dhaka: হ্যাঁ, Nagad-only proxy extension ও scoped hash অনুমোদন",
  "reason": "Nagad-only proxy-backed signed connection test and static IPv4 pool form. No bKash, PayBill, settlement, vault or other frozen changes.",
  "source_commit": "4d9c47905d7685386326b70aa6d0f48901ea7e48",
  "previous_baseline": "4d9c47905d7685386326b70aa6d0f48901ea7e48; previous settings-payments.tsx SHA-256 84c51ce41709e4d71e631f0bccd703fa07125c7e5290f719b838bd6b09408fad. Historical owner-confirmed baseline unchanged.",
  "affected_boundaries": [
    "phase1-nagad-egress-proxy"
  ],
  "affected_files": [
    "app/routes/settings-payments.tsx",
    "docs/mikrotik-pppoe-installer-freeze.json",
    "scripts/test-phase1-api-baseline.mjs"
  ],
  "approved_changes": [
    {
      "path": "app/routes/settings-payments.tsx",
      "baseline_sha256": "61a56067c9fa1b5244efb0e318d4d4ad043d74af7a4c063c7905eddb86b1090a",
      "previous_candidate_sha256": "84c51ce41709e4d71e631f0bccd703fa07125c7e5290f719b838bd6b09408fad",
      "candidate_sha256": "9bcbb405ef71a28c3cbff14baacaab1cb5f02113d8701fd1e2cb845285b63ba2"
    }
  ],
  "acceptance_evidence": "Synthetic source-bound transport and existing checkout regression checks; actual upgraded host and provider connection verification pending."
};
const nagadAuditApproval={
  "id": "owner-20261221-nagad-api-audit",
  "status": "approved-pending-live-confirmation",
  "owner_approval": "2026-12-21 Asia/Dhaka: Nagad-এর প্রতিটি Test Connection, Initialize, Complete ও Verify কলের secret-মুক্ত Request/Response লগ সেভ হয়",
  "reason": "Nagad-only branch merchant connection delegates to audited signed Initialize; safe error diagnostic. Existing frozen baseline and other payment/settlement behavior preserved.",
  "source_commit": "b18eec636f10a7845761a2ded24ea012c9427294",
  "previous_baseline": "4fb421724adc408faedd4a80dbe87b39997af53b; previous settings-payments.tsx SHA-256 9bcbb405ef71a28c3cbff14baacaab1cb5f02113d8701fd1e2cb845285b63ba2. The existing immediate source_commit b18eec636f10a7845761a2ded24ea012c9427294 is distinct from that prior approved candidate. Historical owner-confirmed baseline unchanged.",
  "affected_boundaries": [
    "phase1-nagad-api-audit"
  ],
  "affected_files": [
    "app/routes/settings-payments.tsx",
    "docs/mikrotik-pppoe-installer-freeze.json",
    "scripts/test-phase1-api-baseline.mjs"
  ],
  "approved_changes": [
    {
      "path": "app/routes/settings-payments.tsx",
      "baseline_sha256": "61a56067c9fa1b5244efb0e318d4d4ad043d74af7a4c063c7905eddb86b1090a",
      "previous_candidate_sha256": "9bcbb405ef71a28c3cbff14baacaab1cb5f02113d8701fd1e2cb845285b63ba2",
      "candidate_sha256": "b274b5dc0240638efbd0070008fd4582249c5fb0c599b8e2aa6173abcbf30cf9"
    }
  ],
  "acceptance_evidence": "Owner requested scoped Nagad API log table and diagnostic. Exact candidate targeted regression and live verification required."
};
const upayApproval={
  "id": "owner-20261221-upay-sandbox-workspace",
  "status": "approved-pending-live-confirmation",
  "owner_warning": "Scoped upay-only Payments UI and verified test-cohort invoice/receipt/ledger/expiry integration; legacy settlement schema must remain intact; provider verification and no-network sandbox required. Production endpoint not confirmed.",
  "owner_approval": "2026-12-21 Asia/Dhaka: দুটিই অনুমোদন: upay UI + অনুমোদিত test cohort settlement ও exact hash",
  "reason": "Mount upay-specific encrypted profiles, UAT provider controls, sanitized test history and a separate verified test-cohort settlement extension; no changes to bKash/Nagad/PayBill or existing D1 schema.",
  "previous_baseline": "0a5a3370239a45882f52388f23bbaef16837200c; historical owner-confirmed source hashes remain unchanged.",
  "affected_boundaries": [
    "phase1-additional-upay-sandbox-workspace"
  ],
  "affected_files": [
    "app/routes/settings-payments.tsx",
    "app/lib/payment-settlement.server.ts",
    "docs/mikrotik-pppoe-installer-freeze.json",
    "scripts/test-phase1-api-baseline.mjs"
  ],
  "approved_changes": [
    {
      "path": "app/routes/settings-payments.tsx",
      "baseline_sha256": "61a56067c9fa1b5244efb0e318d4d4ad043d74af7a4c063c7905eddb86b1090a",
      "previous_candidate_sha256": "b274b5dc0240638efbd0070008fd4582249c5fb0c599b8e2aa6173abcbf30cf9",
      "candidate_sha256": "6d183a51914fb5a2249851f26c27144dd37961c599d893f5c718767ec779c34c"
    },
    {
      "path": "app/lib/payment-settlement.server.ts",
      "baseline_sha256": "e56cce4fbd5cc6e78315650dac16be3af4955f1077f3dcbf72b9eecd8b5002cc",
      "previous_candidate_sha256": "b29e4a9f61806272054aff7758209792f4c4ef1f48f23a839e76df6d48214347",
      "candidate_sha256": "672bdd5d7c719957211635c79840b50365b7d5163958322416976be2542055ea"
    }
  ],
  "acceptance_evidence": "Owner explicitly approved two exact candidates. Targeted synthetic merchant authorization/init/status, profile security, approved-cohort proof and idempotent billing checks; exact build and live verification required before any final freeze."
};
const totalDueApproval={
  "id": "owner-20270102-paybill-total-due",
  "status": "approved-pending-live-confirmation",
  "owner_warning": "Only bKash PayBill v1.4 total due: one verified provider payment may settle every open bill of one customer, oldest first, in one D1 batch. Each part is a fully checked ordinary settlement; the first part keeps the provider TrxId, later parts use TrxId-P<n>. Other gateways, checkout, sandbox and the single-bill path stay unchanged.",
  "owner_approval": "2027-01-02 Asia/Dhaka: ২ নম্বর (এক পেমেন্টে সব বকেয়া মাস, পুরোনো থেকে; payment-settlement.server.ts শুধু এই কাজের জন্য)",
  "reason": "Split processIncomingPayment into prepare/finish without changing its checks or statements, and add processIncomingPaymentParts (2-12 distinct ordinary bKash bills of one customer, one atomic batch, renewal queued once after the last bill).",
  "previous_baseline": "Previous owner-approved candidate 672bdd5d7c719957211635c79840b50365b7d5163958322416976be2542055ea (upay) and historical baseline retained.",
  "affected_boundaries": [
    "phase1-additional-paybill-total-due"
  ],
  "affected_files": [
    "app/lib/payment-settlement.server.ts",
    "docs/mikrotik-pppoe-installer-freeze.json",
    "scripts/test-phase1-api-baseline.mjs"
  ],
  "approved_changes": [
    {
      "path": "app/lib/payment-settlement.server.ts",
      "baseline_sha256": "e56cce4fbd5cc6e78315650dac16be3af4955f1077f3dcbf72b9eecd8b5002cc",
      "previous_candidate_sha256": "672bdd5d7c719957211635c79840b50365b7d5163958322416976be2542055ea",
      "candidate_sha256": "4aa25bb301ef939aff7e1ae15914bbeec4b023f165cdcd8bc158a7766e7bb9ef"
    }
  ],
  "acceptance_evidence": "Local: test-bkash-paybill-v14-settlement.cjs (real SQLite: total due, part/over payment 439, all-or-nothing rollback, concurrent replay, one TrxId, other customer untouched, single-bill path, guarded PPPoE queue), the PayBill v1.4 unit suite, bKash V2, Nagad, upay and settlement suites pass. Exact build and live verification required."
};
const uniformApproval={
  "id": "owner-20261221-uniform-provider-panels",
  "status": "approved-pending-live-confirmation",
  "owner_warning": "Only provider UI/loader and exact candidate exception; existing billing, settlement, vault encryption and PayBill guards unchanged. Unsupported remote verification remains pending.",
  "owner_approval": "2026-12-21 Asia/Dhaka: হ্যাঁ, শুধু scoped UI ও exact hash অনুমোদন; হ্যাঁ, real verification ছাড়া Connected নয়",
  "reason": "Uniform saved-field presence, revision-bound connection status, local sandbox readiness and isolated SSLCommerz sandbox controls.",
  "previous_baseline": "53038d077c3eb6d2df3c4ad6cec32e0edd76b1aa; previous upay approval preserved.",
  "affected_boundaries": [
    "phase1-additional-uniform-provider-panels"
  ],
  "affected_files": [
    "app/routes/settings-payments.tsx",
    "docs/mikrotik-pppoe-installer-freeze.json",
    "scripts/test-phase1-api-baseline.mjs"
  ],
  "approved_changes": [
    {
      "path": "app/routes/settings-payments.tsx",
      "baseline_sha256": "61a56067c9fa1b5244efb0e318d4d4ad043d74af7a4c063c7905eddb86b1090a",
      "previous_candidate_sha256": "6d183a51914fb5a2249851f26c27144dd37961c599d893f5c718767ec779c34c",
      "candidate_sha256": "13d72a004b9b180a6b8ea51fe0fc0e3e13fd683c2c40799c6f799f6b9bbd2c17"
    }
  ],
  "acceptance_evidence": "Exact mandatory ERP checks and focused provider/runtime regression before live publication; no existing database or settlement mutation."
};
const paymentFormApproval={
  "id": "owner-20261223-payment-gateway-form-uat-config",
  "status": "approved-pending-live-confirmation",
  "owner_warning": "PR #1098 exact isolated Phase 1 guard rejected settings-payments.tsx drift from 13d72a004b9b180a6b8ea51fe0fc0e3e13fd683c2c40799c6f799f6b9bbd2c17 to df251c86610fca0bb8d9117694948f11325b02a6ac5a4f42aaa72d8664763170. Only the exact candidate may be authorized; no other security lock or vault changes.",
  "owner_approval": "2026-12-23 Asia/Dhaka: হ্যাঁ, আমি অনুমোদন দিচ্ছি। app/routes/settings-payments.tsx ফাইলের এই নির্দিষ্ট Candidate SHA-256 (df251c86610fca0bb8d9117694948f11325b02a6ac5a4f42aaa72d8664763170) অনুমোদিত। অন্য সব security lock ও encrypted vault সুরক্ষা অক্ষত রেখে এখন QA, Main Merge এবং erp.jupiterbd.net-এ নিরাপদ Production Release সম্পন্ন করো।",
  "reason": "Record the exact PR #1098 payment settings form candidate only. Scoped credential/endpoint edits, UTC validity metadata and saved merchant selection; encrypted vault, tenant isolation, UAT allowlist and verified settlement safeguards remain enforced.",
  "source_commit": "877a60675db1422922c424c4295d373211541850",
  "previous_baseline": "f19548f91310f26ffc4816a11ace2a3c04d7cc8a; retain historical accepted settings-payments.tsx baseline and prior owner-approved candidate 13d72a004b9b180a6b8ea51fe0fc0e3e13fd683c2c40799c6f799f6b9bbd2c17.",
  "affected_boundaries": [
    "phase1-additional-payment-gateway-form-uat-config"
  ],
  "affected_files": [
    "app/routes/settings-payments.tsx",
    "docs/mikrotik-pppoe-installer-freeze.json",
    "scripts/test-phase1-api-baseline.mjs"
  ],
  "approved_changes": [
    {
      "path": "app/routes/settings-payments.tsx",
      "baseline_sha256": "61a56067c9fa1b5244efb0e318d4d4ad043d74af7a4c063c7905eddb86b1090a",
      "previous_candidate_sha256": "13d72a004b9b180a6b8ea51fe0fc0e3e13fd683c2c40799c6f799f6b9bbd2c17",
      "candidate_sha256": "df251c86610fca0bb8d9117694948f11325b02a6ac5a4f42aaa72d8664763170"
    }
  ],
  "acceptance_evidence": "Exact source 877a60675db1422922c424c4295d373211541850: Validate ERP Build run 51344908027 passed; push ERP Preflight 51344895790 passed. PR isolated check 51344907686 rejected the previous owner-locked hash. Revised exact PR and Main checks, safe production release and post-live verification still required."
};
const paymentPortalUiApproval={
  "id": "owner-20270102-payment-portal-logo-ui-exact",
  "status": "approved-pending-live-confirmation",
  "owner_warning": "PR #108 source privacy and Phase 1 exact source locks prevented release. A successor is permitted only for the two reviewed Payment UI file hashes.",
  "owner_approval": "2027-01-02 Asia/Dhaka: Owner approved only settings-payments.tsx SHA-256 f644e4e1d64e37bdb6d34a1ccb9d58ec7ca396797e1a8df7bc6ee49d1994be99 and settings.payments.bkash-v2.tsx SHA-256 a0dedca6792173379f3d90617528c11a8999a1eb67a6a05624995e20b7a82bfa, QA and live only if every gate passes.",
  "reason": "Payment UI portal controls, active Branch/POP chooser refresh, status text and logo presentation only. No credential handling, provider verification, authorization, tenant policy, payment or settlement changes.",
  "previous_baseline": "b3d3bc3572f6f6508b90793417a141244aeb0a3b; retain the historical owner-confirmed Phase 1 baseline and previous payment form approval.",
  "affected_boundaries": [
    "phase1-additional-payment-portal-logo-ui-exact"
  ],
  "affected_files": [
    "app/routes/settings-payments.tsx",
    "app/routes/settings.payments.bkash-v2.tsx",
    "docs/mikrotik-pppoe-installer-freeze.json",
    "scripts/test-phase1-api-baseline.mjs"
  ],
  "approved_changes": [
    {
      "path": "app/routes/settings-payments.tsx",
      "baseline_sha256": "61a56067c9fa1b5244efb0e318d4d4ad043d74af7a4c063c7905eddb86b1090a",
      "previous_candidate_sha256": "df251c86610fca0bb8d9117694948f11325b02a6ac5a4f42aaa72d8664763170",
      "candidate_sha256": "f644e4e1d64e37bdb6d34a1ccb9d58ec7ca396797e1a8df7bc6ee49d1994be99"
    },
    {
      "path": "app/routes/settings.payments.bkash-v2.tsx",
      "previous_candidate_sha256": "384be5a141c35ac275d9aabbe6a1e50c3e4d9899d9f64a4e0a9b5d4ec9225cf6",
      "candidate_sha256": "a0dedca6792173379f3d90617528c11a8999a1eb67a6a05624995e20b7a82bfa"
    }
  ],
  "acceptance_evidence": "Source privacy and focused synthetic payment and layout checks passed before scoped approval; canonical exact-tree Node 22 QA including browser evidence, release gates and post-live verification required. No production change or payment was performed."
};
const vaultApproval={
  "id": "owner-20261222-payment-merchant-vault-exact",
  "status": "approved-pending-live-confirmation",
  "owner_warning": "Existing PR #1048 adds a global draft decrypt helper scoped by tenant, provider and mode; legacy branch/POP decryption scope remains unchanged. Incorrect scope or an unauthorized candidate could compromise credential isolation. Targeted vault tests, exact guarded build and live identity verification required; rollback retains previous live version.",
  "owner_approval": "2026-12-22 Asia/Dhaka: হ্যাঁ, শুধু এই exact hash exception ও gated Live অনুমোদন",
  "reason": "Record the exact existing PR #1048 merchant-vault source candidate only. Preserve historical accepted source hash and all other boundaries. No source, credential, database or MikroTik changes.",
  "source_commit": "1fa52fe5c9c8e095e62ea8aa9986c01fe2b66fff",
  "previous_baseline": "Owner-confirmed live commit 2044cc42f499555cc7bee646e24a92b6d878ce38; historical app/lib/payment-merchant-vault.server.ts SHA-256 902487ff513d5ca81aa64bed221875438967c444ff6eba441ed81a1fe5b7dd3c retained.",
  "affected_boundaries": [
    "phase1-additional-payment-merchant-vault"
  ],
  "affected_files": [
    "app/lib/payment-merchant-vault.server.ts",
    "docs/mikrotik-pppoe-installer-freeze.json",
    "scripts/test-phase1-api-baseline.mjs"
  ],
  "approved_changes": [
    {
      "path": "app/lib/payment-merchant-vault.server.ts",
      "baseline_sha256": "902487ff513d5ca81aa64bed221875438967c444ff6eba441ed81a1fe5b7dd3c",
      "candidate_sha256": "dfcf9d4e34ed4243fd04350c59a56b8f061332237c127111c3aeac6345f44968"
    }
  ],
  "acceptance_evidence": "Normalized SHA-256 matches owner-confirmed baseline, PR #1048 merged source and current Main. Local Node 24 exact Phase 1 guard (86 rejection fixtures and CRLF) and synthetic exact-vault tests passed: global tenant/profile/provider/environment/account scope, legacy branch/POP compatibility, wrong-key/cross-scope denial and invalid envelope rejection. Exact PR/Main and canonical Node 22 build, independent live verification and post-live owner acceptance still required."
};
function verifyVaultApproval(value){
  const change=vaultApproval.approved_changes[0];
  const records=value.owner_unfreeze_records.filter(r=>r&&(r.id===vaultApproval.id||r.affected_boundaries?.includes(vaultApproval.affected_boundaries[0])||r.affected_files?.includes(change.path)||r.approved_changes?.some(c=>c?.path===change.path)||r.approved_change?.path===change.path));
  assert.equal(records.length,1,"Exactly one owner-approved merchant vault candidate");
  assert.deepEqual(records[0],vaultApproval,"Merchant vault exception exceeds exact owner-approved scope");
}
function verifyV2Approval(value){
  const paths=v2Approval.approved_changes.map(c=>c.path);
  const records=value.owner_unfreeze_records.filter(r=>r&&r.id!==previewApproval.id&&r.id!==erpTestApproval.id&&r.id!==v2RuntimeApproval.id&&r.id!==paymentUiApproval.id&&r.id!==nagadApproval.id&&r.id!==nagadEgressApproval.id&&r.id!==nagadAuditApproval.id&&r.id!==upayApproval.id&&r.id!==totalDueApproval.id&&r.id!==uniformApproval.id&&r.id!==paymentFormApproval.id&&r.id!==paymentPortalUiApproval.id&&(
    r.id===v2Approval.id||r.affected_boundaries?.some(b=>v2Approval.affected_boundaries.includes(b))||
    r.approved_changes?.some(c=>paths.includes(c?.path))||paths.includes(r.approved_change?.path)
  ));
  assert.equal(records.length,1,"Exactly one V2-specific approval is required");
  assert.deepEqual(records[0],v2Approval,"V2 exception exceeds the exact owner-approved scope");
  const uiRecords=value.owner_unfreeze_records.filter(r=>r?.id===paymentUiApproval.id);
  assert.equal(uiRecords.length,1,"Exactly one scoped Payments UI approval");
  assert.deepEqual(uiRecords[0],paymentUiApproval);
  const nagadRecords=value.owner_unfreeze_records.filter(r=>r&&(r.id===nagadApproval.id||r.affected_boundaries?.includes(nagadApproval.affected_boundaries[0])));
  assert.equal(nagadRecords.length,1,"Exactly one Nagad-specific approval");
  assert.deepEqual(nagadRecords[0],nagadApproval);
  assert.equal(nagadApproval.approved_changes[0].previous_candidate_sha256,paymentUiApproval.approved_changes[0].candidate_sha256);
  assert.equal(nagadApproval.approved_changes[1].previous_candidate_sha256,v2RuntimeApproval.approved_changes[0].candidate_sha256);
  const egressRecords=value.owner_unfreeze_records.filter(r=>r&&(r.id===nagadEgressApproval.id||r.affected_boundaries?.includes(nagadEgressApproval.affected_boundaries[0])));
  assert.equal(egressRecords.length,1,"Exactly one owner-approved Nagad egress candidate");
  assert.deepEqual(egressRecords[0],nagadEgressApproval);
  assert.equal(nagadEgressApproval.approved_changes[0].previous_candidate_sha256,nagadApproval.approved_changes[0].candidate_sha256);
  const nagadAuditRecords=value.owner_unfreeze_records.filter(r=>r&&(r.id===nagadAuditApproval.id||r.affected_boundaries?.includes(nagadAuditApproval.affected_boundaries[0])));
  assert.equal(nagadAuditRecords.length,1);assert.deepEqual(nagadAuditRecords[0],nagadAuditApproval);
  assert.equal(nagadAuditApproval.approved_changes[0].previous_candidate_sha256,nagadEgressApproval.approved_changes[0].candidate_sha256);
  const uniformRecords=value.owner_unfreeze_records.filter(r=>r&&(r.id===uniformApproval.id||r.affected_boundaries?.includes(uniformApproval.affected_boundaries[0])));
  assert.equal(uniformRecords.length,1);assert.deepEqual(uniformRecords[0],uniformApproval);
  assert.equal(uniformApproval.approved_changes[0].previous_candidate_sha256,upayApproval.approved_changes[0].candidate_sha256);
  const paymentFormRecords=value.owner_unfreeze_records.filter(r=>r&&(r.id===paymentFormApproval.id||r.affected_boundaries?.includes(paymentFormApproval.affected_boundaries[0])));
  assert.equal(paymentFormRecords.length,1,"Exactly one scoped approved payment form candidate");
  assert.deepEqual(paymentFormRecords[0],paymentFormApproval,"Payment form exception exceeds exact owner-approved scope");
  assert.equal(paymentFormApproval.approved_changes[0].previous_candidate_sha256,uniformApproval.approved_changes[0].candidate_sha256);
  const paymentPortalUiRecords=value.owner_unfreeze_records.filter(r=>r&&(r.id===paymentPortalUiApproval.id||r.affected_boundaries?.includes(paymentPortalUiApproval.affected_boundaries[0])||r.approved_changes?.some(c=>c?.path===paymentPortalUiApproval.approved_changes[1].path)||r.approved_change?.path===paymentPortalUiApproval.approved_changes[1].path||r.affected_files?.includes(paymentPortalUiApproval.approved_changes[1].path)));
  assert.equal(paymentPortalUiRecords.length,1,"Exactly one owner-approved portal and logo UI candidate");
  assert.deepEqual(paymentPortalUiRecords[0],paymentPortalUiApproval,"Payment portal UI exception exceeds exact owner-approved scope");
  assert.equal(paymentPortalUiApproval.approved_changes[0].previous_candidate_sha256,paymentFormApproval.approved_changes[0].candidate_sha256);
  assert.equal(paymentPortalUiApproval.approved_changes[0].baseline_sha256,paymentFormApproval.approved_changes[0].baseline_sha256);
  const totalDueRecords=value.owner_unfreeze_records.filter(r=>r&&(r.id===totalDueApproval.id||r.affected_boundaries?.includes(totalDueApproval.affected_boundaries[0])));
  assert.equal(totalDueRecords.length,1,"Exactly one PayBill total due approval");assert.deepEqual(totalDueRecords[0],totalDueApproval,"PayBill total due exception exceeds exact owner-approved scope");
  assert.equal(totalDueApproval.approved_changes[0].previous_candidate_sha256,upayApproval.approved_changes[1].candidate_sha256);
  const upayRecords=value.owner_unfreeze_records.filter(r=>r&&(r.id===upayApproval.id||r.affected_boundaries?.includes(upayApproval.affected_boundaries[0])));
  assert.equal(upayRecords.length,1,"Exactly one upay scoped approval");assert.deepEqual(upayRecords[0],upayApproval);
  assert.equal(upayApproval.approved_changes[0].previous_candidate_sha256,nagadAuditApproval.approved_changes[0].candidate_sha256);
  assert.equal(upayApproval.approved_changes[1].previous_candidate_sha256,nagadApproval.approved_changes[1].candidate_sha256);
  const previewRecords=value.owner_unfreeze_records.filter(r=>r&&(r.id===previewApproval.id||r.affected_boundaries?.includes(previewApproval.affected_boundaries[0])));
  assert.equal(previewRecords.length,1,"Exactly one TEST-001 preview approval");
  assert.deepEqual(previewRecords[0],previewApproval,"TEST-001 preview scope exceeds owner approval");
  const erpTestRecords=value.owner_unfreeze_records.filter(r=>r&&(r.id===erpTestApproval.id||r.affected_boundaries?.includes(erpTestApproval.affected_boundaries[0])));
  assert.equal(erpTestRecords.length,1,"Exactly one ERP Sandbox approval");
  assert.deepEqual(erpTestRecords[0],erpTestApproval,"ERP Sandbox exception exceeds exact approved scope");
  const runtimeRecords=value.owner_unfreeze_records.filter(r=>r&&(r.id===v2RuntimeApproval.id||r.affected_boundaries?.includes(v2RuntimeApproval.affected_boundaries[0])));
  assert.equal(runtimeRecords.length,1,"Exactly one V2 runtime approval");
  assert.deepEqual(runtimeRecords[0],v2RuntimeApproval);
  assert.equal(v2RuntimeApproval.approved_changes[0].previous_candidate_sha256,erpTestApproval.approved_changes[0].candidate_sha256);
  assert.equal(erpTestApproval.approved_changes[0].previous_candidate_sha256,previewApproval.approved_changes[0].candidate_sha256);
  assert.equal(previewApproval.approved_changes[0].previous_candidate_sha256,v2Approval.approved_changes.find(c=>c.path===previewApproval.approved_changes[0].path)?.candidate_sha256);

}

function verify(value,read){
  const accepted=value.owner_confirmed_baseline;
  assert.equal(accepted?.confirmed_live_commit,"2044cc42f499555cc7bee646e24a92b6d878ce38");
  assert.equal(hash(JSON.stringify(accepted)),"49540ca35cd9bbe887df28c83b992395621326df577ad6f9dc575126b49b4209","The owner-confirmed acceptance record changed; Phase 1 does not authorize unlocking it.");
  assert.equal(value.state,"frozen");
  assert.equal(accepted.protected_boundary_count,67);
  assert.deepEqual(value.protected.map(entry=>entry.id),accepted.protected_boundary_ids);
  assert.equal(accepted.additional_frozen_files.length,14);
  assert.ok(Array.isArray(value.owner_unfreeze_records),"Missing scoped publisher approval records");
  const records=value.owner_unfreeze_records.filter(record=>record&&record.id!==v2PublisherApproval.id&&record.id!==recoveryPublisherApproval.id&&record.id!==currentPredecessorApproval.id&&(
    record.id===approvalId||record.approved_change?.path===approvedChange.path||
    record.approved_changes?.some(change=>change.path===approvedChange.path)||
    record.affected_files?.includes(approvedChange.path)||record.affected_boundaries?.includes(approvedBoundary)
  ));
  assert.equal(records.length,1,"Exactly one scoped publisher approval is required");
  const record=records[0];
  assert.deepEqual(Object.keys(record).sort(),approvalKeys,"Unexpected scoped publisher approval fields");
  assert.equal(record.id,approvalId);
  assert.equal(record.status,"approved-pending-live-confirmation");
  assert.equal(record.owner_reply,"thik  kore deploye kor");
  assert.deepEqual(record.affected_files,approvedFiles);
  assert.deepEqual(record.affected_boundaries,[approvedBoundary]);
  // Never trust an arbitrary path or replacement hash supplied by a manifest.
  assert.deepEqual(record.approved_change,approvedChange,"Publisher exception exceeds the exact owner-approved candidate");
  for(const field of ["owner_warning","owner_approval","reason","previous_baseline","acceptance_evidence"])
    assert.ok(typeof record[field]==="string"&&record[field].trim().length>0,`Missing publisher approval audit field: ${field}`);
  const newPublisherRecords=value.owner_unfreeze_records.filter(r=>r&&(r.id===v2PublisherApproval.id||r.affected_boundaries?.includes(v2PublisherApproval.affected_boundaries[0])));
  assert.equal(newPublisherRecords.length,1,"Exactly one V2 publisher approval");
  assert.deepEqual(newPublisherRecords[0],v2PublisherApproval,"V2 publisher must match exact approved candidate");
  assert.equal(v2PublisherApproval.approved_changes[0].previous_candidate_sha256,approvedChange.candidate_sha256);
  const recoveryRecords=value.owner_unfreeze_records.filter(r=>r&&(r.id===recoveryPublisherApproval.id||r.affected_boundaries?.includes(recoveryPublisherApproval.affected_boundaries[0])));
  assert.equal(recoveryRecords.length,1,"Exactly one scoped identity recovery approval");
  assert.deepEqual(recoveryRecords[0],recoveryPublisherApproval,"Identity recovery approval must be exact");
  assert.equal(recoveryPublisherApproval.approved_changes[0].previous_candidate_sha256,v2PublisherApproval.approved_changes[0].candidate_sha256);
  const currentRecords=value.owner_unfreeze_records.filter(r=>r&&(r.id===currentPredecessorApproval.id||r.affected_boundaries?.includes(currentPredecessorApproval.affected_boundaries[0])));
  assert.equal(currentRecords.length,1,"Exactly one approved current predecessor recovery");
  assert.deepEqual(currentRecords[0],currentPredecessorApproval,"Current predecessor recovery must match the approved scope");
  assert.equal(currentPredecessorApproval.approved_changes[0].previous_candidate_sha256,recoveryPublisherApproval.approved_changes[0].candidate_sha256);
  assert.equal(currentPredecessorApproval.approved_changes[0].baseline_sha256,approvedChange.baseline_sha256);
  const currentSource=read(approvedChange.path).replace(/\r\n/g,"\n");
  const currentVersion="3f1ae070-fe36-4fb1-81b1-9ae940929fc6";
  const previousVersion="adb19b2c-a234-42d0-aed6-6b83757cbb5d";
  assert.equal(currentSource.split(currentVersion).length,2,"Current predecessor pin must appear exactly once");
  assert.ok(!currentSource.includes(previousVersion),"Retired predecessor pin must not remain");
  assert.equal(hash(currentSource.replace(currentVersion,previousVersion)),recoveryPublisherApproval.approved_changes[0].candidate_sha256,"Only the authorized predecessor pin may change");
  verifyTimerApproval(value);
  verifyV2Approval(value);
  verifyVaultApproval(value);
  const bkashUi=paymentPortalUiApproval.approved_changes[1];
  assert.equal(hash(read(bkashUi.path).replace(/\r\n/g,"\n")),bkashUi.candidate_sha256,"Exact approved bKash UI changed");
  for(const entry of accepted.additional_frozen_files){
    const publisher=entry.path===approvedChange.path;
    if(publisher)assert.equal(entry.sha256,approvedChange.baseline_sha256,"Historical publisher baseline changed");
    const timer=timerApproval.approved_changes.find(change=>change.path===entry.path);
    if(timer)assert.equal(entry.sha256,timer.baseline_sha256,"Historical timer display baseline changed");
    const v2=v2Approval.approved_changes.find(change=>change.path===entry.path);
    if(v2)assert.equal(entry.sha256,v2.baseline_sha256,"Historical V2 baseline changed");
    const preview=previewApproval.approved_changes.find(change=>change.path===entry.path);
    if(preview)assert.equal(entry.sha256,preview.baseline_sha256,"Historical TEST-001 baseline changed");
    const erpTest=erpTestApproval.approved_changes.find(change=>change.path===entry.path);
    if(erpTest)assert.equal(entry.sha256,erpTest.baseline_sha256,"Historical ERP Sandbox baseline changed");
    const v2Runtime=v2RuntimeApproval.approved_changes.find(change=>change.path===entry.path);
    if(v2Runtime)assert.equal(entry.sha256,v2Runtime.baseline_sha256,"Historical V2 runtime baseline changed");
    const paymentUi=paymentUiApproval.approved_changes.find(change=>change.path===entry.path);
    if(paymentUi)assert.equal(entry.sha256,paymentUi.baseline_sha256);
    const nagad=nagadApproval.approved_changes.find(change=>change.path===entry.path);
    if(nagad)assert.equal(entry.sha256,nagad.baseline_sha256);
    const egress=nagadEgressApproval.approved_changes.find(change=>change.path===entry.path);
    if(egress)assert.equal(entry.sha256,egress.baseline_sha256);
    const audit=nagadAuditApproval.approved_changes.find(change=>change.path===entry.path);
    if(audit)assert.equal(entry.sha256,audit.baseline_sha256);
    const upay=upayApproval.approved_changes.find(change=>change.path===entry.path);
    if(upay)assert.equal(entry.sha256,upay.baseline_sha256);
    const uniform=uniformApproval.approved_changes.find(change=>change.path===entry.path);
    if(uniform)assert.equal(entry.sha256,uniform.baseline_sha256);
    const vault=vaultApproval.approved_changes.find(change=>change.path===entry.path);
    if(vault)assert.equal(entry.sha256,vault.baseline_sha256,"Historical merchant vault baseline changed");
    const paymentForm=paymentFormApproval.approved_changes.find(change=>change.path===entry.path);
    if(paymentForm)assert.equal(entry.sha256,paymentForm.baseline_sha256,"Historical Payments form baseline changed");
    const totalDue=totalDueApproval.approved_changes.find(change=>change.path===entry.path);
    if(totalDue)assert.equal(entry.sha256,totalDue.baseline_sha256);
    const paymentPortalUi=paymentPortalUiApproval.approved_changes.find(change=>change.path===entry.path);
    if(paymentPortalUi)assert.equal(entry.sha256,paymentPortalUi.baseline_sha256,"Historical portal UI baseline changed");
    const expected=paymentPortalUi?.candidate_sha256??totalDue?.candidate_sha256??paymentForm?.candidate_sha256??vault?.candidate_sha256??uniform?.candidate_sha256??upay?.candidate_sha256??audit?.candidate_sha256??egress?.candidate_sha256??nagad?.candidate_sha256??paymentUi?.candidate_sha256??(publisher?currentPredecessorApproval.approved_changes[0].candidate_sha256:timer?.candidate_sha256??v2Runtime?.candidate_sha256??erpTest?.candidate_sha256??preview?.candidate_sha256??v2?.candidate_sha256??entry.sha256);
    assert.equal(hash(read(entry.path).replace(/\r\n/g,"\n")),expected,`Owner-locked Phase 1 baseline changed: ${entry.path}`);
  }
}

const read=path=>readFileSync(resolve(root,path),"utf8");
verify(manifest,read);

// Exercise authorization rejection in memory; never write fixture changes to source.
let rejected=0;
const reject=(change,reader=read)=>{
  const fixture=structuredClone(manifest);
  change(fixture);
  assert.throws(()=>verify(fixture,reader),assert.AssertionError);
  rejected++;
};
const approval=value=>value.owner_unfreeze_records.find(record=>record.id===approvalId);
reject(value=>{value.owner_unfreeze_records=value.owner_unfreeze_records.filter(record=>record.id!==approvalId);});
reject(value=>{value.owner_unfreeze_records.push(structuredClone(approval(value)));});
reject(value=>{value.owner_unfreeze_records.push({...structuredClone(approval(value)),id:"unapproved-second-publisher"});});
reject(value=>{approval(value).id="unapproved-publisher";});
reject(value=>{approval(value).status="accepted-live";});
reject(value=>{approval(value).owner_reply="";});
reject(value=>{approval(value).affected_files.push("app/lib/payment-settlement.server.ts");});
reject(value=>{approval(value).affected_boundaries.push("another-boundary");});
reject(value=>{approval(value).approved_change.path="scripts/another-publisher.sh";});
reject(value=>{approval(value).approved_change.baseline_sha256="0".repeat(64);});
reject(value=>{approval(value).approved_change.candidate_sha256="0".repeat(64);});
reject(value=>{approval(value).approved_change.candidate_source_commit="0".repeat(40);});
reject(value=>{approval(value).allow_other_files=true;});
for(const field of ["owner_warning","owner_approval","reason","previous_baseline","acceptance_evidence"])
  reject(value=>{approval(value)[field]="";});
reject(value=>{value.owner_confirmed_baseline.additional_frozen_files.at(-1).sha256=approvedChange.candidate_sha256;});
reject(value=>{value.protected.pop();});
for(const entry of manifest.owner_confirmed_baseline.additional_frozen_files)
  reject(()=>{},path=>read(path)+(path===entry.path?"\n# unapproved drift\n":""));
reject(value=>{approval(value).approved_change.candidate_sha256=hash(read(approvedChange.path)+"\n# unapproved drift\n");},
  path=>read(path)+(path===approvedChange.path?"\n# unapproved drift\n":""));
const timerRecord=value=>value.owner_unfreeze_records.find(record=>record.id===timerApproval.id);
reject(value=>{value.owner_unfreeze_records=value.owner_unfreeze_records.filter(record=>record.id!==timerApproval.id);});
reject(value=>{value.owner_unfreeze_records.push(structuredClone(timerRecord(value)));});
reject(value=>{value.owner_unfreeze_records.push({id:"unapproved-timer",approved_changes:[timerApproval.approved_changes[0]]});});
reject(value=>{timerRecord(value).affected_files.push("app/lib/connection-duration.ts");});
reject(value=>{timerRecord(value).affected_boundaries.push("another-boundary");});
reject(value=>{timerRecord(value).owner_warning="unrelated-approval";});
reject(value=>{timerRecord(value).status="accepted-live";});
for(const [index,change] of timerApproval.approved_changes.entries()){
  reject(value=>{timerRecord(value).approved_changes[index].path="app/lib/connection-duration.ts";});
  reject(value=>{timerRecord(value).approved_changes[index].baseline_sha256="0".repeat(64);});
  reject(value=>{timerRecord(value).approved_changes[index].candidate_sha256=hash(read(change.path)+"\n# unapproved timer drift\n");},
    path=>read(path)+(path===change.path?"\n# unapproved timer drift\n":""));
}
const v2Record=value=>value.owner_unfreeze_records.find(record=>record.id===v2Approval.id);
reject(value=>{value.owner_unfreeze_records=value.owner_unfreeze_records.filter(record=>record.id!==v2Approval.id);});
reject(value=>{value.owner_unfreeze_records.push(structuredClone(v2Record(value)));});
reject(value=>{v2Record(value).affected_files.push("app/lib/receive-cancel.server.ts");});
reject(value=>{v2Record(value).status="accepted-live";});
for(const [index,change] of v2Approval.approved_changes.entries()){
  reject(value=>{v2Record(value).approved_changes[index].path="app/lib/receive-cancel.server.ts";});
  reject(value=>{v2Record(value).approved_changes[index].baseline_sha256="0".repeat(64);});
  reject(value=>{v2Record(value).approved_changes[index].candidate_sha256=hash(read(change.path)+"\n# V2 drift\n");},
    path=>read(path)+(path===change.path?"\n# V2 drift\n":""));
}
const previewRecord=value=>value.owner_unfreeze_records.find(record=>record.id===previewApproval.id);
reject(value=>{value.owner_unfreeze_records=value.owner_unfreeze_records.filter(record=>record.id!==previewApproval.id);});
reject(value=>{value.owner_unfreeze_records.push(structuredClone(previewRecord(value)));});
reject(value=>{previewRecord(value).approved_changes[0].candidate_sha256="0".repeat(64);});
reject(value=>{previewRecord(value).approved_changes[0].previous_candidate_sha256="0".repeat(64);});
reject(value=>{previewRecord(value).affected_files.push("app/routes/settings-payments.tsx");});
const erpTestRecord=value=>value.owner_unfreeze_records.find(record=>record.id===erpTestApproval.id);
reject(value=>{value.owner_unfreeze_records=value.owner_unfreeze_records.filter(record=>record.id!==erpTestApproval.id);});
reject(value=>{value.owner_unfreeze_records.push(structuredClone(erpTestRecord(value)));});
reject(value=>{erpTestRecord(value).approved_changes[0].candidate_sha256="0".repeat(64);});
reject(value=>{erpTestRecord(value).approved_changes[0].previous_candidate_sha256="0".repeat(64);});
reject(value=>{erpTestRecord(value).affected_files.push("app/routes/settings-payments.tsx");});
const v2PublisherRecord=value=>value.owner_unfreeze_records.find(r=>r.id===v2PublisherApproval.id);
reject(value=>{value.owner_unfreeze_records=value.owner_unfreeze_records.filter(r=>r.id!==v2PublisherApproval.id);});
reject(value=>{value.owner_unfreeze_records.push(structuredClone(v2PublisherRecord(value)));});
reject(value=>{v2PublisherRecord(value).approved_changes[0].candidate_sha256="0".repeat(64);});
reject(value=>{v2PublisherRecord(value).approved_changes[0].previous_candidate_sha256="0".repeat(64);});
reject(value=>{v2PublisherRecord(value).affected_files.push("app/routes/settings-payments.tsx");});
const recoveryRecord=value=>value.owner_unfreeze_records.find(r=>r.id===recoveryPublisherApproval.id);
reject(value=>{value.owner_unfreeze_records=value.owner_unfreeze_records.filter(r=>r.id!==recoveryPublisherApproval.id);});
reject(value=>{value.owner_unfreeze_records.push(structuredClone(recoveryRecord(value)));});
reject(value=>{recoveryRecord(value).approved_changes[0].candidate_sha256="0".repeat(64);});
const currentRecord=value=>value.owner_unfreeze_records.find(r=>r.id===currentPredecessorApproval.id);
reject(value=>{value.owner_unfreeze_records=value.owner_unfreeze_records.filter(r=>r.id!==currentPredecessorApproval.id);});
reject(value=>{value.owner_unfreeze_records.push(structuredClone(currentRecord(value)));});
reject(value=>{currentRecord(value).approved_changes[0].candidate_sha256="0".repeat(64);});
reject(value=>{currentRecord(value).approved_changes[0].previous_candidate_sha256="0".repeat(64);});
reject(value=>{currentRecord(value).affected_files.push("app/lib/payment-settlement.server.ts");});
reject(value=>{currentRecord(value).affected_boundaries.push("unapproved-boundary");});
reject(value=>{currentRecord(value).status="accepted-live";});
reject(()=>{},path=>path===approvedChange.path?read(path).replace("3f1ae070-fe36-4fb1-81b1-9ae940929fc6","adb19b2c-a234-42d0-aed6-6b83757cbb5d"):read(path));
const v2RuntimeRecord=value=>value.owner_unfreeze_records.find(r=>r.id===v2RuntimeApproval.id);
reject(value=>{value.owner_unfreeze_records=value.owner_unfreeze_records.filter(r=>r.id!==v2RuntimeApproval.id);});
reject(value=>{v2RuntimeRecord(value).approved_changes[0].candidate_sha256="0".repeat(64);});
const vaultRecord=value=>value.owner_unfreeze_records.find(r=>r.id===vaultApproval.id);
reject(value=>{value.owner_unfreeze_records=value.owner_unfreeze_records.filter(r=>r.id!==vaultApproval.id);});
reject(value=>{value.owner_unfreeze_records.push(structuredClone(vaultRecord(value)));});
reject(value=>{value.owner_unfreeze_records.push({id:"unapproved-vault",affected_files:[vaultApproval.approved_changes[0].path]});});
reject(value=>{vaultRecord(value).approved_changes[0].baseline_sha256="0".repeat(64);});
reject(value=>{vaultRecord(value).approved_changes[0].candidate_sha256="0".repeat(64);});
reject(value=>{vaultRecord(value).affected_boundaries.push("unapproved-boundary");});
reject(value=>{vaultRecord(value).affected_files.push("app/lib/payment-settlement.server.ts");});
reject(value=>{vaultRecord(value).status="accepted-live";});
const paymentFormRecord=value=>value.owner_unfreeze_records.find(r=>r.id===paymentFormApproval.id);
const paymentFormPath=paymentFormApproval.approved_changes[0].path;
reject(value=>{value.owner_unfreeze_records=value.owner_unfreeze_records.filter(r=>r.id!==paymentFormApproval.id);});
reject(value=>{value.owner_unfreeze_records.push(structuredClone(paymentFormRecord(value)));});
reject(value=>{value.owner_unfreeze_records.push({id:"unapproved-payment-form",approved_changes:[paymentFormApproval.approved_changes[0]]});});
reject(value=>{paymentFormRecord(value).approved_changes[0].path="app/lib/payment-merchant-vault.server.ts";});
reject(value=>{paymentFormRecord(value).approved_changes[0].baseline_sha256="0".repeat(64);});
reject(value=>{paymentFormRecord(value).approved_changes[0].previous_candidate_sha256="0".repeat(64);});
reject(value=>{paymentFormRecord(value).approved_changes[0].candidate_sha256="0".repeat(64);});
reject(value=>{paymentFormRecord(value).affected_boundaries.push("unapproved-boundary");});
reject(value=>{paymentFormRecord(value).affected_files.push("app/lib/payment-merchant-vault.server.ts");});
reject(value=>{paymentFormRecord(value).status="accepted-live";});
reject(()=>{},path=>path===paymentFormPath?read(path)+"\n// unapproved drift\n":read(path));
const paymentPortalUiRecord=value=>value.owner_unfreeze_records.find(r=>r.id===paymentPortalUiApproval.id);
reject(value=>{value.owner_unfreeze_records=value.owner_unfreeze_records.filter(r=>r.id!==paymentPortalUiApproval.id);});
reject(value=>{value.owner_unfreeze_records.push(structuredClone(paymentPortalUiRecord(value)));});
reject(value=>{value.owner_unfreeze_records.push({id:"unapproved-bkash-ui",approved_changes:[paymentPortalUiApproval.approved_changes[1]]});});
reject(value=>{paymentPortalUiRecord(value).affected_files.push("app/lib/payment-settlement.server.ts");});
reject(value=>{paymentPortalUiRecord(value).affected_boundaries.push("unapproved-boundary");});
reject(value=>{paymentPortalUiRecord(value).status="accepted-live";});
for(const [index,change] of paymentPortalUiApproval.approved_changes.entries()){
  reject(value=>{paymentPortalUiRecord(value).approved_changes[index].path="app/lib/payment-merchant-vault.server.ts";});
  reject(value=>{paymentPortalUiRecord(value).approved_changes[index].previous_candidate_sha256="0".repeat(64);});
  reject(value=>{paymentPortalUiRecord(value).approved_changes[index].candidate_sha256="0".repeat(64);});
  reject(()=>{},path=>path===change.path?read(path)+"\n// unapproved UI drift\n":read(path));
}
reject(value=>{paymentPortalUiRecord(value).approved_changes[0].baseline_sha256="0".repeat(64);});
verify(manifest,path=>read(path).replace(/\r\n/g,"\n").replace(/\n/g,"\r\n"));
const totalDueRecord=value=>value.owner_unfreeze_records.find(record=>record.id===totalDueApproval.id);
reject(value=>{value.owner_unfreeze_records=value.owner_unfreeze_records.filter(record=>record.id!==totalDueApproval.id);});
reject(value=>{value.owner_unfreeze_records.push(structuredClone(totalDueRecord(value)));});
reject(value=>{totalDueRecord(value).approved_changes[0].candidate_sha256=hash(read("app/lib/payment-settlement.server.ts")+"\n// total due drift\n");});
reject(value=>{totalDueRecord(value).affected_files.push("app/lib/payment-provider-verification.server.ts");});
console.log(`PASS Phase 1 owner-confirmed 2044cc4 baseline: 67 canonical boundaries retained; 14 additional files verified against historical or explicitly approved exact candidate hashes, including merchant vault; ${rejected} rejection fixtures and CRLF checkout passed. New post-live lifetime acceptance remains pending.`);

