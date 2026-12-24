#!/usr/bin/env node
// Runs Vite's own playground e2e suite (the `serve` project) against blood-vite. It runs in a
// copy of the Vite checkout where packages/vite is replaced by the packed blood-vite, so every
// import of vite, its command line and the plugins get ours, and there is no other Vite to get.
//
//   node test/conformance/run.mjs                    compare blood-vite with baseline.json
//   node test/conformance/run.mjs --update           record newly passing tests
//   node test/conformance/run.mjs --vite             run real Vite instead: every counted test must pass
//   node test/conformance/run.mjs --control          rebuild the list of tests that count
//   node test/conformance/run.mjs css hmr            only these playgrounds
//
// A test counts only when real Vite passes it, the target really started a dev server in
// that spec file, and a server that answers nothing fails it (see null-server.mjs). A run
// counts only when the package under test did the serving and used Blood in every process
// that should have.
// Exits 1 on a regression and 2 when the run itself proves nothing.
import fs from "node:fs";
import path from "node:path";
import { checkoutWithOurs, PACKAGE } from "../package.mjs";
import { checkFilters, here, runPlaygrounds, stop, takeTurn } from "./playgrounds.mjs";
import { setup, VITE_TAG } from "./setup.mjs";

const countedFile = path.join(here, "counted.json");
const baselineFile = path.join(here, "baseline.json");
const args = process.argv.slice(2);
const flags = new Set(args.filter((a) => a.startsWith("--")));
const filters = args.filter((a) => !a.startsWith("--"));
const unknown = [...flags].filter((f) => !["--update", "--vite", "--control"].includes(f));
if (unknown.length || flags.size > 1) stop(`unknown or conflicting flags: ${[...flags].join(" ")}\nflags: --update --vite --control (one at a time)`);
const checkout = setup();
checkFilters(checkout, filters);

const TARGETS = {
  vite: { checkout: () => checkout, package: "vite" },
  null: { checkout: () => checkout, package: "vite", server: path.join(here, "null-server.mjs"), bin: path.join(here, "null-bin.mjs"), timeout: 2500, workers: 28 },
  blood: { checkout: () => checkoutWithOurs(checkout), package: PACKAGE },
};

// Rolldown does the bundling and the HMR of full-bundle mode, no module that is in Blood runs.
// The deny spec only asks for files that are refused: it uses Blood when other specs share its
// process, and none when it runs alone.
const NO_BLOOD = /^(hmr-full-bundle-mode|ssr-bundled-dev|fs-serve\/__tests__\/deny)\//;

