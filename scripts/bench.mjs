#!/usr/bin/env node
// How long until the dev server of a new react-ts project is of use, and what does it weigh?
//
//   node scripts/bench.mjs                 21 rounds
//   node scripts/bench.mjs --rounds N
//   node scripts/bench.mjs --json <file>   also write every measurement
//   node scripts/bench.mjs --only TEXT     only the servers with TEXT in their name
//   OJ_BIN=<path of oj> ...                also OJ, on Vite 8.4.5 and on 8.3.8
//
// Every server is started as a user starts it, from node_modules/.bin, in its own copy of the same
// project. All take their turn in each round, in another order each time, so that whatever else the
// machine does meets all of them. "Cold" is without the cache of pre-bundled dependencies.
//
//   first 200    from the start of the process to the end of the first answer to GET / with status 200
//   page         from the start of the process until React has rendered the page in Chromium, which is
//                open already; one page at a time, with an empty HTTP cache
//   memory       the resident memory of the process and all it has started, 1 s after that
//
// The table has the median and, in brackets, the least. The load of the machine is printed with it.
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import { descendants } from "../native/fixtures/harness.mjs";
import { cloneDir } from "./engine.mjs";
import { dependencies, hasNative } from "../test/package.mjs";
import { cacheDir, launchBrowser, prepare, VITE_VERSION } from "../test/templates/projects.mjs";

const { values: options } = parseArgs({ options: { rounds: { type: "string", default: "21" }, json: { type: "string" }, only: { type: "string", default: "" } } });
const ROUNDS = Number(options.rounds);
const OLD_VITE = "8.3.8"; // the last one with which OJ 0.5.20 runs without Vite's engine
const PORT = 5480;
const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));

const projects = await prepare("react-ts", dependencies());
const oj = process.env.OJ_BIN && path.resolve(process.env.OJ_BIN);
/** The project with another version of Vite, installed once. */
function withVite(version) {
  const dir = path.join(cacheDir, `react-ts-vite-${version}`);
  if (!fs.existsSync(path.join(dir, "ready"))) {
    cloneDir(projects.vite, dir);
    if (version !== VITE_VERSION) execFileSync("npm", ["install", "-D", `vite@${version}`, "--no-audit", "--no-fund", "--loglevel=error"], { cwd: dir, stdio: ["ignore", "ignore", "inherit"] });
    fs.writeFileSync(path.join(dir, "ready"), "");
  }
  return dir;
}
const bin = "node_modules/.bin/vite";
const servers = [
  ...(hasNative ? [{ name: "blood-vite", dir: projects.blood, command: [bin], comes: /^BLOOD-VITE/m }] : []),
  { name: "blood-vite on Node", dir: projects.blood, command: [bin], env: { BLOOD_VITE_ENGINE: "node" } },
  { name: `Vite ${VITE_VERSION}`, dir: projects.vite, command: [bin] },
  ...(oj ? [
    { name: `OJ on Vite ${VITE_VERSION}`, dir: withVite(VITE_VERSION), command: [oj, "dev"] },
    { name: `OJ on Vite ${OLD_VITE}`, dir: withVite(OLD_VITE), command: [oj, "dev"] },
  ] : []),
].filter((s) => s.name.includes(options.only));

const env = { ...process.env, PATH: `${path.dirname(process.execPath)}${path.delimiter}${process.env.PATH}`, NO_COLOR: "1" };
for (const name of ["NODE_ENV", "NODE_OPTIONS", "FORCE_COLOR", "BLOOD_VITE_ENGINE", "BLOOD_VITE_PACKAGE"]) delete env[name];
const alive = new Set();
process.on("exit", () => { for (const child of alive) try { process.kill(-child.pid, "SIGKILL"); } catch {} });
for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, () => process.exit(130));

