#!/usr/bin/env node
// Comprehensive reproducible Before vs After benchmark:
//   1. CLI Cold Start + 25-module load + RSS memory (Vite 6 vs Blood-Vite Native vs Blood-Vite WASM)
//   2. In-Process / WebContainer `createServer()` start (Vite 6 vs Blood-Vite WASM)
//   3. 200-module realistic TypeScript app cold & warm transform throughput (HTTP/1.1 Keep-Alive)

import { spawn, execSync, execFileSync } from "node:child_process";
import net from "node:net";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");
const appRoot = path.join(repoRoot, "bench/app");
const nativeBin = path.join(repoRoot, "packages/blood-vite/dist/blood-vite");
const cliJs = path.join(repoRoot, "packages/blood-vite/bin/blood-vite.mjs");
const wasmHostJs = path.join(repoRoot, "packages/blood-vite/src/wasm-host.mjs");
const viteBin = path.join(appRoot, "node_modules/vite/bin/vite.js");
const viteApiJs = path.join(appRoot, "node_modules/vite/dist/node/index.js");
const viteVersion = JSON.parse(fs.readFileSync(path.join(appRoot, "node_modules/vite/package.json"), "utf8")).version;
const viteLabel = `Vite ${viteVersion}`;

const RUNS = 5;

const PATHS_25 = [
  "/",
  "/@vite/client",
  "/src/main.ts",
  "/src/styles.css",
  "/src/data.json",
  ...Array.from({ length: 20 }, (_, i) => `/src/modules/mod${i + 1}.ts`),
];

const PATHS_200 = [
  "/",
  "/@vite/client",
  "/src/main.ts",
  "/src/styles.css",
  "/src/data.json",
  ...Array.from({ length: 200 }, (_, i) => `/src/large/mod${i + 1}.ts`),
];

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

// High-speed HTTP/1.1 Keep-Alive connection pool (6 connections, like a real browser)
// Eliminates Node `fetch()` undici overhead so we measure true server transform & I/O speed!
async function browserPoolLoad(port, paths, concurrency = 6) {
  const t0 = performance.now();
  let nextIdx = 0;
  const bodies = new Array(paths.length);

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
          if (!hdr.startsWith("HTTP/1.1 200")) {
            sock.destroy();
            reject(new Error(`Non-200 for ${paths[curIdx]}: ${hdr.split("\r\n")[0]}`));
            return;
          }
          const m = /Content-Length:\s*(\d+)/i.exec(hdr);
          let bodyEnd;
          if (m) {
            const cl = Number(m[1]);
            if (buf.length < hdrEnd + 4 + cl) break;
            bodies[curIdx] = buf.toString("utf8", hdrEnd + 4, hdrEnd + 4 + cl);
            bodyEnd = hdrEnd + 4 + cl;
          } else if (/Transfer-Encoding:\s*chunked/i.test(hdr)) {
            const term = buf.indexOf("\r\n0\r\n\r\n", hdrEnd + 4);
            if (term === -1) break;
            bodies[curIdx] = buf.toString("utf8", hdrEnd + 4, term);
            bodyEnd = term + 7;
          } else {
            break;
          }
          buf = buf.subarray(bodyEnd);
          dispatch();
        }
      });
      sock.on("error", reject);
    });
  }

  await Promise.all(Array.from({ length: Math.min(concurrency, paths.length) }, worker));
  const elapsedMs = performance.now() - t0;

  // Verify correctness of transformed outputs!
  if (!bodies[0].includes("/@vite/client")) throw new Error("index.html missing /@vite/client");
  if (!bodies[1].includes("createHotContext")) throw new Error("/@vite/client invalid");
  if (!bodies[2].includes("renderApp") || bodies[2].includes("interface AppState")) throw new Error("main.ts TS not stripped");
  if (!bodies[3].includes("updateStyle")) throw new Error("styles.css not HMR-wrapped");
  if (!bodies[4].includes("blood-vite-bench")) throw new Error("data.json invalid");
  if (bodies[5].includes("interface ")) throw new Error("TS module still contains interface");

  return elapsedMs;
}

