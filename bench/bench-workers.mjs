#!/usr/bin/env node
// Real Cloudflare Workers (`workerd`) benchmark for Blood-Vite WASM (`blood-vite/worker`).
// Runs the exact same `bench/app` 25-module & 205-module TypeScript/CSS/JSON/npm workload
// inside Cloudflare's actual production V8 Workers runtime (`workerd`).

import { spawn, execSync } from "node:child_process";
import net from "node:net";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");
const appRoot = path.join(repoRoot, "bench/app");
const workerSrcPath = path.join(repoRoot, "packages/blood-vite/src/worker.mjs");
const wasmPath = path.join(repoRoot, "packages/blood-vite/dist/blood_vite.wasm");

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

function findWorkerd() {
  if (process.env.WORKERD_BIN && fs.existsSync(process.env.WORKERD_BIN)) {
    return process.env.WORKERD_BIN;
  }
  const home = os.homedir();
  const candidates = [
    path.join(home, ".bun/install/global/node_modules/workerd/bin/workerd"),
    path.join(home, ".bun/install/global/node_modules/miniflare/node_modules/workerd/bin/workerd"),
    path.join(repoRoot, "node_modules/.bin/workerd"),
  ];
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  try {
    return execSync("which workerd", { encoding: "utf8" }).trim();
  } catch {}
  throw new Error("workerd binary not found; set WORKERD_BIN or install wrangler/workerd");
}

function getProcessTreeRssKb(rootPid) {
  try {
    const out = execSync("ps -eo pid=,ppid=,rss=", { encoding: "utf8" });
    const rows = out.trim().split("\n").map((l) => l.trim().split(/\s+/).map(Number));
    const pids = new Set([rootPid]);
    let changed = true;
    while (changed) {
      changed = false;
      for (const [pid, ppid] of rows) {
        if (pids.has(ppid) && !pids.has(pid)) { pids.add(pid); changed = true; }
      }
    }
    let total = 0;
    for (const [pid, , rss] of rows) if (pids.has(pid)) total += rss;
    return total;
  } catch {
    return 0;
  }
}

function median(arr) {
  const s = [...arr].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 === 0 ? (s[m - 1] + s[m]) / 2 : s[m];
}

function percentile(arr, p) {
  const s = [...arr].sort((a, b) => a - b);
  const idx = Math.min(s.length - 1, Math.floor((p / 100) * s.length));
  return s[idx];
}

// Same 6-connection HTTP/1.1 Keep-Alive browser loader used in bench-vs-oj.mjs
function loadAllPaths(port, paths, concurrency = 6) {
  return new Promise((resolve, reject) => {
    let nextIdx = 0;
    let completed = 0;
    let okCount = 0;
    let totalBytes = 0;
    const transformUsList = [];
    const total = paths.length;
    const t0 = performance.now();

    function worker() {
      const sock = net.connect(port, "127.0.0.1");
      sock.setNoDelay(true);
      let buf = Buffer.alloc(0);

      function sendNext() {
        if (nextIdx >= total) {
          sock.end();
          return;
        }
        const p = paths[nextIdx++];
        sock.write(`GET ${p} HTTP/1.1\r\nHost: localhost:${port}\r\nConnection: keep-alive\r\n\r\n`);
      }

      sock.on("connect", sendNext);
      sock.on("data", (chunk) => {
        buf = buf.length === 0 ? chunk : Buffer.concat([buf, chunk]);
        while (true) {
          const hdrEnd = buf.indexOf("\r\n\r\n");
          if (hdrEnd === -1) break;
          const hdrStr = buf.subarray(0, hdrEnd).toString("latin1");
          const firstLine = hdrStr.slice(0, hdrStr.indexOf("\r\n"));
          const status = Number(firstLine.split(" ")[1] || 0);
          const bodyStart = hdrEnd + 4;

          let frameEnd = -1;
          let bodyLen = 0;
          if (/transfer-encoding:\s*chunked/i.test(hdrStr)) {
            let pos = bodyStart;
            let valid = false;
            while (pos < buf.length) {
              const crlf = buf.indexOf("\r\n", pos);
              if (crlf === -1) break;
              const sz = parseInt(buf.subarray(pos, crlf).toString("latin1").split(";")[0].trim(), 16);
              if (Number.isNaN(sz)) break;
              const dataStart = crlf + 2;
              if (sz === 0) {
                if (buf.length < dataStart + 2) break;
                frameEnd = dataStart + 2;
                valid = true;
                break;
              }
              if (buf.length < dataStart + sz + 2) break;
              bodyLen += sz;
              pos = dataStart + sz + 2;
            }
            if (!valid) break;
          } else {
            const clMatch = /content-length:\s*(\d+)/i.exec(hdrStr);
            const cl = clMatch ? Number(clMatch[1]) : 0;
            if (buf.length < bodyStart + cl) break;
            bodyLen = cl;
            frameEnd = bodyStart + cl;
          }

          const timingMatch = /x-blood-transform-us:\s*(\d+)/i.exec(hdrStr);
          if (timingMatch) transformUsList.push(Number(timingMatch[1]));

          buf = buf.subarray(frameEnd);
          completed++;
          if (status === 200) okCount++;
          totalBytes += bodyLen;

          if (completed === total) {
            const ms = performance.now() - t0;
            sock.end();
            resolve({ ms, okCount, total, totalBytes, transformUsList });
            return;
          }
          sendNext();
        }
      });
      sock.on("error", reject);
    }

    for (let i = 0; i < Math.min(concurrency, total); i++) worker();
  });
}

