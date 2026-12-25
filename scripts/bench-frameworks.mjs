#!/usr/bin/env node
// Benchmarks all 7 official create-vite TypeScript templates on blood-vite (native) vs Vite 8.4.5,
// measuring both cold (dep + framework caches cleared) and warm (disk caches populated) startups:
//
//   node scripts/bench-frameworks.mjs
//   node scripts/bench-frameworks.mjs --rounds 5
//   node scripts/bench-frameworks.mjs --templates react-ts,vue-ts
//   node scripts/bench-frameworks.mjs --json /tmp/bench-frameworks.json
//
// Metrics (median across rounds, alternating server order each round):
//   first 200   process spawn -> end of first HTTP 200 for GET /
//   full page   process spawn -> Chromium load event + counter UI rendered (empty HTTP cache)
//   RSS         post-load resident set size of the server process tree (MB)
//   Node procs  count of Node processes observed in the server process tree
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import { descendants } from "../native/fixtures/harness.mjs";
import { dependencies, hasNative, VERSION } from "../test/package.mjs";
import { cacheDir, launchBrowser, prepare, VITE_VERSION } from "../test/templates/projects.mjs";

const ALL_TEMPLATES = [
  { name: "vanilla-ts", mode: "pure 0-Node" },
  { name: "react-ts", mode: "pure 0-Node" },
  { name: "lit-ts", mode: "pure 0-Node" },
  { name: "preact-ts", mode: "pure 0-Node" },
  { name: "solid-ts", mode: "lazy worker (0-Node warm)" },
  { name: "vue-ts", mode: "lazy worker (0-Node warm)" },
  { name: "svelte-ts", mode: "lazy worker (0-Node warm)" },
];

const { values: options } = parseArgs({
  options: {
    rounds: { type: "string", default: "5" },
    templates: { type: "string", default: "" },
    json: { type: "string" },
  },
});

if (!hasNative) {
  console.error("No native binary available for this platform.");
  process.exit(1);
}

const ROUNDS = Number(options.rounds);
const PORT = 5490;
const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));

const selected = options.templates
  ? options.templates.split(",").map((s) => s.trim()).filter(Boolean).map((name) => {
      const found = ALL_TEMPLATES.find((t) => t.name === name);
      if (!found) throw new Error(`Unknown template: ${name}`);
      return found;
    })
  : ALL_TEMPLATES;

// Acquire the shared template cache lock so parallel template test runs cannot corrupt projects.
fs.mkdirSync(cacheDir, { recursive: true });
const lockFile = path.join(cacheDir, "lock");
for (let waited = false; ; waited = true) {
  try {
    fs.writeFileSync(lockFile, String(process.pid), { flag: "wx" });
    await sleep(100);
    if (fs.existsSync(lockFile) && fs.readFileSync(lockFile, "utf8") === String(process.pid)) break;
  } catch {
    try {
      const pid = Number(fs.readFileSync(lockFile, "utf8"));
      if (pid) process.kill(pid, 0);
    } catch (e) {
      if (e.code === "ESRCH" || e.code === "ENOENT") fs.rmSync(lockFile, { force: true });
    }
    if (!waited) console.error("waiting for template cache lock...");
    await sleep(500);
  }
}

const ours = dependencies();
const projects = {};
for (const t of selected) {
  projects[t.name] = await prepare(t.name, ours);
}

const env = { ...process.env, PATH: `${path.dirname(process.execPath)}${path.delimiter}${process.env.PATH}`, NO_COLOR: "1" };
for (const name of ["NODE_ENV", "NODE_OPTIONS", "FORCE_COLOR", "BLOOD_VITE_ENGINE", "BLOOD_VITE_PACKAGE"]) delete env[name];

const alive = new Set();
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "bv-bench-fw-")));
process.on("exit", () => {
  for (const child of alive) try { process.kill(-child.pid, "SIGKILL"); } catch {}
  try { if (fs.readFileSync(lockFile, "utf8") === String(process.pid)) fs.rmSync(lockFile, { force: true }); } catch {}
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 3 });
});
for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(sig, () => process.exit(130));

const get = (url) => new Promise((ok) => {
  const req = http.get(url, { agent: false, headers: { accept: "text/html" } }, (res) => {
    res.resume().on("end", () => ok(res.statusCode)).on("error", () => ok(0));
  });
  req.on("error", () => ok(0));
});

