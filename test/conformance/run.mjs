#!/usr/bin/env node
// Runs Vite's own playground e2e suite (the `serve` project) against blood-vite. It runs in a
// copy of the Vite checkout where packages/vite is replaced by the packed blood-vite, so every
// import of vite, its command line and the plugins get ours, and there is no other Vite to get.
//
//   node test/conformance/run.mjs                    compare blood-vite with baseline.json
//   node test/conformance/run.mjs --update           record newly passing tests
//   node test/conformance/run.mjs --vite             run real Vite instead: every counted test must pass
//   node test/conformance/run.mjs --control          rebuild the list of tests that count
//   node test/conformance/run.mjs --native           start every project with the command `vite`
//   node test/conformance/run.mjs --native --update  record who served which spec
//   node test/conformance/run.mjs --reduced          --native, without the plugins and functions of the configs
//   node test/conformance/run.mjs css hmr            only these playgrounds
//
// Without a flag it is the Node engine that is tested, by createServer() as the suite calls it. With
// --native the specs get what a user gets who types `vite`: the native program decides from the
// project who serves it (native-server.mjs). Every server is then asked who it was, in three ways:
// what the native program wrote down, which program the process is, and who has the port. The result
// is counted apart for the specs that the native program served to the end, for those that it gave to
// Node while they ran, and for those that Node had from the start. native.json says who has to serve
// which spec and why, and which tests are known to fail; any other outcome fails the run.
//
// Few playgrounds have a config that the native program takes, so --reduced also asks it for those
// that only have it without their plugins and functions. What real Vite passes that way is in
// native/fixtures/playgrounds.json. This says how much of a dev server the program is, not what a
// user gets, and its numbers are never added to the others. Every such test has to pass.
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
const nativeFile = path.join(here, "native.json");
const args = process.argv.slice(2);
const flags = new Set(args.filter((a) => a.startsWith("--")));
const filters = args.filter((a) => !a.startsWith("--"));
const unknown = [...flags].filter((f) => !["--update", "--vite", "--control", "--native", "--reduced"].includes(f));
if (unknown.length || flags.size > (flags.has("--native") && flags.has("--update") ? 2 : 1)) stop(`unknown or conflicting flags: ${[...flags].join(" ")}\nflags: --update --vite --control --native --reduced (one at a time, or --native --update)`);
const checkout = setup();
checkFilters(checkout, filters);

const TARGETS = {
  vite: { checkout: () => checkout, package: "vite" },
  null: { checkout: () => checkout, package: "vite", server: path.join(here, "null-server.mjs"), bin: path.join(here, "null-bin.mjs"), timeout: 2500, workers: 28 },
  blood: { checkout: () => checkoutWithOurs(checkout), package: PACKAGE },
  native: { checkout: () => checkoutWithOurs(checkout, true), package: PACKAGE, server: path.join(here, "native-server.mjs"), bin: path.join(here, "native-bin.mjs") },
};

