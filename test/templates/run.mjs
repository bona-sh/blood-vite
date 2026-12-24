#!/usr/bin/env node
// Does a normal new project work? Scaffolds the create-vite TypeScript templates, installs
// the packed blood-vite beside Vite, and uses each project in headless Chromium.
//
//   node test/templates/run.mjs                  compare blood-vite with baseline.json
//   node test/templates/run.mjs --update         record newly passing checks
//   node test/templates/run.mjs --control        only run real Vite, to test this harness
//   node test/templates/run.mjs react-ts lit-ts  only these templates
//
// Every check runs against real Vite first and counts only when Vite passes it. Vite is
// expected to pass all of them, so a control failure is a harness fault and exits 2. The
// `vite build` check is compared with the baseline too but reported apart from the count.
// Set BLOOD_VITE_TEMPLATES_DIR to share one cache of projects between checkouts.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { BUILD, checkNames, killAll, runChecks, TEMPLATES } from "./checks.mjs";
import { cacheDir, launchBrowser, packBloodVite, prepare, VITE_VERSION } from "./projects.mjs";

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
const [browser, tarballs] = await Promise.all([launchBrowser(), controlOnly ? null : packBloodVite()]);
const projects = Object.fromEntries(await Promise.all(templates.map(async (t) => [t, await prepare(t, tarballs)])));
console.log(`projects ready in ${seconds(started)}`);

const logs = path.join(cacheDir, "logs");
fs.mkdirSync(logs, { recursive: true });
const run = (template, target, bin) =>
  runChecks({ template, project: projects[template][target], bin, browser, logFile: path.join(logs, `${template}-${target}.log`) });
started = Date.now();
const results = Object.fromEntries(
  await Promise.all(
    templates.map(async (t) => {
      const vite = await run(t, "vite", "vite");
      return [t, { vite, blood: controlOnly ? vite : await run(t, "blood", "blood-vite") }];
    }),
  ),
);
await browser.close();

const passed = new Set();
const broken = [];
let total = 0;
let builds = 0;
for (const [template, { vite, blood }] of Object.entries(results)) {
  const why = {}; // reason: the checks it failed
  let ok = 0;
  for (const name of checkNames(template)) {
    if (name !== BUILD) total++;
    if (vite[name] !== null) broken.push(`${template} > ${name}: ${vite[name]}`);
    else if (blood[name] === null) {
      if (name === BUILD) builds++;
      else ok++;
      passed.add(`${template} > ${name}`);
    } else (why[blood[name]] ??= []).push(name);
  }
  console.log(`${String(ok).padStart(3)}/${String(checkNames(template).length - 1).padEnd(4)} ${template}`);
  for (const [reason, failed] of Object.entries(why)) console.log(`         ${failed.join(", ")}:\n           ${reason.slice(0, 240)}`);
}
console.log(`\n${passed.size - builds} of ${total} checks pass on ${controlOnly ? `Vite ${VITE_VERSION}` : "blood-vite"} (ran in ${seconds(started)}). Server logs: ${logs}`);
console.log(`vite build ${controlOnly ? "works" : "still works with blood-vite installed"} in ${builds} of ${templates.length} projects.`);

if (broken.length) {
  console.log(`\nReal Vite failed ${broken.length} checks, so this run proves nothing about them:\n  ${broken.join("\n  ")}`);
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
