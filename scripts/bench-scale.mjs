#!/usr/bin/env node
// Multi-size dev server benchmark: 5, 250, and 1,000-module React+TS apps.
// Compares blood-vite native vs Vite 8.4.5 (and OJ if OJ_BIN is set).
//
//   node scripts/bench-scale.mjs                       5 rounds, sizes 5,250,1000
//   node scripts/bench-scale.mjs --rounds 5 --sizes 5,250,1000
//   node scripts/bench-scale.mjs --only blood-vite
//   node scripts/bench-scale.mjs --json scale.json
//   OJ_BIN=<path of oj> node scripts/bench-scale.mjs
//
// Metrics (median [min] across rounds):
//   first 200 (cold/warm)  process start -> end of first HTTP 200 for GET /
//   page (cold/warm)       process start -> Chromium executes all N modules & renders #mod-count == N
//   HMR (warm)             fs.writeFileSync(src/hmrLeaf.tsx) -> DOM #hmr-token updates (React Fast Refresh)
//   peak RSS (warm)        max resident set size of server process tree (after page, HMR edits, settle)
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import { descendants } from "../native/fixtures/harness.mjs";
import { cloneDir } from "./engine.mjs";
import { dependencies, hasNative } from "../test/package.mjs";
import { cacheDir, launchBrowser, prepare, VITE_VERSION } from "../test/templates/projects.mjs";

const { values: options } = parseArgs({
  options: {
    rounds: { type: "string", default: "5" },
    sizes: { type: "string", default: "5,250,1000" },
    json: { type: "string" },
    only: { type: "string", default: "" },
    edits: { type: "string", default: "3" },
  },
});

const ROUNDS = Number(options.rounds);
const SIZES = options.sizes.split(",").map((s) => Number(s.trim())).filter((n) => Number.isFinite(n) && n >= 5);
const HMR_EDITS = Number(options.edits);
const PORT = 5485;
const GENERATOR_VERSION = "v1";
const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));

const oj = process.env.OJ_BIN && path.resolve(process.env.OJ_BIN);
const ours = dependencies();
const baseProjects = await prepare("react-ts", ours);

const hmrLeafSource = (token, pad = "") => `import { useState } from 'react'
// edit ${token}${pad}
export function HmrLeaf() {
  const [clicks, setClicks] = useState(0)
  return (
    <button type="button" id="hmr-btn" onClick={() => setClicks((c) => c + 1)}>
      <span id="hmr-token">${token}</span> ({clicks})
    </button>
  )
}
`;