/** Inspect server process tree (descendants + same process group) for RSS (MB) and Node count. */
function inspectTree(pid) {
  const out = execFileSync("ps", ["-axo", "pid=,ppid=,pgid=,rss=,comm="], { encoding: "utf8", maxBuffer: 1 << 26 }).trim();
  const rows = [];
  for (const line of out.split("\n")) {
    const m = line.trim().match(/^(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s+(.*)$/);
    if (m) rows.push({ pid: Number(m[1]), ppid: Number(m[2]), pgid: Number(m[3]), rss: Number(m[4]), comm: m[5] });
  }
  const byPid = new Map(rows.map((r) => [r.pid, r]));
  const inTree = new Set();
  for (const d of descendants(pid)) inTree.add(d.pid);
  for (const r of rows) if (r.pgid === pid) inTree.add(r.pid);
  if (inTree.size === 0) throw new Error(`inspectTree: server process ${pid} not found in ps output`);
  let rssKb = 0;
  let nodeCount = 0;
  for (const p of inTree) {
    const r = byPid.get(p);
    if (!r) continue;
    rssKb += r.rss;
    if (path.basename(r.comm) === "node") nodeCount++;
  }
  if (rssKb === 0) throw new Error(`inspectTree: measured 0 KB RSS for server process ${pid}`);
  return { rssMb: rssKb / 1024, nodeCount };
}

const clearCaches = (dir) => {
  for (const rel of ["node_modules/.vite", "node_modules/.vite-temp", "node_modules/.blood-vite"]) {
    fs.rmSync(path.join(dir, rel), { recursive: true, force: true });
  }
};

const browser = await launchBrowser();

async function measure({ serverName, template, dir, isBlood }, cold) {
  if (cold) clearCaches(dir);
  const context = await browser.newContext();
  const page = await context.newPage();
  const problems = [];
  page.on("pageerror", (e) => problems.push(`pageerror: ${e.message}`));
  page.on("response", (r) => { if (r.status() >= 400) problems.push(`${r.status()} ${r.url()}`); });

  const url = `http://localhost:${PORT}/`;
  const bin = path.resolve(dir, "node_modules/.bin/vite");
  const engineLog = path.join(tmp, `${template}-${serverName}-${Date.now()}-${Math.random().toString(36).slice(2)}.jsonl`);
  let output = "";
  const started = performance.now();
  const child = spawn(bin, ["--port", `${PORT}`, "--strictPort"], {
    cwd: dir,
    env: { ...env, ...(isBlood ? { BLOOD_VITE_ENGINE_LOG: engineLog } : {}) },
    detached: true,
    stdio: ["ignore", "pipe", "pipe"],
  });
  alive.add(child);
  child.stdout.on("data", (d) => { output += d; });
  child.stderr.on("data", (d) => { output += d; });
  const ended = new Promise((ok) => child.on("exit", ok));

  let peakRss = 0;
  let maxNodeProcs = 0;
  const sample = () => {
    if (child.exitCode === null) {
      const { rssMb, nodeCount } = inspectTree(child.pid);
      if (rssMb > peakRss) peakRss = rssMb;
      if (nodeCount > maxNodeProcs) maxNodeProcs = nodeCount;
    }
  };

  try {
    while (await get(url) !== 200) {
      if (child.exitCode !== null || performance.now() - started > 30_000) {
        throw new Error(`server failed to start (${template} / ${serverName}):\n${output}`);
      }
      await sleep(1);
    }
    const first = performance.now() - started;

    await page.goto(url, { waitUntil: "load", timeout: 30_000 });
    await page.locator("button.counter").waitFor({ state: "visible", timeout: 15_000 });
    const fullPage = performance.now() - started;
    sample();
    await sleep(500);
    sample();
    const { rssMb: steadyRss, nodeCount: steadyNodeProcs } = inspectTree(child.pid);
    if (steadyRss > peakRss) peakRss = steadyRss;
    if (steadyNodeProcs > maxNodeProcs) maxNodeProcs = steadyNodeProcs;

    assert.equal(problems.length, 0, `${template} / ${serverName} (${cold ? "cold" : "warm"}) had page problems: ${problems.join("; ")}`);
    if (isBlood) {
      const events = fs.existsSync(engineLog)
        ? fs.readFileSync(engineLog, "utf8").trim().split("\n").filter(Boolean).map(JSON.parse)
        : [];
      assert.ok(events.length > 0 && events.every((e) => e.event === "listen" && e.engine === "native"),
        `${template} fell back from native: ${JSON.stringify(events)}`);
    }

    return { first, page: fullPage, peakRss, steadyRss, nodeProcs: maxNodeProcs };
  } finally {
    await context.close();
    fs.rmSync(engineLog, { force: true });
    try { process.kill(-child.pid, "SIGTERM"); } catch {}
    await Promise.race([ended, sleep(3000)]);
    try { process.kill(-child.pid, "SIGKILL"); } catch {}
    alive.delete(child);
    while (await get(url)) await sleep(10);
  }
}

const sorted = (arr) => [...arr].sort((a, b) => a - b);
const median = (arr) => {
  const s = sorted(arr);
  return (s[(s.length - 1) >> 1] + s[s.length >> 1]) / 2;
};

const load = [];
const allResults = {};

for (const { name: template, mode } of selected) {
  const pair = [
    { serverName: "blood-vite", template, dir: projects[template].blood, isBlood: true },
    { serverName: `Vite ${VITE_VERSION}`, template, dir: projects[template].vite, isBlood: false },
  ];
  const stats = {
    mode,
    "blood-vite": { cold: [], warm: [] },
    [`Vite ${VITE_VERSION}`]: { cold: [], warm: [] },
  };

  // Warmup (not counted)
  for (const s of pair) {
    await measure(s, true);
    await measure(s, false);
  }

  for (let r = 0; r < ROUNDS; r++) {
    load.push(os.loadavg()[0]);
    for (let i = 0; i < pair.length; i++) {
      const s = pair[(i + r) % pair.length];
      stats[s.serverName].cold.push(await measure(s, true));
      stats[s.serverName].warm.push(await measure(s, false));
    }
  }
  allResults[template] = stats;
  const bvWarmNodes = Math.max(...stats["blood-vite"].warm.map((x) => x.nodeProcs));
  assert.equal(bvWarmNodes, 0, `${template} warm boot spawned ${bvWarmNodes} Node process(es)`);
  console.error(`done ${template} (warm blood-vite first=${median(stats["blood-vite"].warm.map((x) => x.first)).toFixed(0)}ms page=${median(stats["blood-vite"].warm.map((x) => x.page)).toFixed(0)}ms rss=${median(stats["blood-vite"].warm.map((x) => x.peakRss)).toFixed(0)}MB warmNode=${bvWarmNodes})`);
}

await browser.close();

const fmt = (runs, key, digits = 0) => median(runs.map((r) => r[key])).toFixed(digits);
const fmtMin = (runs, key, digits = 0) => `${median(runs.map((r) => r[key])).toFixed(digits)} (${Math.min(...runs.map((r) => r[key])).toFixed(digits)})`;
const maxOf = (runs, key) => Math.max(...runs.map((r) => r[key]));

console.log(`${os.cpus()[0].model}, ${os.cpus().length} cores, ${os.type()} ${os.release()}, Node ${process.version}. ${ROUNDS} rounds per template, load average ${median(load).toFixed(1)}.\n`);

console.log("### Warm (disk caches populated)\n");
console.log(`| Template | Native architecture | blood-vite first 200 | Vite ${VITE_VERSION} first 200 | blood-vite full page | Vite ${VITE_VERSION} full page | blood-vite RSS (post-load) | Vite ${VITE_VERSION} RSS (post-load) | Warm Node procs |`);
console.log("|---|---|---:|---:|---:|---:|---:|---:|:---:|");
for (const { name: t, mode } of selected) {
  const b = allResults[t]["blood-vite"].warm;
  const v = allResults[t][`Vite ${VITE_VERSION}`].warm;
  console.log(`| \`${t}\` | ${mode} | **${fmtMin(b, "first")} ms** | ${fmtMin(v, "first")} ms | **${fmtMin(b, "page")} ms** | ${fmtMin(v, "page")} ms | **${fmt(b, "peakRss")} MB** | ${fmt(v, "peakRss")} MB | **${maxOf(b, "nodeProcs")}** |`);
}

console.log("\n### Cold (dep + framework caches cleared)\n");
console.log(`| Template | Native architecture | blood-vite first 200 | Vite ${VITE_VERSION} first 200 | blood-vite full page | Vite ${VITE_VERSION} full page | blood-vite RSS (post-load) | Vite ${VITE_VERSION} RSS (post-load) | Cold Node procs |`);
console.log("|---|---|---:|---:|---:|---:|---:|---:|:---:|");
for (const { name: t, mode } of selected) {
  const b = allResults[t]["blood-vite"].cold;
  const v = allResults[t][`Vite ${VITE_VERSION}`].cold;
  console.log(`| \`${t}\` | ${mode} | **${fmtMin(b, "first")} ms** | ${fmtMin(v, "first")} ms | **${fmtMin(b, "page")} ms** | ${fmtMin(v, "page")} ms | **${fmt(b, "peakRss")} MB** | ${fmt(v, "peakRss")} MB | ${maxOf(b, "nodeProcs")} |`);
}

if (options.json) {
  fs.writeFileSync(options.json, JSON.stringify({
    version: VERSION,
    viteVersion: VITE_VERSION,
    node: process.version,
    cpu: os.cpus()[0].model,
    cores: os.cpus().length,
    os: `${os.type()} ${os.release()}`,
    rounds: ROUNDS,
    loadMedian: median(load),
    results: allResults,
  }, null, 2) + "\n");
}
process.exit(0);