// Pipelined HTTP/1.1 load (all requests sent in batches on 6 sockets)
async function pipelinedLoad(port, paths, concurrency = 6) {
  const t0 = performance.now();
  const buckets = Array.from({ length: concurrency }, () => []);
  for (let i = 0; i < paths.length; i++) buckets[i % concurrency].push(paths[i]);

  await Promise.all(
    buckets.map(
      (list) =>
        new Promise((resolve, reject) => {
          if (list.length === 0) return resolve();
          const sock = net.connect(port, "127.0.0.1");
          sock.setNoDelay(true);
          let buf = Buffer.alloc(0);
          let done = 0;

          sock.on("connect", () => {
            const payload = list
              .map((p) => `GET ${p} HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nConnection: keep-alive\r\n\r\n`)
              .join("");
            sock.write(payload);
          });
          sock.on("data", (chunk) => {
            buf = buf.length === 0 ? chunk : Buffer.concat([buf, chunk]);
            while (done < list.length) {
              const hdrEnd = buf.indexOf("\r\n\r\n");
              if (hdrEnd === -1) break;
              const hdr = buf.toString("latin1", 0, hdrEnd);
              const m = /Content-Length:\s*(\d+)/i.exec(hdr);
              if (!m) break;
              const cl = Number(m[1]);
              if (buf.length < hdrEnd + 4 + cl) break;
              buf = buf.subarray(hdrEnd + 4 + cl);
              done++;
            }
            if (done === list.length) {
              sock.end();
              resolve();
            }
          });
          sock.on("error", reject);
        })
    )
  );
  return performance.now() - t0;
}

async function runCliTrial(name, cmd, args, cwd, port) {
  const t0 = performance.now();
  const child = spawn(cmd, args, {
    cwd,
    stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, NO_COLOR: "1" },
  });

  let stdout = "";
  let stderr = "";
  let readyMs = null;

  await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error(`${name} timed out: ${stdout} ${stderr}`)), 15000);
    child.stdout.on("data", (chunk) => {
      stdout += chunk.toString();
      if (readyMs === null && /ready in/i.test(stdout)) {
        readyMs = performance.now() - t0;
        clearTimeout(timeout);
        resolve();
      }
    });
    child.stderr.on("data", (c) => (stderr += c.toString()));
    child.once("exit", (code) => {
      if (readyMs === null) {
        clearTimeout(timeout);
        reject(new Error(`${name} exited early (${code}): ${stdout} ${stderr}`));
      }
    });
  });

  const rssAtStartMb = getProcessTreeRssKb(child.pid) / 1024;
  const load25ColdMs = await browserPoolLoad(port, PATHS_25, 6);
  const load25WarmMs = await browserPoolLoad(port, PATHS_25, 6);
  const load200ColdMs = await browserPoolLoad(port, PATHS_200, 6);
  const load200WarmMs = await browserPoolLoad(port, PATHS_200, 6);
  const rssAfterLoadMb = getProcessTreeRssKb(child.pid) / 1024;

  child.kill("SIGKILL");
  await new Promise((r) => child.once("exit", r));

  return {
    readyMs,
    load25ColdMs,
    load25WarmMs,
    total25Ms: readyMs + load25ColdMs,
    load200ColdMs,
    load200WarmMs,
    total200Ms: readyMs + load200ColdMs,
    rssAtStartMb,
    rssAfterLoadMb,
  };
}

async function benchCli(name, cmd, argsBuilder, cwd, basePort) {
  const trials = [];
  for (let i = 0; i < RUNS; i++) {
    trials.push(await runCliTrial(name, cmd, argsBuilder(basePort + i), cwd, basePort + i));
  }
  return {
    name,
    readyMs: median(trials.map((t) => t.readyMs)),
    load25ColdMs: median(trials.map((t) => t.load25ColdMs)),
    load25WarmMs: median(trials.map((t) => t.load25WarmMs)),
    total25Ms: median(trials.map((t) => t.total25Ms)),
    load200ColdMs: median(trials.map((t) => t.load200ColdMs)),
    load200WarmMs: median(trials.map((t) => t.load200WarmMs)),
    total200Ms: median(trials.map((t) => t.total200Ms)),
    rssAtStartMb: median(trials.map((t) => t.rssAtStartMb)),
    rssAfterLoadMb: median(trials.map((t) => t.rssAfterLoadMb)),
  };
}

