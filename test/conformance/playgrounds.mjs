// Runs one project of Vite's playground suite, `serve` or `build`, on a checkout, and reports
// what passed and which package did the work. For run.mjs and build.mjs.
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { readLines } from "../native.mjs";
import { bloodEvidence } from "../package.mjs";

export const here = path.dirname(fileURLToPath(import.meta.url));
/** For when a run proves nothing. */
export const stop = (message) => {
  console.error(message);
  process.exit(2);
};
const LIMIT = 20 * 60_000; // a target stuck in a loop would keep its worker busy for ever

const cleanUps = new Set();
process.on("exit", () => { for (const cleanUp of cleanUps) cleanUp(); });
for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(sig, () => process.exit(130));

/** Playgrounds use fixed ports and one shared temp folder, so only one run at a time. */
export async function takeTurn() {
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
  cleanUps.add(() => fs.rmSync(lock, { force: true }));
}

/** The playgrounds named on the command line, which have to exist. */
export function checkFilters(checkout, filters) {
  const missing = filters.filter((f) => !fs.existsSync(path.join(checkout, "playground", f, "package.json")));
  if (missing.length) stop(`no such playground: ${missing.join(" ")}`);
}

// The module hooks.mjs serves as `vite`: it leaves a record of what a spec has done with it.
function writeShim(dir, entry, server = entry) {
  const [vite, own] = [entry, server].map((f) => JSON.stringify(pathToFileURL(f).href));
  fs.writeFileSync(path.join(dir, "vite.mjs"), `export * from ${vite};
import * as target from ${vite};
import { createServer as targetCreateServer } from ${own};
export async function createServer(...args) {
  const server = await targetCreateServer(...args);
  globalThis.__conformanceEvidence("createServer");
  return server;
}
// Recorded before: some specs are about a build that fails.
export function build(...args) {
  globalThis.__conformanceEvidence("build");
  return target.build(...args);
}
export function createBuilder(...args) {
  globalThis.__conformanceEvidence("build");
  return target.createBuilder(...args);
}
`);
}

/**
 * `target`: `package`, the name of the package that has to do the work, then optionally
 * `server`, `bin`, `timeout` and `workers`.
 */
export async function runPlaygrounds(project, checkout, target, filters) {
  checkout = fs.realpathSync(checkout);
  const viteDir = fs.realpathSync(path.join(checkout, "packages/vite"));
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "bv-conformance-"));
  const removeTmp = () => fs.rmSync(tmp, { recursive: true, force: true });
  cleanUps.add(removeTmp);
  const evidence = path.join(tmp, "evidence.jsonl");
  const report = path.join(tmp, "report.json");
  fs.writeFileSync(evidence, "");
  const blood = bloodEvidence(path.join(tmp, "blood.txt"));
  writeShim(tmp, path.join(viteDir, "dist/node/index.js"), target.server);
  const log = fs.openSync(path.join(tmp, "vitest.log"), "w");
  const child = spawn(
    process.execPath,
    [path.join(checkout, "node_modules/vitest/vitest.mjs"), "run", "-c", path.join(here, "vitest.config.mjs"), "--project", project,
      "--reporter=json", `--outputFile=${report}`, ...(target.workers ? [`--maxWorkers=${target.workers}`] : []), ...filters.map((f) => `playground/${f}/`)],
    {
      cwd: checkout,
      detached: true, // its own process group, so that everything it started can be killed
      stdio: ["pipe", log, log],
      env: {
        ...process.env,
        CONFORMANCE_PROJECT: project,
        CONFORMANCE_CHECKOUT: checkout,
        CONFORMANCE_VITE_DIR: viteDir,
        CONFORMANCE_SHIM_DIR: tmp,
        CONFORMANCE_TARGET_BIN: target.bin || "",
        BLOOD_EVIDENCE: blood.file,
        CONFORMANCE_EVIDENCE: evidence,
        CONFORMANCE_TIMEOUT: String(target.timeout || ""),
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
  if (!inTime) stop(`${target.package} was still running after ${LIMIT / 60_000} minutes`);
  if (!fs.existsSync(report)) stop(`no report from ${target.package}:\n${fs.readFileSync(path.join(tmp, "vitest.log"), "utf8").slice(-4000)}`);
  const events = readLines(evidence);
  const strangers = new Set(events.map((e) => e.package).filter((p) => p !== target.package));
  if (strangers.size) stop(`${[...strangers].join(", ")} did the work instead of ${target.package}`);
  const { testResults } = JSON.parse(fs.readFileSync(report, "utf8"));
  const result = {
    /** what ran, `file` relative to the playgrounds */
    specs: testResults.map(({ name, message, assertionResults }) => ({ file: path.relative(path.join(checkout, "playground"), name), message, tests: assertionResults })),
    /** `event` was "createServer", "build" or "cli", `spec` like `file` above or empty in a process that a spec has started */
    events: events.map((e) => ({ ...e, spec: e.spec && path.relative(path.join(checkout, "playground"), e.spec), ...(e.log && { log: readLines(e.log) }) })),
    usedBlood: blood.read(),
  };
  fs.closeSync(log);
  removeTmp();
  cleanUps.delete(removeTmp);
  return result;
}
