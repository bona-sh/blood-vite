#!/usr/bin/env node
// Production build benchmark: `blood-vite build` (native) vs `vite build` (Vite 8.4.5)
// across 5, 250, and 1,000-module React+TS apps (wall time & peak RSS), plus headless Chromium
// verification via native `blood-vite preview`.
//
//   node scripts/bench-build.mjs
//   node scripts/bench-build.mjs --rounds 5 --sizes 5,250,1000
//   node scripts/bench-build.mjs --json build-bench.json
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseArgs, stripVTControlCharacters } from "node:util";
import { cloneDir } from "./engine.mjs";
import { dependencies, hasNative, VERSION } from "../test/package.mjs";
import { launchBrowser, prepare, VITE_VERSION } from "../test/templates/projects.mjs";

const { values: options } = parseArgs({
  options: {
    rounds: { type: "string", default: "5" },
    sizes: { type: "string", default: "5,250,1000" },
    json: { type: "string" },
  },
});

const ROUNDS = Number(options.rounds);
const SIZES = options.sizes.split(",").map((s) => Number(s.trim())).filter((n) => Number.isFinite(n) && n >= 5);
if (!hasNative) {
  console.error("No native binary available for this platform.");
  process.exit(1);
}

const ours = dependencies();
const baseProjects = await prepare("react-ts", ours);
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "bv-bench-build-")));
const children = new Set();

process.on("exit", () => {
  for (const c of children) { try { process.kill(-c.pid, "SIGKILL"); } catch {} }
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 3 });
});
for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(sig, () => process.exit(130));