// Measure in-process / WebContainer `createServer()` startup in fresh subprocesses (no cross-contamination!)
function benchInProcess(label, script, runs = 5) {
  const totals = [];
  const createOnly = [];
  const heaps = [];
  for (let i = 0; i < runs; i++) {
    const out = execFileSync(process.execPath, ["--input-type=module", "-e", script], {
      cwd: repoRoot,
      encoding: "utf8",
    });
    const parsed = JSON.parse(out.trim());
    totals.push(parsed.totalMs);
    createOnly.push(parsed.createMs);
    heaps.push(parsed.heapMb);
  }
  return {
    label,
    importPlusStartMs: median(totals),
    createListenMs: median(createOnly),
    heapUsedMb: median(heaps),
  };
}

console.log(`Running ${RUNS} cold-start trials per server (25-mod & 205-mod apps, 6-conn HTTP/1.1 Keep-Alive)...\n`);

// Warm up Vite's pre-bundle dep cache once for fairest baseline
await runCliTrial("Vite warmup", process.execPath, [viteBin, "--host", "127.0.0.1", "--port", "5399", "--strictPort"], appRoot, 5399);

const viteCli = await benchCli(
  `${viteLabel} (Node.js - Before)`,
  process.execPath,
  (p) => [viteBin, "--host", "127.0.0.1", "--port", String(p), "--strictPort"],
  appRoot,
  5410
);

const nativeCli = await benchCli(
  "Blood-Vite Native (v2 - Node/CLI)",
  nativeBin,
  (p) => ["--root", appRoot, "--port", String(p)],
  repoRoot,
  5430
);

const wasmCli = await benchCli(
  "Blood-Vite WASM (v2 - Node & WebContainer)",
  process.execPath,
  (p) => [cliJs, "--wasm", "--root", appRoot, "--port", String(p)],
  repoRoot,
  5450
);

// In-process / WebContainer API benchmark
const viteInProc = benchInProcess(
  `${viteLabel} createServer() (Before)`,
  `
  const t0 = performance.now();
  const { createServer } = await import(${JSON.stringify(viteApiJs)});
  const t1 = performance.now();
  const s = await createServer({ root: ${JSON.stringify(appRoot)}, server: { port: 0 }, logLevel: "silent" });
  await s.listen();
  const t2 = performance.now();
  const heapMb = process.memoryUsage().heapUsed / 1048576;
  await s.close();
  console.log(JSON.stringify({ totalMs: t2 - t0, createMs: t2 - t1, heapMb }));
  `
);

const wasmInProc = benchInProcess(
  "Blood-Vite WASM startWasmDevServer() (WebContainer)",
  `
  const t0 = performance.now();
  const { startWasmDevServer } = await import(${JSON.stringify(wasmHostJs)});
  const t1 = performance.now();
  const s = await startWasmDevServer({ root: ${JSON.stringify(appRoot)}, port: 0, silent: true });
  const t2 = performance.now();
  const heapMb = process.memoryUsage().heapUsed / 1048576;
  s.close();
  console.log(JSON.stringify({ totalMs: t2 - t0, createMs: t2 - t1, heapMb }));
  `
);