async function runTarget(name) {
  const target = TARGETS[name];
  const { specs, events, usedBlood } = await runPlaygrounds("serve", target.checkout(), { ...target, timeout: process.env.CONFORMANCE_TIMEOUT || target.timeout || 5000 }, filters);
  const starts = events.filter((e) => e.event === "createServer" && e.spec);
  const served = new Set(starts.map((e) => e.spec));
  const commandRan = events.some((e) => e.event === "cli");
  if (name !== "blood" && usedBlood.size) stop(`Blood ran in ${usedBlood.size} processes of ${name}, which has none`);
  const passed = new Set();
  const failed = [];
  const failures = {};
  for (const { file, message, tests } of specs) {
    const started = served.has(file) || (commandRan && /^cli(-module)?\//.test(file));
    const reason = (message || tests.find((a) => a.failureMessages?.length)?.failureMessages[0] || "").split("\n")[0];
    if (reason) failures[file] = reason;
    const seen = {};
    for (const a of tests) {
      let id = `${file} > ${a.fullName}`;
      seen[id] = (seen[id] || 0) + 1;
      if (seen[id] > 1) id += ` #${seen[id]}`;
      if (a.status === "passed" && started) passed.add(id);
      if (a.status === "failed") failed.push(id);
    }
  }
  return { passed, failed, failures, starts, usedBlood };
}

await takeTurn();
const inScope = (id) => !filters.length || filters.some((f) => id.startsWith(`${f}/`));
const write = (file, ids) => fs.writeFileSync(file, JSON.stringify([...ids].sort(), null, 1) + "\n");

const timed = async (name) => {
  const t = Date.now();
  const r = await runTarget(name);
  console.log(`ran ${name} in ${((Date.now() - t) / 1000).toFixed(0)} s: ${r.passed.size} passed`);
  return r;
};

if (flags.has("--control")) {
  const vite = await timed("vite");
  if (vite.failed.length || Object.keys(vite.failures).length) {
    console.log(vite.failures, vite.failed);
    stop("real Vite must pass every test, so nothing was recorded");
  }
  const nul = await timed("null");
  const counted = [...vite.passed].filter((id) => !nul.passed.has(id));
  console.log(`Vite ${VITE_TAG}: ${vite.passed.size - counted.length} of those also pass with no server; ${counted.length} count.`);
  if (!filters.length) write(countedFile, counted);
  process.exit(0);
}

const counted = JSON.parse(fs.readFileSync(countedFile, "utf8")).filter(inScope);
const baseline = fs.existsSync(baselineFile) ? JSON.parse(fs.readFileSync(baselineFile, "utf8")) : [];
if (!counted.length) stop(`no counted tests in ${filters.join(" ")}`);
if (flags.has("--vite")) {
  const { passed, failures } = await timed("vite");
  const lost = counted.filter((id) => !passed.has(id));
  console.log(`${counted.length - lost.length} of ${counted.length} counted tests pass.`);
  if (lost.length) stop(`real Vite fails counted tests, so results on this machine prove nothing:\n  ${lost.slice(0, 40).join("\n  ")}\n${JSON.stringify(failures, null, 1)}`);
  process.exit(0);
}
const { passed, failures, starts, usedBlood } = await timed("blood");
const now = counted.filter((id) => passed.has(id));
const nowSet = new Set(now);
const lost = baseline.filter((id) => inScope(id) && !nowSet.has(id));
const gained = now.filter((id) => !baseline.includes(id));

const byPlayground = {};
for (const id of counted) {
  const row = (byPlayground[id.split("/")[0]] ??= { passed: 0, total: 0 });
  row.total++;
  if (nowSet.has(id)) row.passed++;
}
for (const [name, r] of Object.entries(byPlayground).sort()) {
  const why = r.passed < r.total ? Object.entries(failures).find(([s]) => s.startsWith(`${name}/`))?.[1].slice(0, 110) || "" : "";
  console.log(`${String(r.passed).padStart(4)}/${String(r.total).padEnd(4)} ${name.padEnd(28)} ${why}`);
}
const servers = new Map(); // pid: the specs it served
for (const { pid, spec } of starts) servers.set(pid, (servers.get(pid) || new Set()).add(spec));
const withoutBlood = [...servers].filter(([pid, specs]) => !usedBlood.get(pid)?.includes("scan") && ![...specs].every((s) => NO_BLOOD.test(s)));
console.log(`\nBlood ran in ${[...servers.keys()].filter((pid) => usedBlood.has(pid)).length} of the ${servers.size} processes that served specs, ${usedBlood.size} processes in all.`);
if (now.length && (withoutBlood.length || !usedBlood.size)) stop(`served without Blood:\n  ${withoutBlood.map(([, specs]) => [...specs].join(" ")).join("\n  ")}`);
console.log(`${now.length} of ${counted.length} counted tests pass (${((100 * now.length) / counted.length).toFixed(1)}%).`);
if (flags.has("--update")) {
  write(baselineFile, [...baseline.filter((id) => !inScope(id)), ...now]);
  console.log(`baseline.json updated: +${gained.length} -${lost.length}`);
} else {
  if (gained.length) console.log(`${gained.length} newly passing, run with --update to record them.`);
  if (lost.length) {
    console.log(`\n${lost.length} REGRESSED:\n  ${lost.slice(0, 40).join("\n  ")}`);
    process.exit(1);
  }
}