/** Generates an exact N-module React+TS graph inside `dir/src`. */
function generateApp(dir, size) {
  const srcDir = path.join(dir, "src");
  const modDir = path.join(srcDir, "m");
  fs.rmSync(modDir, { recursive: true, force: true });
  fs.mkdirSync(modDir, { recursive: true });

  fs.writeFileSync(path.join(srcDir, "hmrLeaf.tsx"), hmrLeafSource("v0"));

  const rem = size - 3; // main.tsx, App.tsx, hmrLeaf.tsx
  const imports = [];
  const countExprs = ["3"]; // main + App + hmrLeaf
  let previewComponent = "";

  if (rem <= 20) {
    for (let i = 0; i < rem; i++) {
      const id = String(i).padStart(4, "0");
      fs.writeFileSync(
        path.join(modDir, `mod_${id}.tsx`),
        `export interface LeafData_${id} { id: number; label: string; score: number }

export const MOD_COUNT_${id} = 1

export function compute_${id}(seed: number): LeafData_${id} {
  const score = ((seed * 31 + ${i + 7}) % 997) + 1
  return { id: ${i}, label: 'leaf-${id}', score }
}

export function Leaf_${id}({ seed = ${i} }: { seed?: number }) {
  const data = compute_${id}(seed)
  return <span data-leaf="${id}">{data.label}:{data.score}</span>
}
`,
      );
      imports.push(`import { Leaf_${id}, MOD_COUNT_${id} } from './m/mod_${id}'`);
      countExprs.push(`MOD_COUNT_${id}`);
    }
    previewComponent = "<Leaf_0000 seed={1} />";
  } else {
    const groupCount = Math.ceil(Math.sqrt(rem));
    const leafCount = rem - groupCount;

    for (let i = 0; i < leafCount; i++) {
      const id = String(i).padStart(4, "0");
      const cross = i > 0 ? `import { compute_0000 } from './mod_0000'\n` : "";
      const extra = i > 0 ? ` + (compute_0000(seed).score & 1)` : "";
      fs.writeFileSync(
        path.join(modDir, `mod_${id}.tsx`),
        `${cross}export interface LeafData_${id} { id: number; label: string; score: number }

export const MOD_COUNT_${id} = 1

export function compute_${id}(seed: number): LeafData_${id} {
  const score = ((seed * 31 + ${i + 7}) % 997) + 1${extra}
  return { id: ${i}, label: 'leaf-${id}', score }
}

export function Leaf_${id}({ seed = ${i} }: { seed?: number }) {
  const data = compute_${id}(seed)
  return <span data-leaf="${id}">{data.label}:{data.score}</span>
}
`,
      );
    }

    const perGroup = Math.ceil(leafCount / groupCount);
    for (let g = 0; g < groupCount; g++) {
      const gid = String(g).padStart(3, "0");
      const start = g * perGroup;
      const end = Math.min(leafCount, start + perGroup);
      const gImports = [];
      const gCounts = ["1"];
      const gScores = [];
      for (let i = start; i < end; i++) {
        const id = String(i).padStart(4, "0");
        gImports.push(`import { compute_${id}, MOD_COUNT_${id}${i === start ? `, Leaf_${id}` : ""} } from './mod_${id}'`);
        gCounts.push(`MOD_COUNT_${id}`);
        gScores.push(`compute_${id}(${g + 1}).score`);
      }
      const firstId = start < end ? String(start).padStart(4, "0") : null;
      fs.writeFileSync(
        path.join(modDir, `group_${gid}.tsx`),
        `${gImports.join("\n")}

export const GROUP_COUNT_${gid} = ${gCounts.join(" + ")}

export function groupChecksum_${gid}(): number {
  return ${gScores.length ? gScores.join(" + ") : "0"}
}

export function Group_${gid}() {
  return (
    <div data-group="${gid}">
      ${firstId ? `<Leaf_${firstId} seed={${g + 1}} />` : ""}
      <span>{groupChecksum_${gid}()}</span>
    </div>
  )
}
`,
      );
      imports.push(`import { Group_${gid}, GROUP_COUNT_${gid}, groupChecksum_${gid} } from './m/group_${gid}'`);
      countExprs.push(`GROUP_COUNT_${gid}`);
    }
    previewComponent = `<Group_000 />`;
  }

  const checksumExpr = rem > 20
    ? Array.from({ length: Math.ceil(Math.sqrt(rem)) }, (_, g) => `groupChecksum_${String(g).padStart(3, "0")}()`).join(" + ")
    : "0";

  fs.writeFileSync(
    path.join(srcDir, "App.tsx"),
    `import './App.css'
import { HmrLeaf } from './hmrLeaf'
${imports.join("\n")}

const TOTAL_MODULES = ${countExprs.join(" + ")}

export default function App() {
  const checksum = ${checksumExpr}
  return (
    <main>
      <h1>Scale Bench (${size} modules)</h1>
      <div id="mod-count">{TOTAL_MODULES}</div>
      <div id="checksum">{checksum}</div>
      <HmrLeaf />
      ${previewComponent}
    </main>
  )
}
`,
  );

  fs.writeFileSync(
    path.join(srcDir, "main.tsx"),
    `import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App'

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
`,
  );
}

const scaleRoot = path.join(fs.realpathSync(cacheDir), "bench-scale");
const stampValue = createHash("sha256")
  .update(GENERATOR_VERSION)
  .update(Object.values(ours).map((f) => path.basename(f)).join(","))
  .digest("hex")
  .slice(0, 12);

function prepareScale(size) {
  const dir = path.join(scaleRoot, `react-ts-${size}`);
  const stamp = path.join(dir, "ready");
  const viteDir = path.join(dir, "vite");
  const bloodDir = path.join(dir, "blood");
  if (!fs.existsSync(stamp) || fs.readFileSync(stamp, "utf8") !== stampValue) {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.mkdirSync(dir, { recursive: true });
    cloneDir(baseProjects.vite, viteDir);
    generateApp(viteDir, size);
    cloneDir(baseProjects.blood, bloodDir);
    generateApp(bloodDir, size);
    fs.writeFileSync(stamp, stampValue);
  }
  return { vite: viteDir, blood: bloodDir };
}

const env = { ...process.env, PATH: `${path.dirname(process.execPath)}${path.delimiter}${process.env.PATH}`, NO_COLOR: "1" };
for (const name of ["NODE_ENV", "NODE_OPTIONS", "FORCE_COLOR", "BLOOD_VITE_ENGINE", "BLOOD_VITE_PACKAGE"]) delete env[name];