const results = {
  timestamp: new Date().toISOString(),
  viteVersion,
  nodeVersion: process.version,
  platform: `${process.platform}-${process.arch}`,
  cli: { vite: viteCli, native: nativeCli, wasm: wasmCli },
  inProcess: { vite: viteInProc, wasm: wasmInProc },
  ratios: {
    nativeStart: Number((viteCli.readyMs / nativeCli.readyMs).toFixed(1)),
    nativeLoad25Cold: Number((viteCli.load25ColdMs / nativeCli.load25ColdMs).toFixed(1)),
    nativeTotal25: Number((viteCli.total25Ms / nativeCli.total25Ms).toFixed(1)),
    nativeLoad200Cold: Number((viteCli.load200ColdMs / nativeCli.load200ColdMs).toFixed(1)),
    nativeLoad200Warm: Number((viteCli.load200WarmMs / nativeCli.load200WarmMs).toFixed(1)),
    nativeTotal200: Number((viteCli.total200Ms / nativeCli.total200Ms).toFixed(1)),
    nativeRss: Number((viteCli.rssAfterLoadMb / nativeCli.rssAfterLoadMb).toFixed(1)),
    wasmCliStart: Number((viteCli.readyMs / wasmCli.readyMs).toFixed(1)),
    wasmInProcTotal: Number((viteInProc.importPlusStartMs / wasmInProc.importPlusStartMs).toFixed(1)),
    wasmInProcCreate: Number((viteInProc.createListenMs / wasmInProc.createListenMs).toFixed(1)),
    wasmLoad25Cold: Number((viteCli.load25ColdMs / wasmCli.load25ColdMs).toFixed(1)),
    wasmLoad200Cold: Number((viteCli.load200ColdMs / wasmCli.load200ColdMs).toFixed(1)),
    wasmLoad200Warm: Number((viteCli.load200WarmMs / wasmCli.load200WarmMs).toFixed(1)),
    wasmHeap: Number((viteInProc.heapUsedMb / wasmInProc.heapUsedMb).toFixed(1)),
    wasmRss: Number((viteCli.rssAfterLoadMb / wasmCli.rssAfterLoadMb).toFixed(1)),
  },
};

fs.writeFileSync(path.join(repoRoot, "bench/results.json"), JSON.stringify(results, null, 2));

console.log("=== CLI Cold Start + 6-Connection Browser Load (Median of 5 runs) ===");
console.table(
  [viteCli, nativeCli, wasmCli].map((r) => ({
    Server: r.name,
    "Start (ms)": r.readyMs.toFixed(2),
    "25m Cold": r.load25ColdMs.toFixed(2),
    "25m Total": r.total25Ms.toFixed(2),
    "205m Cold": r.load200ColdMs.toFixed(2),
    "205m Warm": r.load200WarmMs.toFixed(2),
    "RSS (MB)": r.rssAfterLoadMb.toFixed(1),
  }))
);

console.log("\n=== In-Process / WebContainer API Start (Node already warm, Median of 5 runs) ===");
console.table([
  {
    Runtime: viteInProc.label,
    "import + start (ms)": viteInProc.importPlusStartMs.toFixed(2),
    "create + listen (ms)": viteInProc.createListenMs.toFixed(2),
    "V8 Heap (MB)": viteInProc.heapUsedMb.toFixed(1),
  },
  {
    Runtime: wasmInProc.label,
    "import + start (ms)": wasmInProc.importPlusStartMs.toFixed(2),
    "create + listen (ms)": wasmInProc.createListenMs.toFixed(2),
    "V8 Heap (MB)": wasmInProc.heapUsedMb.toFixed(1),
  },
]);

console.log(`\n=== Speedups & Memory Reductions vs Official ${viteLabel} ===`);
console.log(
  `  Blood-Vite Native: ${results.ratios.nativeStart}x faster start | ${results.ratios.nativeLoad25Cold}x faster 25m load | ${results.ratios.nativeLoad200Cold}x faster 205m cold | ${results.ratios.nativeLoad200Warm}x faster 205m warm | ${results.ratios.nativeRss}x less RSS`
);
console.log(
  `  Blood-Vite WASM:   ${results.ratios.wasmInProcTotal}x faster WebContainer start (${results.ratios.wasmInProcCreate}x create+listen) | ${results.ratios.wasmLoad200Cold}x faster 205m cold | ${results.ratios.wasmLoad200Warm}x faster 205m warm | ${results.ratios.wasmHeap}x less V8 heap (${results.ratios.wasmRss}x less RSS)`
);
