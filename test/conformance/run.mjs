#!/usr/bin/env node
// Runs Vite's own playground e2e suite (the `serve` project) against blood-vite.
//
//   node test/conformance/run.mjs                    compare blood-vite with baseline.json
//   node test/conformance/run.mjs --update           record newly passing tests
//   node test/conformance/run.mjs --vite             run real Vite instead: every counted test must pass
//   node test/conformance/run.mjs --control          rebuild the list of tests that count
//   node test/conformance/run.mjs css hmr            only these playgrounds
//
// A test counts only when real Vite passes it, the target really started a dev server in
// that spec file, and a server that answers nothing fails it (see null-server.mjs).
// Exits 1 on a regression and 2 when the run itself proves nothing.
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { setup, VITE_TAG } from "./setup.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "../..");
const countedFile = path.join(here, "counted.json");
const baselineFile = path.join(here, "baseline.json");
const args = process.argv.slice(2);
const flags = new Set(args.filter((a) => a.startsWith("--")));
const filters = args.filter((a) => !a.startsWith("--"));
const stop = (message) => {
  console.error(message);
  process.exit(2);
};
const unknown = [...flags].filter((f) => !["--update", "--vite", "--control"].includes(f));
if (unknown.length || flags.size > 1) stop(`unknown or conflicting flags: ${[...flags].join(" ")}\nflags: --update --vite --control (one at a time)`);
const checkout = setup();
const missing = filters.filter((f) => !fs.existsSync(path.join(checkout, "playground", f, "package.json")));
if (missing.length) stop(`no such playground: ${missing.join(" ")}`);
const viteEntry = path.join(checkout, "packages/vite/dist/node/index.js");

const TARGETS = {
  vite: { entry: viteEntry, bin: path.join(checkout, "packages/vite/bin/vite.js") },
  null: { entry: path.join(here, "null-server.mjs"), bin: path.join(here, "null-bin.mjs"), exports: ["createServer"], timeout: 2500, workers: 28 },
  blood: { entry: path.join(repoRoot, "packages/blood-vite/src/index.mjs"), bin: path.join(repoRoot, "packages/blood-vite/bin/blood-vite.mjs") },
};

// The package the target belongs to, or its folder when it is not in one.
function packageDir(file) {
  for (let dir = path.dirname(file); dir !== path.dirname(dir); dir = path.dirname(dir)) {
    if (fs.existsSync(path.join(dir, "package.json"))) return dir;
  }
  return path.dirname(file);
}

// The modules hooks.mjs serves as `vite`: to the specs, and to the target itself.
function writeShims(dir, target, names) {
  const [vite, own] = [viteEntry, target.entry].map((f) => JSON.stringify(pathToFileURL(f).href));
  const rest = names.filter((n) => n !== "default" && n !== "createServer");
  fs.writeFileSync(path.join(dir, "vite.mjs"), `export * from ${vite};
import { createServer as targetCreateServer } from ${own};
${rest.length ? `export { ${rest.join(", ")} } from ${own};` : ""}
export async function createServer(...args) {
  const server = await targetCreateServer(...args);
  globalThis.__conformanceEvidence("createServer");
  return server;
}
`);
  fs.writeFileSync(path.join(dir, "for-target.mjs"), `export * from ${vite};
export async function createServer() {
  throw new Error("the target asked real Vite for a dev server");
}
`);
}

const LIMIT = 20 * 60_000; // a target stuck in a loop would keep its worker busy for ever
const cleanUps = new Set();

