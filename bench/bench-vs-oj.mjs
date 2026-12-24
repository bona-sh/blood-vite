#!/usr/bin/env node
// Head-to-head benchmark:
//   Vite 8.x (Node.js) vs Lovable OJ 0.5.20 (Rust) vs Blood-Vite Native (Blood) vs Blood-Vite WASM (Blood)
// Tested on:
//   1. bench/app (25-mod & 205-mod pure TS/CSS/JSON/npm app — apples-to-apples dev server core)
//   2. Optional external app via `EXTRA_APP_ROOT=/path/to/app` (e.g. a large production React/TSX monorepo)

import { spawn, spawnSync, execSync } from "node:child_process";
import net from "node:net";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");
const appRoot = path.join(repoRoot, "bench/app");
const extraAppRoot = process.env.EXTRA_APP_ROOT ? path.resolve(process.env.EXTRA_APP_ROOT) : null;
const extraViteBin = process.env.EXTRA_VITE_BIN
  ? path.resolve(process.env.EXTRA_VITE_BIN)
  : extraAppRoot
    ? path.join(extraAppRoot, "node_modules/vite/bin/vite.js")
    : null;

const nativeBin = path.join(repoRoot, "packages/blood-vite/dist/blood-vite");
const cliJs = path.join(repoRoot, "packages/blood-vite/bin/blood-vite.mjs");
const ojBin = process.env.OJ_BIN || path.join(repoRoot, "bench/.bin/oj");
const viteBenchBin = path.join(appRoot, "node_modules/vite/bin/vite.js");

const RUNS = 5;

const PATHS_25 = [
  "/",
  "/@vite/client",
  "/src/main.ts",
  "/src/styles.css",
  "/src/data.json",
  ...Array.from({ length: 20 }, (_, i) => `/src/modules/mod${i + 1}.ts`),
];

const PATHS_205 = [
  "/",
  "/@vite/client",
  "/src/main.ts",
  "/src/styles.css",
  "/src/data.json",
  ...Array.from({ length: 200 }, (_, i) => `/src/large/mod${i + 1}.ts`),
];

// Discover up to `limit` real non-test, non-story .ts/.tsx modules inside an optional external app
function collectAppModules(appDir, limit = 100) {
  const out = [];
  function walk(dir) {
    if (out.length >= limit) return;
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      if (out.length >= limit) return;
      if (ent.name === "node_modules" || ent.name.startsWith(".")) continue;
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        walk(full);
      } else if (
        (ent.name.endsWith(".ts") || ent.name.endsWith(".tsx")) &&
        !ent.name.endsWith(".test.ts") &&
        !ent.name.endsWith(".test.tsx") &&
        !ent.name.endsWith(".stories.tsx") &&
        !ent.name.endsWith(".d.ts")
      ) {
        const rel = "/" + path.relative(appDir, full).replace(/\\/g, "/");
        out.push(rel);
      }
    }
  }
  walk(appDir);
  return ["/", "/@vite/client", ...out];
}

function getProcessTreeRssKb(rootPid) {
  try {
    const out = execSync("ps -eo pid=,ppid=,rss=", { encoding: "utf8" });
    const rows = out
      .trim()
      .split("\n")
      .map((line) => line.trim().split(/\s+/).map(Number));
    const pids = new Set([rootPid]);
    let changed = true;
    while (changed) {
      changed = false;
      for (const [pid, ppid] of rows) {
        if (pids.has(ppid) && !pids.has(pid)) {
          pids.add(pid);
          changed = true;
        }
      }
    }
    let totalKb = 0;
    for (const [pid, , rss] of rows) {
      if (pids.has(pid)) totalKb += rss;
    }
    return totalKb;
  } catch {
    return 0;
  }
}

function median(arr) {
  const sorted = [...arr].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
}