const alive = new Set();
process.on("exit", () => { for (const child of alive) try { process.kill(-child.pid, "SIGKILL"); } catch {} });
for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, () => process.exit(130));

const get = (url) => new Promise((ok) => {
  const request = http.get(url, { agent: false, headers: { accept: "text/html" } }, (r) => r.resume().on("end", () => ok(r.statusCode)).on("error", () => ok(0)));
  request.on("error", () => ok(0));
});

const memoryMB = (pid) => {
  try {
    const out = execFileSync("ps", ["-axo", "pid=,rss="], { encoding: "utf8" }).trim();
    const rss = new Map(out.split("\n").map((l) => l.trim().split(/\s+/).map(Number)));
    return descendants(pid).reduce((n, { pid: p }) => n + (rss.get(p) ?? 0), 0) / 1024;
  } catch {
    return 0;
  }
};

const caches = (dir) => ["node_modules/.vite", ".oj-cache"].map((c) => path.join(dir, c));

const sorted = (list) => [...list].sort((a, b) => a - b);
const median = (list) => {
  if (!list.length) return 0;
  const s = sorted(list);
  return (s[(s.length - 1) >> 1] + s[s.length >> 1]) / 2;
};

const browser = await launchBrowser();

async function measure({ name, dir, command, env: more }, size, cold, doHmr) {
  if (cold) for (const c of caches(dir)) fs.rmSync(c, { recursive: true, force: true });
  const leafPath = path.join(dir, "src/hmrLeaf.tsx");
  fs.writeFileSync(leafPath, hmrLeafSource("v0"));

  const context = await browser.newContext();
  const page = await context.newPage();
  let wsReady;
  const wsConnected = new Promise((ok) => { wsReady = ok; });
  page.on("console", (msg) => {
    if (msg.text().includes("[vite] connected")) wsReady();
  });
  const url = `http://localhost:${PORT}/`;
  const file = command[0].includes("/") ? path.resolve(dir, command[0]) : command[0];
  let output = "";
  let peakRss = 0;

  const started = performance.now();
  const child = spawn(file, [...command.slice(1), "--port", `${PORT}`], {
    cwd: dir,
    env: { ...env, ...more },
    detached: true,
    stdio: ["ignore", "pipe", "pipe"],
  });
  alive.add(child);
  child.stdout.on("data", (d) => { output += d; });
  child.stderr.on("data", (d) => { output += d; });
  const ended = new Promise((ok) => child.on("exit", ok));

  const sample = () => {
    if (child.exitCode === null) {
      const m = memoryMB(child.pid);
      if (m > peakRss) peakRss = m;
    }
  };

  try {
    while (await get(url) !== 200) {
      if (child.exitCode !== null || performance.now() - started > 60_000) throw new Error(`no server (${name}, ${size}):\n${output}`);
      await sleep(1);
    }
    const first = performance.now() - started;

    await page.addInitScript((expectedCount) => {
      window.__rendered = new Promise((ok) => {
        const look = () => {
          const count = document.querySelector("#mod-count")?.textContent;
          const token = document.querySelector("#hmr-token")?.textContent;
          if (count === String(expectedCount) && token === "v0") ok();
        };
        new MutationObserver(look).observe(document, { childList: true, subtree: true, characterData: true });
        document.addEventListener("DOMContentLoaded", look);
      });
    }, size);

    await page.goto(url, { waitUntil: "commit" });
    await page.evaluate(() => window.__rendered);
    const rendered = performance.now() - started;
    sample();

    const hmrTimes = [];
    let fullReloads = 0;
    if (doHmr) {
      // Wait for Vite HMR WebSocket connection and initial watcher scan to settle.
      await Promise.race([wsConnected, sleep(3000)]);
      await sleep(1000 + Math.round(size * 0.5));
      await page.evaluate(() => { window.__hmrAlive = "yes"; });
      for (let e = 1; e <= HMR_EDITS; e++) {
        const nextToken = `v${e}`;
        // Register the observer before writing the file so we never miss a fast update.
        await page.evaluate((expected) => {
          window.__hmrNext = new Promise((ok, fail) => {
            const timer = setTimeout(() => fail(new Error(`HMR timeout waiting for ${expected}`)), 15_000);
            const check = () => {
              if (document.querySelector("#hmr-token")?.textContent === expected) {
                clearTimeout(timer);
                ok(window.__hmrAlive === "yes");
              }
            };
            new MutationObserver(check).observe(document, { childList: true, subtree: true, characterData: true });
            check();
          });
        }, nextToken);

        const t0 = performance.now();
        fs.writeFileSync(leafPath, hmrLeafSource(nextToken, ".".repeat(e)));
        let keptState;
        try {
          keptState = await page.evaluate(() => window.__hmrNext);
        } catch (err) {
          throw new Error(`${err.message} [${name}, ${size} modules]\n${output.slice(-1000)}`);
        }
        hmrTimes.push(performance.now() - t0);
        if (!keptState) {
          fullReloads++;
          await Promise.race([wsConnected, sleep(1000)]);
          await page.evaluate(() => { window.__hmrAlive = "yes"; });
        }
        sample();
        await sleep(300);
      }
      fs.writeFileSync(leafPath, hmrLeafSource("v0"));
    }

    await sleep(300);
    sample();
    const rss = memoryMB(child.pid);
    if (rss > peakRss) peakRss = rss;

    return {
      first,
      page: rendered,
      hmr: hmrTimes.length ? median(hmrTimes) : null,
      hmrAll: hmrTimes,
      fullReloads,
      peakRss,
      rss,
    };
  } finally {
    fs.writeFileSync(leafPath, hmrLeafSource("v0"));
    await context.close();
    try { process.kill(-child.pid, "SIGTERM"); } catch {}
    await Promise.race([ended, sleep(3000)]);
    try { process.kill(-child.pid, "SIGKILL"); } catch {}
    alive.delete(child);
    while (await get(url)) await sleep(10);
  }
}

