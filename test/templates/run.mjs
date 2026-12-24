#!/usr/bin/env node
// Does a normal new project work? Scaffolds the create-vite TypeScript templates, installs
// the packed blood-vite as `vite`, and uses each project in headless Chromium.
//
//   node test/templates/run.mjs                  compare blood-vite with baseline.json
//   node test/templates/run.mjs --update         record newly passing checks
//   node test/templates/run.mjs --control        only run real Vite, to test this harness
//   node test/templates/run.mjs react-ts lit-ts  only these templates
//
// For every template checks.mjs says whether the native program or Node has to serve it, and why
// Node. Three things have to agree on who did: what the program wrote down, which programs the
// process group of the server was made of, and whether the Node engine used its Blood.
//
// Every check runs against real Vite first and counts only when Vite passes it. Vite is
// expected to pass all of them, so a control failure is a harness fault and exits 2, and so
// does a blood-vite project that has another Vite in it or was served by the wrong side.
// Set BLOOD_VITE_TEMPLATES_DIR to share one cache of projects between checkouts.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { checkNames, killAll, runChecks, TEMPLATES } from "./checks.mjs";
import { readLines } from "../native.mjs";
import { bloodEvidence, dependencies, hasNative } from "../package.mjs";
import { cacheDir, launchBrowser, prepare, VITE_VERSION } from "./projects.mjs";

const baselineFile = path.join(path.dirname(fileURLToPath(import.meta.url)), "baseline.json");
const args = process.argv.slice(2);
const flags = new Set(args.filter((a) => a.startsWith("--")));
const names = args.filter((a) => !a.startsWith("--"));
const unknown = [...[...flags].filter((f) => !["--update", "--control"].includes(f)), ...names.filter((n) => !TEMPLATES[n])];
if (unknown.length) {
  console.error(`unknown: ${unknown.join(" ")}\ntemplates: ${Object.keys(TEMPLATES).join(" ")}\nflags: --update --control`);
  process.exit(2);
}
const templates = names.length ? names : Object.keys(TEMPLATES);
const controlOnly = flags.has("--control");

// The cached projects are edited while the suite runs, so only one run per cache at a time.
fs.mkdirSync(cacheDir, { recursive: true });
const lock = path.join(cacheDir, "lock");
for (let waited = false; ; waited = true) {
  try {
    fs.writeFileSync(lock, String(process.pid), { flag: "wx" });
    // Another run may have been about to remove a dead run's lock and removed this one.
    await new Promise((ok) => setTimeout(ok, 100));
    if (fs.readFileSync(lock, "utf8") === String(process.pid)) break;
  } catch (error) {
    if (error.code !== "EEXIST" && error.code !== "ENOENT") throw error;
    let pid = 0;
    try { pid = Number(fs.readFileSync(lock, "utf8")); } catch {}
    let alive = true;
    try { if (pid) process.kill(pid, 0); } catch { alive = false; }
    if (!alive) fs.rmSync(lock, { force: true });
    else {
      if (!waited) console.log(`waiting for another templates run (pid ${pid})`);
      await new Promise((ok) => setTimeout(ok, 500));
    }
  }
}
process.on("exit", () => {
  killAll();
  fs.rmSync(lock, { force: true });
});
for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(sig, () => process.exit(130));

const seconds = (since) => `${((Date.now() - since) / 1000).toFixed(0)} s`;
let started = Date.now();
const ours = controlOnly ? null : dependencies();
const browser = await launchBrowser();
const projects = Object.fromEntries(await Promise.all(templates.map(async (t) => [t, await prepare(t, ours)])));
console.log(`projects ready in ${seconds(started)}`);