// 6-connection browser HTTP/1.1 Keep-Alive loader (handles both Content-Length and chunked encoding)
async function browserPoolLoad(port, paths, concurrency = 6) {
  const t0 = performance.now();
  let nextIdx = 0;
  let okCount = 0;

  async function worker() {
    return new Promise((resolve, reject) => {
      const sock = net.connect(port, "127.0.0.1");
      sock.setNoDelay(true);
      let buf = Buffer.alloc(0);
      let curIdx = -1;

      function dispatch() {
        if (nextIdx >= paths.length) {
          sock.end();
          resolve();
          return;
        }
        curIdx = nextIdx++;
        sock.write(`GET ${paths[curIdx]} HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nConnection: keep-alive\r\n\r\n`);
      }

      sock.on("connect", dispatch);
      sock.on("data", (chunk) => {
        buf = buf.length === 0 ? chunk : Buffer.concat([buf, chunk]);
        while (true) {
          const hdrEnd = buf.indexOf("\r\n\r\n");
          if (hdrEnd === -1) break;
          const hdr = buf.toString("latin1", 0, hdrEnd);
          const statusLine = hdr.split("\r\n")[0];
          const m = /Content-Length:\s*(\d+)/i.exec(hdr);
          let bodyEnd;
          if (m) {
            const cl = Number(m[1]);
            if (buf.length < hdrEnd + 4 + cl) break;
            bodyEnd = hdrEnd + 4 + cl;
          } else if (/Transfer-Encoding:\s*chunked/i.test(hdr)) {
            const term = buf.indexOf("\r\n0\r\n\r\n", hdrEnd + 4);
            if (term === -1) break;
            bodyEnd = term + 7;
          } else {
            break;
          }
          if (statusLine.includes(" 200 ")) okCount++;
          buf = buf.subarray(bodyEnd);
          dispatch();
        }
      });
      sock.on("error", reject);
    });
  }

  await Promise.all(Array.from({ length: Math.min(concurrency, paths.length) }, worker));
  return { ms: performance.now() - t0, okCount, total: paths.length };
}

async function runTrial(name, cmd, args, cwd, port, workloads) {
  const t0 = performance.now();
  const child = spawn(cmd, args, {
    cwd,
    detached: true,
    stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, NO_COLOR: "1" },
  });

  let stdout = "";
  let stderr = "";
  let readyMs = null;

  await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error(`${name} timed out waiting for ready.\nSTDOUT=${stdout}\nSTDERR=${stderr}`));
    }, 30000);

    function check(chunk) {
      const s = chunk.toString();
      if (readyMs === null && /ready in/i.test(stdout + stderr)) {
        readyMs = performance.now() - t0;
        clearTimeout(timeout);
        resolve();
      }
    }

    child.stdout.on("data", (c) => { stdout += c.toString(); check(c); });
    child.stderr.on("data", (c) => { stderr += c.toString(); check(c); });
    child.once("exit", (code) => {
      if (readyMs === null) {
        clearTimeout(timeout);
        reject(new Error(`${name} exited early (${code}).\nSTDOUT=${stdout}\nSTDERR=${stderr}`));
      }
    });
  });

  const rssStartMb = getProcessTreeRssKb(child.pid) / 1024;
  const metrics = {};
  for (const [key, paths] of Object.entries(workloads)) {
    metrics[key] = await browserPoolLoad(port, paths, 6);
  }
  const rssLoadedMb = getProcessTreeRssKb(child.pid) / 1024;

  try { process.kill(-child.pid, "SIGKILL"); } catch { child.kill("SIGKILL"); }
  await new Promise((r) => child.once("exit", r));
  return { readyMs, rssStartMb, rssLoadedMb, metrics };
}

// A fast response only counts if a browser can run it: parse one module of each kind before timing.
async function assertServesValidJs(name, cmd, args, cwd, port) {
  const child = spawn(cmd, args, { cwd, detached: true, stdio: "ignore" });
  try {
    for (const p of ["/@vite/client", "/src/main.ts", "/src/styles.css", "/src/modules/mod1.ts", "/src/large/mod1.ts"]) {
      let res;
      for (let i = 0; i < 100 && !res; i++) {
        res = await fetch(`http://127.0.0.1:${port}${p}`, { headers: { "Sec-Fetch-Dest": "script" } }).catch(() => null);
        if (!res) await new Promise((r) => setTimeout(r, 50));
      }
      if (!res || res.status !== 200) throw new Error(`${name}: ${p} -> ${res ? res.status : "no response"}`);
      const check = spawnSync(process.execPath, ["--input-type=module", "--check"], { input: await res.text(), encoding: "utf8" });
      if (check.status !== 0) throw new Error(`${name}: ${p} is not valid JS:\n${check.stderr}`);
    }
  } finally {
    try { process.kill(-child.pid, "SIGKILL"); } catch { child.kill("SIGKILL"); }
    await new Promise((r) => (child.exitCode !== null || child.signalCode ? r() : child.once("exit", r)));
  }
}

