// Read-only: lists what would stop working if this repository became private. Changes no file or setting.
//   npm run -s check:private-repo              report, exit 1 while something must change first
//   npm run -s check:private-repo -- --patch   print the CI change for review and git apply
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const publicOnly = "github.event.repository.private == false";
const switchable = `(${publicOnly} || vars.ERP_PRIVATE_QA_ENABLED == 'true')`;
// This test pins the same condition, so both change together.
const pinned = "scripts/test-qa-fixture-preflight.mjs";
const isWorkflow = path => /^\.github\/workflows\/[^/]+\.ya?ml$/.test(path);
const lineOf = (text, index) => text.slice(0, index).split("\n").length;

function jobsOf(source) {
  const start = source.search(/^jobs:[ \t]*\r?$/m), jobs = [];
  if (start < 0) return { head: source, jobs };
  const names = [...source.slice(start).matchAll(/^  ([\w-]+):[ \t]*\r?$/gm)];
  names.forEach((found, i) => {
    const from = start + found.index, to = names[i + 1] ? start + names[i + 1].index : source.length;
    jobs.push({ name: found[1], line: lineOf(source, from), body: source.slice(from, to) });
  });
  return { head: source.slice(0, start), jobs };
}
const grants = (text, indent) => text.match(new RegExp(`^ {${indent}}permissions:(.*(?:\\r?\\n {${indent + 1},}.*)*)`, "m"))?.[1];

// files: Map of tracked path to text.
export function inspect(files) {
  const flows = [...files].filter(([path]) => isWorkflow(path)).map(([path, source]) => ({ path, ...jobsOf(source) }));
  const repo = flows.flatMap(flow => flow.jobs).map(job => job.body.match(/github\.repository == '([\w.-]+\/[\w.-]+)'/)?.[1]).find(Boolean);
  if (!repo) throw Error("No workflow names this repository");
  const found = { skipped: [], checkout: [], git: [], links: [], environment: [], feature: [], hosted: [] };
  for (const { path, head, jobs } of flows) for (const { name, line, body } of jobs) {
    // A held job never runs in this repository, public or private.
    if (body.includes(`github.repository != '${repo}'`)) continue;
    const at = `${path}:${line} ${name}`;
    if (body.replaceAll(switchable, "").includes(publicOnly)) found.skipped.push(at);
    const granted = grants(body, 4) ?? grants(head, 0);
    if (body.includes("actions/checkout@") && granted !== undefined && !/contents: *(?:read|write)|(?:read|write)-all/.test(granted)) found.checkout.push(at);
    if (body.includes("persist-credentials: false") && /\bgit (?:clone|fetch|pull|ls-remote|submodule)\b/.test(body)) found.git.push(at);
    if (/^    environment:/m.test(body)) found.environment.push(at);
    if (/github\/codeql-action|actions\/(?:deploy-pages|dependency-review-action|attest)|--provenance(?!=false)/.test(body)) found.feature.push(at);
    if (/^    runs-on: (?:ubuntu|windows|macos)-/m.test(body)) found.hosted.push(at);
  }
  const name = repo.replace(/[.]/g, "\\$&");
  const anonymous = new RegExp(`(?:raw\\.githubusercontent|codeload\\.github)\\.com/${name}/|github\\.com/${name}(?:\\.git\\b|/(?:archive|raw|tarball|zipball|releases/(?:download|latest))\\b)`, "g");
  for (const [path, text] of files) for (const link of text.matchAll(anonymous)) found.links.push(`${path}:${lineOf(text, link.index)}`);
  return { repo, ...found };
}

const rewrite = text => text.replaceAll(switchable, publicOnly).replaceAll(publicOnly, switchable);
export function privatePatch(files) {
  let patch = "";
  for (const [path, before] of files) {
    if (!isWorkflow(path) && path !== pinned) continue;
    const old = before.split("\n"), next = rewrite(before).split("\n");
    const changed = old.flatMap((line, i) => line === next[i] ? [] : [i]);
    if (!changed.length) continue;
    patch += `diff --git a/${path} b/${path}\n--- a/${path}\n+++ b/${path}\n`;
    while (changed.length) {
      const from = Math.max(0, changed[0] - 3);
      let last = changed.shift();
      while (changed.length && changed[0] - last <= 6) last = changed.shift();
      const to = Math.min(old.length - (old.at(-1) === "" ? 1 : 0), last + 4), size = to - from;
      patch += `@@ -${from + 1},${size} +${from + 1},${size} @@\n`;
      for (let i = from; i < to; i++) patch += old[i] === next[i] ? ` ${old[i]}\n` : `-${old[i]}\n+${next[i]}\n`;
    }
  }
  return patch;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const paths = execFileSync("git", ["ls-files", "-z"], { encoding: "utf8", maxBuffer: 1 << 24 }).split("\0").filter(Boolean);
  const files = new Map(paths.flatMap(path => {
    try { const data = readFileSync(path); return data.includes(0) ? [] : [[path, data.toString("utf8")]]; }
    catch { return []; } // deleted locally, or a submodule
  }));
  if (process.argv.includes("--patch")) process.stdout.write(privatePatch(files));
  else {
    const f = inspect(files);
    const print = (label, places, text) => console.log(`${label.padEnd(10)}${text}${places.map(place => `\n            ${place}`).join("")}`);
    const blocker = (places, bad, good) => places.length ? print("FIX FIRST", places, bad) : print("OK", [], good);
    const check = (places, bad, good) => places.length ? print("CHECK", places, bad) : print("OK", [], good);
    console.log(`Private repository readiness: ${f.repo}\n`);
    blocker(f.skipped, `${f.skipped.length} jobs run only while the repository is public. In a private one GitHub skips them and shows them as passed.`, "No job depends on the repository being public.");
    blocker(f.checkout, "These jobs check out code without contents: read.", "Every checkout has read access to the code.");
    blocker(f.git, "These jobs call git without credentials.", "No job fetches code without credentials.");
    blocker(f.links, "These files download from this repository without signing in.", "Nothing downloads from this repository without signing in.");
    check(f.environment, "Environment secrets need GitHub Pro in a private repository.", "No running job uses a GitHub environment.");
    check(f.feature, "These actions need a paid plan in a private repository.", "No running job uses a paid GitHub feature.");
    print("CHECK", [], `${f.hosted.length} jobs use GitHub-hosted runners. They are free now and use the monthly allowance in a private repository.`);
    console.log("\nPlan, Cloudflare, runner and rollback steps: docs/PRIVATE_REPOSITORY_CHECKLIST.md");
    process.exitCode = [f.skipped, f.checkout, f.git, f.links].some(places => places.length) ? 1 : 0;
  }
}