const logs = path.join(cacheDir, "logs");
fs.mkdirSync(logs, { recursive: true });
const suspect = [];
const served = {}; // template: who did, and why it was Node
const run = async (template, target) => {
  const evidence = bloodEvidence(path.join(logs, `${template}-${target}.blood`));
  const engineLog = path.join(logs, `${template}-${target}.engine`);
  fs.writeFileSync(engineLog, "");
  const processes = new Set();
  const results = await runChecks({ template, target, project: projects[template][target], evidence: evidence.file, engineLog, processes, browser, logFile: path.join(logs, `${template}-${target}.log`) });
  if (results["server starts"] !== null) return results;
  const usedBlood = [...evidence.read().values()].flat().includes("scan");
  const events = readLines(engineLog);
  const programs = [...processes].map((file) => path.basename(file) === "node" ? "node" : path.relative(projects[template][target], file));
  const wrong = (what) => suspect.push(`${template} on ${target}: ${what}`);
  if (target === "vite") {
    if (usedBlood || events.length || !programs.includes("node")) wrong(`this was not Vite: ${programs}, ${JSON.stringify(events)}`);
    return results;
  }
  const { engine } = TEMPLATES[template];
  if (engine === "native" && hasNative) {
    served[template] = "native";
    if (!events.length || events.some((e) => e.event !== "listen" || e.engine !== "native")) wrong(`the native program says ${JSON.stringify(events)}`);
    if (programs.length !== 1 || programs[0] !== "node_modules/vite/bin/blood-vite") wrong(`the server consisted of ${programs.join(", ") || "nothing"}`);
    if (usedBlood) wrong("the Node engine did some of the work");
  } else if (engine === "native-worker" && hasNative) {
    served[template] = "native (lazy compiler worker)";
    if (!events.length || events.some((e) => e.event !== "listen" || e.engine !== "native")) wrong(`the native program says ${JSON.stringify(events)}`);
    const unexpected = programs.filter((p) => p !== "node_modules/vite/bin/blood-vite" && p !== "node");
    if (!programs.includes("node_modules/vite/bin/blood-vite") || unexpected.length) wrong(`the server consisted of ${programs.join(", ") || "nothing"}`);
    if (usedBlood) wrong("the Node engine did some of the work");
  } else {
    const reasons = [...new Set(events.map((e) => e.reason))];
    served[template] = `Node, ${hasNative ? `because of ${reasons.join(", ")}` : "there is no native program for this system"}`;
    if (hasNative && (events.some((e) => e.event !== "fallback") || reasons.length !== 1 || !engine.test(reasons[0]))) wrong(`expected Node because of ${engine}, the native program says ${JSON.stringify(events)}`);
    if (!programs.includes("node")) wrong(`Node was not running, only ${programs}`);
    if (!usedBlood) wrong("was served without Blood");
  }
  return results;
};
started = Date.now();
const results = Object.fromEntries(
  await Promise.all(
    templates.map(async (t) => {
      const vite = await run(t, "vite");
      return [t, { vite, blood: controlOnly ? vite : await run(t, "blood") }];
    }),
  ),
);
await browser.close();

const passed = new Set();
const broken = [];
let total = 0;
for (const [template, { vite, blood }] of Object.entries(results)) {
  const why = {}; // reason: the checks it failed
  let ok = 0;
  for (const name of checkNames(template)) {
    total++;
    if (vite[name] !== null) broken.push(`${template} > ${name}: ${vite[name]}`);
    else if (blood[name] === null) {
      ok++;
      passed.add(`${template} > ${name}`);
    } else (why[blood[name]] ??= []).push(name);
  }
  console.log(`${String(ok).padStart(3)}/${String(checkNames(template).length).padEnd(4)} ${template.padEnd(11)}${served[template] ? ` served by ${served[template]}` : ""}`);
  for (const [reason, failed] of Object.entries(why)) console.log(`         ${failed.join(", ")}:\n           ${reason.slice(0, 240)}`);
}
console.log(`\n${passed.size} of ${total} checks pass on ${controlOnly ? `Vite ${VITE_VERSION}` : "blood-vite"} (ran in ${seconds(started)}). Server logs: ${logs}`);

if (broken.length) {
  console.log(`\nReal Vite failed ${broken.length} checks, so this run proves nothing about them:\n  ${broken.join("\n  ")}`);
  process.exit(2);
}
if (suspect.length) {
  console.log(`\nThis run proves nothing:\n  ${suspect.join("\n  ")}`);
  process.exit(2);
}
if (controlOnly) process.exit(0);

const baseline = fs.existsSync(baselineFile) ? JSON.parse(fs.readFileSync(baselineFile, "utf8")) : [];
const inScope = (id) => templates.includes(id.split(" > ")[0]);
const lost = baseline.filter((id) => inScope(id) && !passed.has(id));
const gained = [...passed].filter((id) => !baseline.includes(id));
if (flags.has("--update")) {
  fs.writeFileSync(baselineFile, JSON.stringify([...baseline.filter((id) => !inScope(id)), ...passed].sort(), null, 1) + "\n");
  console.log(`baseline.json updated: +${gained.length} -${lost.length}`);
} else {
  if (gained.length) console.log(`${gained.length} newly passing, run with --update to record them.`);
  if (lost.length) {
    console.log(`\n${lost.length} REGRESSED:\n  ${lost.join("\n  ")}`);
    process.exit(1);
  }
}