async function benchServer(name, cmd, argsBuilder, cwd, basePort, workloads, runs = RUNS, { warmEachPort = false } = {}) {
  const trials = [];
  // OJ keys its config cache by command line, port included. Every trial uses a new port, so without
  // this OJ alone would be timed on a cache miss while Vite and the Blood-Vite CLI run warm.
  if (warmEachPort) {
    for (let i = 0; i < runs; i++) {
      await runTrial(`${name} warmup`, cmd, argsBuilder(basePort + i), cwd, basePort + i, workloads);
    }
  }
  for (let i = 0; i < runs; i++) {
    trials.push(await runTrial(name, cmd, argsBuilder(basePort + i), cwd, basePort + i, workloads));
  }
  const summary = {
    name,
    readyMs: median(trials.map((t) => t.readyMs)),
    rssStartMb: median(trials.map((t) => t.rssStartMb)),
    rssLoadedMb: median(trials.map((t) => t.rssLoadedMb)),
  };
  for (const key of Object.keys(workloads)) {
    summary[key + "Ms"] = median(trials.map((t) => t.metrics[key].ms));
    summary[key + "Ok"] = trials[0].metrics[key].okCount;
    summary[key + "Total"] = trials[0].metrics[key].total;
  }
  return summary;
}

// === SUITE 1: bench/app (25-mod & 205-mod pure TS/CSS/JSON/npm app) ===
console.log("=== SUITE 1: bench/app (25-mod & 205-mod TS/CSS/JSON/npm, median of 5 runs) ===\n");

// Warm up Vite dep cache once
await runTrial("Vite warmup", process.execPath, [viteBenchBin, "--host", "127.0.0.1", "--port", "5601", "--strictPort"], appRoot, 5601, { cold25: PATHS_25 });

const benchWorkloads = { cold25: PATHS_25, cold205: PATHS_205, warm205: PATHS_205 };

// allSettled, so every server is stopped before a failure ends the run.
const validity = await Promise.allSettled([
  assertServesValidJs("Vite", process.execPath, [viteBenchBin, "--host", "127.0.0.1", "--port", "5602", "--strictPort"], appRoot, 5602),
  assertServesValidJs("OJ", ojBin, ["dev", "--host=127.0.0.1", "--port", "5603"], appRoot, 5603),
  assertServesValidJs("Blood-Vite Native", nativeBin, ["--root", appRoot, "--port", "5604", "--strictPort"], repoRoot, 5604),
  assertServesValidJs("Blood-Vite WASM", process.execPath, [cliJs, "--wasm", "--root", appRoot, "--port", "5605", "--strictPort"], repoRoot, 5605),
]);
for (const v of validity) if (v.status === "rejected") throw v.reason;

const s1Vite = await benchServer(
  "Vite 8.4.5 (Node.js)",
  process.execPath,
  (p) => [viteBenchBin, "--host", "127.0.0.1", "--port", String(p), "--strictPort"],
  appRoot,
  5610,
  benchWorkloads
);

const s1Oj = await benchServer(
  "Lovable OJ 0.5.20 (Rust)",
  ojBin,
  (p) => ["dev", "--host=127.0.0.1", "--port", String(p)],
  appRoot,
  5620,
  benchWorkloads,
  RUNS,
  { warmEachPort: true }
);

const s1OjLazy = await benchServer(
  "Lovable OJ 0.5.20 --lazy (Rust)",
  ojBin,
  (p) => ["dev", "--lazy", "--host=127.0.0.1", "--port", String(p)],
  appRoot,
  5630,
  benchWorkloads,
  RUNS,
  { warmEachPort: true }
);

const s1Native = await benchServer(
  "Blood-Vite Native v3 (bg-warm)",
  nativeBin,
  (p) => ["--root", appRoot, "--port", String(p), "--strictPort"],
  repoRoot,
  5640,
  benchWorkloads
);

const s1NativeLazy = await benchServer(
  "Blood-Vite Native v3 --lazy",
  nativeBin,
  (p) => ["--root", appRoot, "--port", String(p), "--strictPort", "--lazy"],
  repoRoot,
  5645,
  benchWorkloads
);

// Warm up config cache once for CLI cached-config benchmark (same as OJ's cached config-extract)
await runTrial("CLI config-cache warmup", process.execPath, [cliJs, "--root", appRoot, "--port", "5649", "--strictPort"], repoRoot, 5649, { cold25: PATHS_25 });

const s1Cli = await benchServer(
  "Blood-Vite CLI (cached config -> Native)",
  process.execPath,
  (p) => [cliJs, "--root", appRoot, "--port", String(p), "--strictPort"],
  repoRoot,
  5660,
  benchWorkloads
);

const s1Wasm = await benchServer(
  "Blood-Vite WASM v3 (Node/WebContainer)",
  process.execPath,
  (p) => [cliJs, "--wasm", "--root", appRoot, "--port", String(p), "--strictPort"],
  repoRoot,
  5650,
  benchWorkloads
);