const get = (url) => new Promise((ok) => {
  const request = http.get(url, { agent: false, headers: { accept: "text/html" } }, (r) => r.resume().on("end", () => ok(r.statusCode)).on("error", () => ok(0)));
  request.on("error", () => ok(0));
});
// `descendants` begins with the process itself.
const memory = (pid) => {
  const rss = new Map(execFileSync("ps", ["-axo", "pid=,rss="], { encoding: "utf8" }).trim().split("\n").map((l) => l.trim().split(/\s+/).map(Number)));
  return descendants(pid).reduce((n, { pid }) => n + (rss.get(pid) ?? 0), 0) / 1024;
};
const caches = (dir) => ["node_modules/.vite", ".oj-cache"].map((c) => path.join(dir, c));

const browser = await launchBrowser();
async function measure({ dir, command, env: more }, cold) {
  if (cold) for (const c of caches(dir)) fs.rmSync(c, { recursive: true, force: true });
  const context = await browser.newContext();
  const page = await context.newPage();
  const url = `http://localhost:${PORT}/`;
  const file = command[0].includes("/") ? path.resolve(dir, command[0]) : command[0];
  let output = "";
  const started = performance.now();
  const child = spawn(file, [...command.slice(1), "--port", `${PORT}`], { cwd: dir, env: { ...env, ...more }, detached: true, stdio: ["ignore", "pipe", "pipe"] });
  alive.add(child);
  child.stdout.on("data", (d) => { output += d; });
  child.stderr.on("data", (d) => { output += d; });
  const ended = new Promise((ok) => child.on("exit", ok));
  try {
    while (await get(url) !== 200) {
      if (child.exitCode !== null || performance.now() - started > 30_000) throw new Error(`no server:\n${output}`);
      await sleep(1);
    }
    const first = performance.now() - started;
    // In the page: no polling from here
    await page.addInitScript(() => {
      window.rendered = new Promise((ok) => {
        const look = () => document.querySelector("#root")?.childElementCount && document.querySelector("h1") && ok();
        new MutationObserver(look).observe(document, { childList: true, subtree: true });
      });
    });
    await page.goto(url, { waitUntil: "commit" });
    await page.evaluate(() => window.rendered);
    const rendered = performance.now() - started;
    await sleep(1000);
    return { first, page: rendered, memory: memory(child.pid) };
  } finally {
    await context.close();
    try { process.kill(-child.pid, "SIGTERM"); } catch {}
    await Promise.race([ended, sleep(3000)]);
    try { process.kill(-child.pid, "SIGKILL"); } catch {}
    alive.delete(child);
    while (await get(url)) await sleep(10);
  }
}

const results = Object.fromEntries(servers.map((s) => [s.name, { cold: [], warm: [] }]));
const load = [];
for (const s of servers) { await measure(s, true); await measure(s, false); } // not counted
for (let round = 0; round < ROUNDS; round++) {
  load.push(os.loadavg()[0]);
  for (let i = 0; i < servers.length; i++) {
    const s = servers[(i + round) % servers.length];
    results[s.name].cold.push(await measure(s, true));
    results[s.name].warm.push(await measure(s, false));
  }
}
await browser.close();

const sorted = (list) => [...list].sort((a, b) => a - b);
const median = (list) => { const s = sorted(list); return (s[(s.length - 1) >> 1] + s[s.length >> 1]) / 2; };
const cell = (runs, key) => { const v = runs.map((r) => r[key]); return `${median(v).toFixed(0)} (${Math.min(...v).toFixed(0)})`; };
console.log(`${os.cpus()[0].model}, ${os.cpus().length} cores, ${os.type()} ${os.release()}, Node ${process.version}. ${ROUNDS} rounds, load average ${median(load).toFixed(1)}.\n`);
console.log("| | first 200, warm | first 200, cold | page, warm | page, cold | memory, warm |\n| --- | --- | --- | --- | --- | --- |");
for (const [name, { warm, cold }] of Object.entries(results)) console.log(`| ${name} | ${cell(warm, "first")} ms | ${cell(cold, "first")} ms | ${cell(warm, "page")} ms | ${cell(cold, "page")} ms | ${cell(warm, "memory")} MB |`);
if (options.json) fs.writeFileSync(options.json, JSON.stringify({ node: process.version, cpu: os.cpus()[0].model, load, results }, null, 1));
process.exit(0);
