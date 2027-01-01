import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { inspect, privatePatch } from "./private-repo-readiness.mjs";

const flow = (permissions, ...jobs) => `name: x\non: push\n${permissions}jobs:\n${jobs.join("")}`;
const job = (name, guard, rest = "") => `  ${name}:\n    if: ${guard}\n    runs-on: ubuntu-latest\n${rest}`;
const open = "github.repository == 'acme/erp' && github.event.repository.private == false", held = "github.repository != 'acme/erp'";
const checkout = "    steps:\n      - uses: actions/checkout@v4\n        with:\n          persist-credentials: false\n";
const sample = new Map([
  [".github/workflows/a.yml", flow("permissions:\n  actions: read\n",
    job("build", open, "    environment: live\n" + checkout + "      - run: git fetch origin main\n"), job("deploy", held, "    environment: live\n" + checkout))],
  [".github/workflows/b.yml", flow("permissions:\n  contents: read\n", job("test", "github.repository == 'acme/erp'", checkout))],
  ["tools/install.sh", "# see https://github.com/acme/erp/pull/1\ncurl https://raw.githubusercontent.com/acme/erp/main/x\ngit clone https://github.com/acme/erp.git\n"],
]);
const build = ".github/workflows/a.yml:6 build";
assert.deepEqual(inspect(sample), { repo: "acme/erp", skipped: [build], checkout: [build], git: [build], environment: [build], feature: [],
  links: ["tools/install.sh:2", "tools/install.sh:3"], hosted: [build, ".github/workflows/b.yml:6 test"] }, "a held job is not counted");

// The printed change applies to the real workflows, leaves no public-only job, and is complete.
const folder = ".github/workflows/", test = "scripts/test-qa-fixture-preflight.mjs", work = mkdtempSync(join(tmpdir(), "erp-private-"));
try {
  const paths = [...readdirSync(folder).filter(name => /\.ya?ml$/.test(name)).map(name => folder + name), test];
  const read = root => new Map(paths.map(path => [path, readFileSync(join(root, path), "utf8")]));
  const before = read("."), jobs = inspect(before).skipped.length, patch = privatePatch(before);
  for (const [path, text] of before) { mkdirSync(dirname(join(work, path)), { recursive: true }); writeFileSync(join(work, path), text); }
  if (patch) execFileSync("git", ["apply", "-"], { cwd: work, input: patch });
  const after = read(work), ready = inspect(after);
  assert.deepEqual([ready.skipped, ready.checkout, ready.git], [[], [], []]);
  assert.equal(privatePatch(after), "", "running it twice changes nothing more");
  const plain = text => text.replaceAll("(github.event.repository.private == false || vars.ERP_PRIVATE_QA_ENABLED == 'true')", "github.event.repository.private == false");
  for (const [path, text] of after) assert.equal(plain(text), plain(before.get(path)), `${path}: only the condition changes`);
  console.log(`PASS private repository check: ${jobs} public-only jobs listed, reviewed CI change applies cleanly, workflows untouched`);
} finally { rmSync(work, { recursive: true }); }