// What fails because the suite tests a config that the project does not have. The suite sets fs.strict
// to "extended"; with the project's own config `vite` of Vite 8.4.5 answers `//.env` with 200 as well.
const OF_THE_SUITE = new Set(["assets-sanitize/__tests__/assets-sanitize.spec.ts > denied .env"]);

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
  if (target.package !== PACKAGE && usedBlood.size) stop(`Blood ran in ${usedBlood.size} processes of ${name}, which has none`);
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
  return { passed, failed, failures, starts, usedBlood, events };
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
if (flags.has("--native")) {
  process.exitCode = await native(await timed("native"));
  process.exit();
}
if (flags.has("--reduced")) {
  process.env.CONFORMANCE_REDUCED = "1";
  process.exitCode = reduced(await timed("native"));
  process.exit();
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

/** The specs that the native program served without the code in their config. Answers the exit status. */
function reduced({ passed, failures, events }) {
  const plain = JSON.parse(fs.readFileSync(path.join(here, "../../native/fixtures/playgrounds.json"), "utf8"));
  const sides = {};
  const wrong = [];
  for (const e of events.filter((e) => e.event === "side")) {
    (sides[e.spec] ??= new Set()).add(e.side === "native" && e.events.some((l) => l.event === "fallback") ? "mixed" : e.side);
    if (e.differences?.length) wrong.push(`${e.spec}: ${e.differences.join("; ")}`);
    if (e.wrong) stop(`This run proves nothing: ${e.spec}: ${e.wrong}`);
  }
  let good = 0;
  let all = 0;
  const lost = [];
  for (const [spec, row] of Object.entries(plain).filter(([spec]) => sides[spec]?.size === 1 && sides[spec].has("native"))) {
    if (row.reads || row.tools || row.ssr || row.middlewareMode || !row.passed) continue;
    const asked = counted.filter((id) => id.startsWith(`${spec} > `) && !OF_THE_SUITE.has(id) && !(row.failed ?? []).some((f) => id.startsWith(`${spec} > ${f}`)));
    const bad = asked.filter((id) => !passed.has(id));
    all += asked.length;
    good += asked.length - bad.length;
    lost.push(...bad);
    console.log(`  ${`${asked.length - bad.length}/${asked.length}`.padEnd(7)} ${spec}${bad.map((id) => `\n            fails: ${id.slice(spec.length + 3)}`).join("")}${bad.length ? `\n            ${failures[spec]?.slice(0, 200) ?? ""}` : ""}`);
  }
  console.log(`\nWithout the code in their configs the native program served ${all} tests that pass with Vite that way, and ${good} pass.`);
  const others = Object.entries(plain).filter(([spec, row]) => sides[spec] && !sides[spec].has("native") && !row.reads && !row.tools && !row.ssr && !row.middlewareMode && row.passed);
  if (others.length) console.log(`Node still had these, where Vite passes more tests:\n${others.map(([spec, row]) => `  ${String(row.passed).padEnd(4)} ${spec}   ${events.find((e) => e.event === "side" && e.spec === spec && e.reason)?.reason ?? "a Node program"}`).join("\n")}`);
  if (wrong.length) console.log(`\nTHE CONFIG WAS READ OTHER THAN BY VITE:\n  ${wrong.join("\n  ")}`);
  if (!all) stop("no spec was served by the native program");
  return lost.length || wrong.length ? 1 : 0;
}

/** Who served each spec, and what came of it. Answers the exit status. */
async function native({ passed, failures, starts, usedBlood, events }) {
  const served = {}; // spec: { side, reason }
  const wrong = [];
  const suspect = [];
  const RANK = ["native", "mixed", "fallback", "program"];
  const add = (spec, side, reason) => {
    const row = (served[spec] ??= { side });
    if (RANK.indexOf(side) > RANK.indexOf(row.side)) row.side = side;
    if (reason) row.reason ??= reason;
  };
  const judge = (spec, log) => {
    const given = log.find((e) => e.event === "fallback");
    const listened = log.some((e) => e.event === "listen" && e.engine === "native");
    if (listened || given) add(spec, !given ? "native" : listened ? "mixed" : "fallback", given?.reason);
  };
  for (const e of events) {
    if (e.event === "side" && e.side === "native") {
      judge(e.spec, e.events);
      if (e.differences.length) wrong.push(`${e.spec}: ${e.differences.join("; ")}`);
      if (e.wrong) suspect.push(`${e.spec}: ${e.wrong}`);
    } else if (e.event === "side") add(e.spec, e.side, e.reason);
    else if (e.event === "cli" && e.log) {
      const spec = counted.find((id) => id.startsWith(`${path.basename(e.cwd)}/`))?.split(" > ")[0];
      if (spec) judge(spec, e.log);
      if (e.log.some((l) => l.pid !== e.pid)) suspect.push(`${spec}: the command was not the program that wrote ${JSON.stringify(e.log)}`);
    }
  }
  for (const pid of new Set(starts.filter((e) => served[e.spec]?.side === "fallback").map((e) => e.pid))) {
    const specs = starts.filter((e) => e.pid === pid && served[e.spec]?.side === "fallback").map((e) => e.spec);
    if (!usedBlood.get(pid)?.includes("scan") && !specs.every((s) => NO_BLOOD.test(s))) suspect.push(`served by Node without Blood: ${specs.join(" ")}`);
  }
  const known = fs.existsSync(nativeFile) ? JSON.parse(fs.readFileSync(nativeFile, "utf8")) : {};
  const nodePasses = new Set(JSON.parse(fs.readFileSync(baselineFile, "utf8")));
  const now = {};
  for (const id of counted) {
    const spec = id.split(" > ")[0];
    const row = (now[spec] ??= { ...(served[spec] ?? { side: "nobody" }), counted: 0, failed: [] });
    row.counted++;
    if (!passed.has(id)) row.failed.push(id.slice(spec.length + 3));
  }
  const changes = [];
  const sum = (rows, key) => rows.reduce((n, r) => n + (key === "failed" ? r.failed.length : r.counted), 0);
  const line = (title, side) => {
    const rows = Object.entries(now).filter(([, r]) => r.side === side);
    const all = rows.map(([, r]) => r);
    if (!rows.length) return;
    console.log(`\n${title}: ${sum(all, "counted") - sum(all, "failed")} of ${sum(all, "counted")} counted tests pass, in ${rows.length} specs`);
    for (const [spec, r] of rows) if (side !== "fallback" || r.failed.length) console.log(`  ${`${r.counted - r.failed.length}/${r.counted}`.padEnd(7)} ${spec}${r.reason ? `   ${r.reason}` : ""}${r.failed.map((f) => `\n            fails${OF_THE_SUITE.has(`${spec} > ${f}`) ? ", as with the command of Vite: the suite sets fs.strict" : nodePasses.has(`${spec} > ${f}`) ? ", and passes on the Node engine" : ""}: ${f}`).join("")}`);
    if (side === "fallback") {
      const reasons = {};
      for (const r of all) reasons[(r.reason ?? "").replace(/ in \S+$/, "")] = (reasons[(r.reason ?? "").replace(/ in \S+$/, "")] || 0) + 1;
      console.log(`  because of ${Object.entries(reasons).sort(([, a], [, b]) => b - a).map(([r, n]) => `${r} (${n})`).join(", ")}`);
    }
  };
  line("The native program served", "native");
  line("The native program gave to Node while it ran", "mixed");
  line("Node served from the start", "fallback");
  line("Specs that are Node programs with a server inside", "program");
  line("No server was seen", "nobody");
  const all = Object.values(now);
  console.log(`\n${sum(all, "counted") - sum(all, "failed")} of ${sum(all, "counted")} counted tests pass when \`vite\` is the command.`);
  if (wrong.length) console.log(`\nTHE CONFIG WAS READ OTHER THAN BY VITE:\n  ${wrong.join("\n  ")}`);
  if (suspect.length) stop(`\nThis run proves nothing:\n  ${suspect.join("\n  ")}`);
  if (flags.has("--update")) {
    for (const r of all) if (!r.failed.length) delete r.failed;
    fs.writeFileSync(nativeFile, JSON.stringify(Object.fromEntries(Object.entries({ ...(filters.length && known), ...now }).sort(([a], [b]) => (a < b ? -1 : 1))), null, 1) + "\n");
    console.log("native.json updated");
    return wrong.length ? 1 : 0;
  }
  for (const [spec, r] of Object.entries(now)) {
    const k = known[spec];
    if (!k) changes.push(`${spec} is not in native.json`);
    else {
      if (k.side !== r.side || k.reason !== r.reason) changes.push(`${spec}: ${r.side} ${r.reason ?? ""}, in native.json ${k.side} ${k.reason ?? ""}`);
      for (const f of r.failed) if (!k.failed?.includes(f)) changes.push(`${spec} fails: ${f} (${failures[spec]?.slice(0, 160) ?? ""})`);
    }
  }
  if (changes.length) console.log(`\n${changes.length} OTHER THAN RECORDED:\n  ${changes.join("\n  ")}`);
  return wrong.length || changes.length ? 1 : 0;
}