// Collect bench/app files into a virtual filesystem map (simulating a Durable Object / Worker VFS)
function collectBenchAppVfs() {
  const entries = {};
  function addFile(relUrl, diskPath) {
    entries[relUrl] = fs.readFileSync(diskPath, "utf8");
  }
  addFile("/index.html", path.join(appRoot, "index.html"));
  function walk(dir, urlPrefix) {
    if (!fs.existsSync(dir)) return;
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, ent.name);
      const url = `${urlPrefix}/${ent.name}`;
      if (ent.isDirectory()) walk(full, url);
      else addFile(url, full);
    }
  }
  walk(path.join(appRoot, "src"), "/src");
  walk(path.join(appRoot, "public"), "/public");
  // Include nanoid package used by bench/app/src/main.ts if present
  const nanoidDir = path.join(appRoot, "node_modules/nanoid");
  if (fs.existsSync(nanoidDir)) walk(nanoidDir, "/node_modules/nanoid");
  return entries;
}

const workerdBin = findWorkerd();
const workerdVersion = execSync(`"${workerdBin}" --version`, { encoding: "utf8" }).trim();
const workerSrc = fs.readFileSync(workerSrcPath);
const wasmBytes = fs.readFileSync(wasmPath);
const bundleRawBytes = workerSrc.length + wasmBytes.length;
const bundleGzipBytes = zlib.gzipSync(Buffer.concat([workerSrc, wasmBytes]), { level: 9 }).length;

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "blood-vite-workerd-"));
const vfsEntries = collectBenchAppVfs();
fs.copyFileSync(workerSrcPath, path.join(tmpDir, "worker.mjs"));
fs.copyFileSync(wasmPath, path.join(tmpDir, "blood_vite.wasm"));
fs.writeFileSync(
  path.join(tmpDir, "app-files.mjs"),
  `export const APP_FILES = new Map(Object.entries(${JSON.stringify(vfsEntries)}));\n`
);
fs.writeFileSync(
  path.join(tmpDir, "entry.mjs"),
  `import wasmMod from "./blood_vite.wasm";
import { createWorkerDevServer, initBloodCore } from "./worker.mjs";
import { APP_FILES } from "./app-files.mjs";

let devServer = null;
let wasmInitMs = 0;

function ensureServer() {
  if (!devServer) {
    const t0 = performance.now();
    const core = initBloodCore(wasmMod);
    wasmInitMs = performance.now() - t0;
    devServer = createWorkerDevServer({
      wasm: core,
      files: APP_FILES,
      timingHeader: true,
    });
  }
  return devServer;
}

export default {
  async fetch(request) {
    const srv = ensureServer();
    const url = new URL(request.url);
    if (url.pathname === "/__bench_meta") {
      return Response.json({ wasmInitMs, fileCount: APP_FILES.size });
    }
    return srv.fetch(request);
  },
};
`
);