async function runTarget(name) {
  const target = TARGETS[name];
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "bv-conformance-"));
  const removeTmp = () => fs.rmSync(tmp, { recursive: true, force: true });
  cleanUps.add(removeTmp);
  const evidence = path.join(tmp, "evidence.jsonl");
  const report = path.join(tmp, "report.json");
  fs.writeFileSync(evidence, "");
  const viteNames = new Set(Object.keys(await import(pathToFileURL(viteEntry).href)));
  const names = target.exports || Object.keys(await import(pathToFileURL(target.entry).href)).filter((n) => viteNames.has(n));
  writeShims(tmp, target, names);
  const log = fs.openSync(path.join(tmp, "vitest.log"), "w");
  const child = spawn(
    process.execPath,
    [path.join(checkout, "node_modules/vitest/vitest.mjs"), "run", "-c", path.join(here, "vitest.config.mjs"), "--project", "serve",
      "--reporter=json", `--outputFile=${report}`, ...(target.workers ? [`--maxWorkers=${target.workers}`] : []), ...filters.map((f) => `playground/${f}/`)],
    {
      cwd: checkout,
      detached: true, // its own process group, so that everything it started can be killed
      stdio: ["pipe", log, log],
      env: {
        ...process.env,
        CONFORMANCE_CHECKOUT: checkout,
        CONFORMANCE_VITE_ENTRY: viteEntry,
        CONFORMANCE_TARGET_DIR: packageDir(target.entry),
        CONFORMANCE_SHIM_DIR: tmp,
        CONFORMANCE_TARGET_BIN: target.bin,
        CONFORMANCE_EVIDENCE: evidence,
        CONFORMANCE_TIMEOUT: String(process.env.CONFORMANCE_TIMEOUT || target.timeout || 5000),
      },
    },
  );
  const kill = () => {
    try { process.kill(-child.pid, "SIGKILL"); } catch {}
  };
  cleanUps.add(kill);
  let timer;
  const inTime = await Promise.race([
    new Promise((ok) => child.once("exit", () => ok(true))),
    new Promise((ok) => { timer = setTimeout(ok, LIMIT, false); }),
  ]);
  clearTimeout(timer);
  kill();
  cleanUps.delete(kill);
  if (!inTime) stop(`${name} was still running after ${LIMIT / 60_000} minutes`);
  if (!fs.existsSync(report)) stop(`no report from ${name}:\n${fs.readFileSync(path.join(tmp, "vitest.log"), "utf8").slice(-4000)}`);
  const served = new Set(fs.readFileSync(evidence, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l).spec));
  const passed = new Set();
  const failed = [];
  const failures = {};
  for (const file of JSON.parse(fs.readFileSync(report, "utf8")).testResults) {
    const spec = path.relative(path.join(checkout, "playground"), file.name);
    const started = served.has(file.name) || /^cli(-module)?\//.test(spec);
    const reason = (file.message || file.assertionResults.find((a) => a.failureMessages?.length)?.failureMessages[0] || "").split("\n")[0];
    if (reason) failures[spec] = reason;
    const seen = {};
    for (const a of file.assertionResults) {
      let id = `${spec} > ${a.fullName}`;
      seen[id] = (seen[id] || 0) + 1;
      if (seen[id] > 1) id += ` #${seen[id]}`;
      if (a.status === "passed" && started) passed.add(id);
      if (a.status === "failed") failed.push(id);
    }
  }
  fs.closeSync(log);
  removeTmp();
  cleanUps.delete(removeTmp);
  return { passed, failed, failures };
}

// Playgrounds use fixed ports and one shared temp folder, so only one run at a time.
const lock = path.join(os.tmpdir(), "blood-vite-conformance.lock");
for (let waited = false; ; waited = true) {
  try {
    fs.writeFileSync(lock, String(process.pid), { flag: "wx" });
    // Another run may have been about to remove a dead run's lock and removed this one.
    await new Promise((ok) => setTimeout(ok, 100));
    if (fs.readFileSync(lock, "utf8") === String(process.pid)) break;
  } catch {
    let pid = 0;
    try { pid = Number(fs.readFileSync(lock, "utf8")); } catch {}
    let alive = true;
    try { if (pid) process.kill(pid, 0); } catch { alive = false; }
    if (!alive) fs.rmSync(lock, { force: true });
    else {
      if (!waited) console.log(`waiting for another conformance run (pid ${pid})`);
      await new Promise((ok) => setTimeout(ok, 500));
    }
  }
}
process.on("exit", () => {
  for (const cleanUp of cleanUps) cleanUp();
  fs.rmSync(lock, { force: true });
});
for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(sig, () => process.exit(130));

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
const { passed, failures } = await runTarget("blood");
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
console.log(`\n${now.length} of ${counted.length} counted tests pass (${((100 * now.length) / counted.length).toFixed(1)}%).`);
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