const suite1 = [s1Vite, s1Oj, s1OjLazy, s1Native, s1NativeLazy, s1Cli, s1Wasm];
console.table(
  suite1.map((r) => ({
    Server: r.name,
    "Start (ms)": r.readyMs.toFixed(2),
    "25m Cold": r.cold25Ms.toFixed(2),
    "25m Total": (r.readyMs + r.cold25Ms).toFixed(2),
    "205m Cold": r.cold205Ms.toFixed(2),
    "205m Warm": r.warm205Ms.toFixed(2),
    "RSS Start": r.rssStartMb.toFixed(1) + " MB",
    "RSS Loaded": r.rssLoadedMb.toFixed(1) + " MB",
  }))
);

// === SUITE 2 (Optional): Large external app via EXTRA_APP_ROOT ===
let suite2 = [];
if (extraAppRoot && fs.existsSync(extraAppRoot)) {
  const extraPaths = collectAppModules(extraAppRoot, 100);
  console.log(`\n=== SUITE 2: ${path.basename(extraAppRoot)} (${extraPaths.length} real TS/TSX modules + HTML + /@vite/client, median of 3 runs) ===\n`);
  const extraWorkloads = { cold100: extraPaths, warm100: extraPaths };

  if (extraViteBin && fs.existsSync(extraViteBin)) {
    suite2.push(
      await benchServer(
        "Vite (app + plugins)",
        process.execPath,
        (p) => [extraViteBin, "--host", "127.0.0.1", "--port", String(p), "--strictPort"],
        extraAppRoot,
        5710,
        extraWorkloads,
        3
      )
    );
  }
  if (fs.existsSync(ojBin)) {
    suite2.push(
      await benchServer(
        "Lovable OJ 0.5.20 (eager + plugins)",
        ojBin,
        (p) => ["dev", "--host=127.0.0.1", "--port", String(p)],
        extraAppRoot,
        5720,
        extraWorkloads,
        3,
        { warmEachPort: true }
      ),
      await benchServer(
        "Lovable OJ 0.5.20 --lazy (+ plugins)",
        ojBin,
        (p) => ["dev", "--lazy", "--host=127.0.0.1", "--port", String(p)],
        extraAppRoot,
        5730,
        extraWorkloads,
        3,
        { warmEachPort: true }
      )
    );
  }
  suite2.push(
    await benchServer(
      "Blood-Vite Native v3 (bg-warm, core)",
      nativeBin,
      (p) => ["--root", extraAppRoot, "--port", String(p), "--strictPort"],
      repoRoot,
      5740,
      extraWorkloads,
      3
    ),
    await benchServer(
      "Blood-Vite Native v3 --lazy (core)",
      nativeBin,
      (p) => ["--root", extraAppRoot, "--port", String(p), "--strictPort", "--lazy"],
      repoRoot,
      5745,
      extraWorkloads,
      3
    ),
    await benchServer(
      "Blood-Vite WASM v3 (core)",
      process.execPath,
      (p) => [cliJs, "--wasm", "--no-config", "--root", extraAppRoot, "--port", String(p), "--strictPort"],
      repoRoot,
      5750,
      extraWorkloads,
      3
    )
  );

  console.table(
    suite2.map((r) => ({
      Server: r.name,
      "Start (ms)": r.readyMs.toFixed(2),
      "102m Cold": r.cold100Ms.toFixed(2),
      "Total (ms)": (r.readyMs + r.cold100Ms).toFixed(2),
      "102m Warm": r.warm100Ms.toFixed(2),
      "HTTP 200": `${r.cold100Ok}/${r.cold100Total}`,
      "RSS Start": r.rssStartMb.toFixed(1) + " MB",
      "RSS Loaded": r.rssLoadedMb.toFixed(1) + " MB",
    }))
  );
}

const outData = {
  timestamp: new Date().toISOString(),
  platform: `${process.platform}-${process.arch}`,
  nodeVersion: process.version,
  binarySizes: {
    ojMb: Number((fs.statSync(ojBin).size / 1048576).toFixed(1)),
    bloodNativeKb: Number((fs.statSync(nativeBin).size / 1024).toFixed(1)),
    bloodWasmKb: Number((fs.statSync(path.join(repoRoot, "packages/blood-vite/dist/blood_vite.wasm")).size / 1024).toFixed(1)),
  },
  suite1,
  suite2,
};
fs.writeFileSync(path.join(repoRoot, "bench/results-vs-oj.json"), JSON.stringify(outData, null, 2));