const bin = "node_modules/.bin/vite";
const allResults = {};
const load = [];

for (const size of SIZES) {
  const dirs = prepareScale(size);
  if (hasNative) {
    // Assert blood-vite serves this scale project natively, not via Node fallback.
    const check = JSON.parse(
      execFileSync(path.join(dirs.blood, bin), [], {
        cwd: dirs.blood,
        env: { ...env, BLOOD_VITE_ENGINE: "print" },
        encoding: "utf8",
      }),
    );
    if (check.engine !== "native") {
      throw new Error(`blood-vite fell back to Node on ${size}-module app: ${check.reason}`);
    }
  }

  const servers = [
    ...(hasNative ? [{ name: "blood-vite", dir: dirs.blood, command: [bin] }] : []),
    { name: `Vite ${VITE_VERSION}`, dir: dirs.vite, command: [bin] },
    ...(oj ? [{ name: `OJ on Vite ${VITE_VERSION}`, dir: dirs.vite, command: [oj, "dev"] }] : []),
  ].filter((s) => s.name.includes(options.only));

  const results = Object.fromEntries(servers.map((s) => [s.name, { cold: [], warm: [] }]));

  // Warmup (not counted)
  for (const s of servers) {
    await measure(s, size, true, false);
    await measure(s, size, false, true);
  }

  for (let round = 0; round < ROUNDS; round++) {
    load.push(os.loadavg()[0]);
    for (let i = 0; i < servers.length; i++) {
      const s = servers[(i + round) % servers.length];
      results[s.name].cold.push(await measure(s, size, true, false));
      results[s.name].warm.push(await measure(s, size, false, true));
    }
  }
  allResults[size] = results;
}

await browser.close();

const cell = (runs, key, unit = "ms") => {
  const v = runs.map((r) => r[key]).filter((x) => x !== null && x !== undefined);
  return `${median(v).toFixed(0)} (${Math.min(...v).toFixed(0)}) ${unit}`;
};

console.log(`${os.cpus()[0].model}, ${os.cpus().length} cores, ${os.type()} ${os.release()}, Node ${process.version}. ${ROUNDS} rounds (${HMR_EDITS} HMR edits/round), load average ${median(load).toFixed(1)}.\n`);
console.log("| Modules | Server | first 200, warm | first 200, cold | page, warm | page, cold | HMR edit, warm | peak RSS, warm |\n| --- | --- | --- | --- | --- | --- | --- | --- |");
for (const size of SIZES) {
  for (const [name, { warm, cold }] of Object.entries(allResults[size])) {
    const reloads = warm.reduce((n, r) => n + r.fullReloads, 0);
    const hmrSuffix = reloads ? ` (${reloads} reload)` : "";
    console.log(`| ${size} | ${name} | ${cell(warm, "first")} | ${cell(cold, "first")} | ${cell(warm, "page")} | ${cell(cold, "page")} | ${cell(warm, "hmr")}${hmrSuffix} | ${cell(warm, "peakRss", "MB")} |`);
  }
}

if (options.json) {
  fs.writeFileSync(options.json, JSON.stringify({ node: process.version, cpu: os.cpus()[0].model, rounds: ROUNDS, edits: HMR_EDITS, sizes: SIZES, load, results: allResults }, null, 1));
}
process.exit(0);