/** Generates an N-module React+TS application inside `dir/src`. */
function generateApp(dir, size) {
  const srcDir = path.join(dir, "src");
  const modDir = path.join(srcDir, "m");
  fs.rmSync(modDir, { recursive: true, force: true });
  fs.mkdirSync(modDir, { recursive: true });

  const rem = size - 2; // main.tsx, App.tsx
  const imports = [];
  const countExprs = ["2"];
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
export function groupChecksum_${gid}(): number { return ${gScores.length ? gScores.join(" + ") : "0"} }
export function Group_${gid}() {
  return <div data-group="${gid}">${firstId ? `<Leaf_${firstId} seed={${g + 1}} />` : ""}<em>{groupChecksum_${gid}()}</em></div>
}
`,
      );
      imports.push(`import { Group_${gid}, GROUP_COUNT_${gid}, groupChecksum_${gid} } from './m/group_${gid}'`);
      countExprs.push(`GROUP_COUNT_${gid}`);
    }
    previewComponent = "<Group_000 />";
  }

  fs.writeFileSync(
    path.join(srcDir, "App.tsx"),
    `import { useState } from 'react'
import './App.css'
${imports.join("\n")}

const TOTAL_MODULES = ${countExprs.join(" + ")}

export default function App() {
  const [n, setN] = useState(0)
  return (
    <main>
      <h1>Build Bench (${size})</h1>
      <div id="mod-count">{TOTAL_MODULES}</div>
      <div id="preview">${previewComponent}</div>
      <button id="counter" type="button" onClick={() => setN((x) => x + 1)}>Count {n}</button>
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
import App from './App.tsx'
createRoot(document.getElementById('root')!).render(<StrictMode><App /></StrictMode>)
`,
  );
}

/** Runs `cmd args` under `/usr/bin/time` and returns wall time (ms) and peak RSS (MB). */
function measureBuild(cmd, args, cwd, env = {}) {
  const isMac = process.platform === "darwin";
  const timeArgs = isMac ? ["-l", cmd, ...args] : ["-v", cmd, ...args];
  return new Promise((ok, fail) => {
    const start = process.hrtime.bigint();
    const child = spawn("/usr/bin/time", timeArgs, {
      cwd,
      env: { ...process.env, NO_COLOR: "1", FORCE_COLOR: undefined, ...env },
      stdio: ["ignore", "pipe", "pipe"],
      detached: true,
    });
    children.add(child);
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => (stdout += d));
    child.stderr.on("data", (d) => (stderr += d));
    child.once("error", fail);
    child.once("close", (code) => {
      children.delete(child);
      const wallMs = Number(process.hrtime.bigint() - start) / 1e6;
      if (code !== 0) return fail(new Error(`build failed (code ${code}):\n${stdout}\n${stderr}`));
      let peakRssMb = 0;
      if (isMac) {
        const m = /(\d+)\s+maximum resident set size/.exec(stderr);
        if (m) peakRssMb = Number(m[1]) / (1024 * 1024);
      } else {
        const m = /Maximum resident set size \(kbytes\):\s*(\d+)/.exec(stderr);
        if (m) peakRssMb = Number(m[1]) / 1024;
      }
      ok({ wallMs, peakRssMb, output: stripVTControlCharacters(stdout) });
    });
  });
}

async function verifyPreviewInChromium(dir, expectedSize, browser) {
  const bin = path.join(dir, "node_modules/.bin/vite");
  const child = spawn(bin, ["preview", "--port", "0", "--strictPort"], {
    cwd: dir,
    env: { ...process.env, NO_COLOR: "1", FORCE_COLOR: undefined, BLOOD_VITE_ENGINE: "native" },
    stdio: ["ignore", "pipe", "pipe"],
    detached: true,
  });
  children.add(child);
  const stop = () => {
    try { process.kill(-child.pid, "SIGTERM"); } catch {}
    children.delete(child);
  };
  let output = "";
  const url = await new Promise((ok, fail) => {
    const timer = setTimeout(() => { stop(); fail(new Error(`preview timed out:\n${output}`)); }, 15_000);
    for (const s of [child.stdout, child.stderr]) {
      s.on("data", (d) => {
        output += stripVTControlCharacters(String(d));
        const m = /http:\/\/(?:localhost|127\.0\.0\.1):\d+\/\S*/.exec(output);
        if (m) { clearTimeout(timer); ok(m[0]); }
      });
    }
    child.once("error", fail);
    child.once("close", (code) => { clearTimeout(timer); fail(new Error(`preview exited ${code}:\n${output}`)); });
  });
  try {
    const page = await browser.newPage();
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("response", (r) => r.status() >= 400 && errors.push(`${r.status()} ${r.url()}`));
    await page.goto(url, { waitUntil: "networkidle" });
    const count = Number((await page.locator("#mod-count").textContent()).trim());
    assert.equal(count, expectedSize, `expected #mod-count=${expectedSize}, got ${count}`);
    await page.locator("#counter").click();
    assert.equal((await page.locator("#counter").textContent()).trim(), "Count 1");
    assert.deepEqual(errors, []);
    await page.close();
  } finally {
    stop();
  }
}

const median = (arr) => {
  const s = [...arr].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
};
const min = (arr) => Math.min(...arr);
const fmtMs = (n) => `${n.toFixed(1)} ms`;
const fmtMb = (n) => `${n.toFixed(1)} MB`;

const results = [];
const browser = await launchBrowser();

for (const size of SIZES) {
  const bloodDir = path.join(tmp, `blood-${size}`);
  const viteDir = path.join(tmp, `vite-${size}`);
  cloneDir(baseProjects.blood, bloodDir);
  cloneDir(baseProjects.vite, viteDir);
  generateApp(bloodDir, size);
  generateApp(viteDir, size);

  const bloodBin = path.join(bloodDir, "node_modules/.bin/vite");
  const viteBin = path.join(viteDir, "node_modules/.bin/vite");

  // Warm up once per target
  await measureBuild(bloodBin, ["build"], bloodDir, { BLOOD_VITE_ENGINE: "native" });
  await measureBuild(viteBin, ["build"], viteDir);

  const bloodWall = [];
  const bloodRss = [];
  const viteWall = [];
  const viteRss = [];
  for (let r = 0; r < ROUNDS; r++) {
    const runBlood = async () => {
      fs.rmSync(path.join(bloodDir, "dist"), { recursive: true, force: true });
      const b = await measureBuild(bloodBin, ["build"], bloodDir, { BLOOD_VITE_ENGINE: "native" });
      bloodWall.push(b.wallMs);
      bloodRss.push(b.peakRssMb);
    };
    const runVite = async () => {
      fs.rmSync(path.join(viteDir, "dist"), { recursive: true, force: true });
      const v = await measureBuild(viteBin, ["build"], viteDir);
      viteWall.push(v.wallMs);
      viteRss.push(v.peakRssMb);
    };
    // Alternate order each round to avoid order bias.
    if (r % 2 === 0) {
      await runBlood();
      await runVite();
    } else {
      await runVite();
      await runBlood();
    }
  }

  // Verify the built output renders cleanly in headless Chromium via native `blood-vite preview`!
  await verifyPreviewInChromium(bloodDir, size, browser);

  const bloodDistBytes = fs.readdirSync(path.join(bloodDir, "dist/assets")).reduce((sum, f) => sum + fs.statSync(path.join(bloodDir, "dist/assets", f)).size, 0);
  const viteDistBytes = fs.readdirSync(path.join(viteDir, "dist/assets")).reduce((sum, f) => sum + fs.statSync(path.join(viteDir, "dist/assets", f)).size, 0);

  results.push({
    size,
    blood: { wallMedian: median(bloodWall), wallMin: min(bloodWall), rssMedian: median(bloodRss), assetsBytes: bloodDistBytes },
    vite: { wallMedian: median(viteWall), wallMin: min(viteWall), rssMedian: median(viteRss), assetsBytes: viteDistBytes },
    speedup: median(viteWall) / median(bloodWall),
    rssRatio: median(viteRss) / median(bloodRss),
  });
}

await browser.close();

console.log(`\nProduction build benchmark (${ROUNDS} rounds, React+TS, blood-vite v${VERSION} native vs Vite ${VITE_VERSION}):\n`);
console.log("| Modules | `blood-vite build` (med / min) | `vite build` (med / min) | Speedup | Peak RSS (`blood-vite` vs `vite`) | Preview E2E |");
console.log("|---:|---:|---:|---:|---:|:---:|");
for (const r of results) {
  console.log(
    `| ${r.size} | ${fmtMs(r.blood.wallMedian)} / ${fmtMs(r.blood.wallMin)} | ${fmtMs(r.vite.wallMedian)} / ${fmtMs(r.vite.wallMin)} | **${r.speedup.toFixed(2)}x** | ${fmtMb(r.blood.rssMedian)} vs ${fmtMb(r.vite.rssMedian)} (${r.rssRatio.toFixed(2)}x less) | ✓ Chromium |`,
  );
}
console.log("");

if (options.json) {
  fs.writeFileSync(options.json, JSON.stringify({ rounds: ROUNDS, version: VERSION, viteVersion: VITE_VERSION, results }, null, 2) + "\n");
}