async function waitForReady(port, timeoutMs = 8000) {
  const deadline = performance.now() + timeoutMs;
  while (performance.now() < deadline) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/__bench_meta`);
      if (res.ok) return await res.json();
    } catch {}
    await new Promise((r) => setTimeout(r, 1));
  }
  throw new Error(`workerd did not become ready on port ${port}`);
}

const coldStarts = [];
const wasmInits = [];
const cold25s = [];
const cold205s = [];
const warm205s = [];
const rssLoadedMb = [];
const allColdTransformUs = [];

console.log(`Benchmarking Blood-Vite Worker on real Cloudflare workerd (${workerdVersion})`);
console.log(`Bundle: ${(bundleRawBytes / 1024).toFixed(1)} KB raw / ${(bundleGzipBytes / 1024).toFixed(1)} KB gzipped (90 KB WASM + ${(workerSrc.length / 1024).toFixed(1)} KB JS)\n`);

try {
  for (let run = 0; run < RUNS; run++) {
    const port = 5820 + run;
    const capnpPath = path.join(tmpDir, `config-${run}.capnp`);
    fs.writeFileSync(
      capnpPath,
      `using Workerd = import "/workerd/workerd.capnp";

const config :Workerd.Config = (
  services = [ (name = "main", worker = .bloodViteWorker) ],
  sockets = [ ( name = "http", address = "127.0.0.1:${port}", http = (), service = "main" ) ]
);

const bloodViteWorker :Workerd.Worker = (
  modules = [
    (name = "entry.mjs", esModule = embed "entry.mjs"),
    (name = "worker.mjs", esModule = embed "worker.mjs"),
    (name = "app-files.mjs", esModule = embed "app-files.mjs"),
    (name = "blood_vite.wasm", wasm = embed "blood_vite.wasm"),
  ],
  compatibilityDate = "2025-04-01",
);
`
    );

    const t0 = performance.now();
    const child = spawn(workerdBin, ["serve", capnpPath], { stdio: ["ignore", "pipe", "pipe"] });
    let stderr = "";
    child.stderr.on("data", (c) => { stderr += c.toString(); });
    try {
      const meta = await waitForReady(port);
      const startMs = performance.now() - t0;

      const r25 = await loadAllPaths(port, PATHS_25);
      if (r25.okCount !== PATHS_25.length) {
        throw new Error(`25m cold failed: ${r25.okCount}/${PATHS_25.length}`);
      }
      const r205 = await loadAllPaths(port, PATHS_205);
      if (r205.okCount !== PATHS_205.length) {
        throw new Error(`205m cold failed: ${r205.okCount}/${PATHS_205.length}`);
      }
      const r205Warm = await loadAllPaths(port, PATHS_205);
      const rssMb = getProcessTreeRssKb(child.pid) / 1024;

      coldStarts.push(startMs);
      wasmInits.push(meta.wasmInitMs);
      cold25s.push(r25.ms);
      cold205s.push(r205.ms);
      warm205s.push(r205Warm.ms);
      rssLoadedMb.push(rssMb);
      if (run === RUNS - 1) allColdTransformUs.push(...r205.transformUsList);

      console.log(
        `  Run ${run + 1}/${RUNS}: start=${startMs.toFixed(2)}ms (wasmInit=${meta.wasmInitMs.toFixed(2)}ms) | ` +
        `25m=${r25.ms.toFixed(2)}ms | 205m=${r205.ms.toFixed(2)}ms | warm=${r205Warm.ms.toFixed(2)}ms | rss=${rssMb.toFixed(1)}MB`
      );
    } catch (err) {
      throw new Error(`${err.message}\nworkerd stderr: ${stderr}`);
    } finally {
      if (child.exitCode === null) {
        child.kill("SIGKILL");
        await new Promise((r) => child.once("exit", r));
      }
    }
  }
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true });
}

const summary = {
  runtime: `Cloudflare Workers (${workerdVersion})`,
  runs: RUNS,
  bundleRawBytes,
  bundleGzipBytes,
  wasmBytes: wasmBytes.length,
  workerJsBytes: workerSrc.length,
  coldStartMs: Number(median(coldStarts).toFixed(2)),
  wasmInitMs: Number(median(wasmInits).toFixed(2)),
  cold25Ms: Number(median(cold25s).toFixed(2)),
  total25Ms: Number((median(coldStarts) + median(cold25s)).toFixed(2)),
  cold205Ms: Number(median(cold205s).toFixed(2)),
  warm205Ms: Number(median(warm205s).toFixed(2)),
  rssLoadedMb: Number(median(rssLoadedMb).toFixed(1)),
  avgPerModuleColdUs: Math.round((median(cold205s) * 1000) / PATHS_205.length),
  raw: { coldStarts, wasmInits, cold25s, cold205s, warm205s, rssLoadedMb },
};

fs.writeFileSync(path.join(repoRoot, "bench/results-workers.json"), JSON.stringify(summary, null, 2) + "\n");

console.log("\n=== Cloudflare Workers (workerd) Median Summary ===");
console.log(JSON.stringify(summary, null, 2));
