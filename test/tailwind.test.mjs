#!/usr/bin/env node
// End-to-end verification of Tailwind CSS v4 (`@tailwindcss/vite`) with Blood's disk-cached
// on-demand CSS worker in headless Chromium:
//   1. Cold boot compiles Tailwind via the lazy worker and renders computed Tailwind styles.
//   2. Live TSX edit adding a new utility class (`bg-emerald-500`) updates styles + component via
//      HMR without page reload while preserving React useState counter state (OJ trap #26).
//   3. Invalid Tailwind CSS returns HTTP 500 + Vite error overlay (never silent 200) and recovers.
//   4. Graceful server shutdown leaves zero orphan Node worker processes.
//   5. Warm restart serves compiled Tailwind CSS from disk cache with ZERO Node processes spawned.
//   6. Hard kill (`SIGKILL`) after spawning the worker leaves zero orphan Node processes (OJ #51).
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { program, startCommand } from "./native.mjs";
import { dependencies, hasNative, NATIVE_PACKAGE, repoRoot } from "./package.mjs";
import { launchBrowser } from "./templates/projects.mjs";

if (!hasNative) {
  console.log("skipping tailwind native test: no native binary for this platform");
  process.exit(0);
}

const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));
const assert = (cond, msg) => {
  if (!cond) throw new Error(`FAIL: ${msg}`);
};

function isAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function childPidsOf(parentPid) {
  const out = execFileSync("ps", ["-axo", "pid=,ppid=,comm="], { encoding: "utf8" });
  return out
    .split("\n")
    .map((l) => l.trim().match(/^(\d+)\s+(\d+)\s+(.*)$/))
    .filter(Boolean)
    .filter((m) => Number(m[2]) === parentPid)
    .map((m) => ({ pid: Number(m[1]), comm: m[3] }));
}

async function waitFor(fn, timeoutMs = 15_000, label = "condition") {
  const deadline = Date.now() + timeoutMs;
  let lastErr;
  while (Date.now() < deadline) {
    try {
      const val = await fn();
      if (val) return val;
    } catch (e) {
      lastErr = e;
    }
    await sleep(100);
  }
  throw new Error(`Timed out waiting for ${label}${lastErr ? `: ${lastErr.message}` : ""}`);
}

const cacheRoot = path.join(repoRoot, ".conformance/tailwind-e2e");
const deps = dependencies();
const pkgJson = JSON.stringify(
  {
    name: "tailwind-e2e",
    private: true,
    type: "module",
    dependencies: {
      react: "19.3.1",
      "react-dom": "19.3.1",
      tailwindcss: "4.3.5",
      "@tailwindcss/vite": "4.3.5",
    },
    devDependencies: {
      "@vitejs/plugin-react": "6.4.0",
      ...deps,
    },
  },
  null,
  2,
);

const installKey = createHash("sha256").update(pkgJson).digest("hex").slice(0, 12);
const stampFile = path.join(cacheRoot, ".installed");
if (!fs.existsSync(stampFile) || fs.readFileSync(stampFile, "utf8") !== installKey) {
  fs.rmSync(cacheRoot, { recursive: true, force: true });
  fs.mkdirSync(cacheRoot, { recursive: true });
  fs.writeFileSync(path.join(cacheRoot, "package.json"), pkgJson);
  execFileSync("npm", ["install", "--no-audit", "--no-fund", "--loglevel=error"], {
    cwd: cacheRoot,
    stdio: ["ignore", "ignore", "inherit"],
  });
  execFileSync(path.join(cacheRoot, "node_modules/.bin/vite"), ["--version"], { cwd: cacheRoot });
  fs.writeFileSync(stampFile, installKey);
}

const root = fs.realpathSync(cacheRoot);
const command = path.join(root, "node_modules/.bin/vite");
const nativeBin = path.join(root, "node_modules", NATIVE_PACKAGE, "bin/blood-vite");

const INITIAL_FILES = {
  ".gitignore": "node_modules\ndist\n",
  "vite.config.ts": [
    "import { defineConfig } from 'vite'",
    "import react from '@vitejs/plugin-react'",
    "import tailwindcss from '@tailwindcss/vite'",
    "",
    "export default defineConfig({",
    "  plugins: [react(), tailwindcss()],",
    "})",
    "",
  ].join("\n"),
  "index.html":
    '<!doctype html>\n<html><body><div id="root"></div><script type="module" src="/src/main.tsx"></script></body></html>\n',
  "src/main.tsx": [
    "import './index.css'",
    "import { createRoot } from 'react-dom/client'",
    "import App from './App'",
    "createRoot(document.getElementById('root')!).render(<App />)",
    "",
  ].join("\n"),
  "src/index.css": '@import "tailwindcss";\n',
  "src/App.tsx": [
    "import { useState } from 'react'",
    "export default function App() {",
    "  const [count, setCount] = useState(0)",
    '  return (<div><h1 className="text-red-500 p-4">hello</h1><button onClick={() => setCount((c) => c + 1)}>count {count}</button></div>)',
    "}",
    "",
  ].join("\n"),
};

function resetProject(clearCache) {
  for (const [rel, content] of Object.entries(INITIAL_FILES)) {
    const abs = path.join(root, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content);
  }
  if (clearCache) {
    fs.rmSync(path.join(root, "node_modules/.vite"), { recursive: true, force: true });
  }
}

const browser = await launchBrowser();
try {
  // ---- 1. Cold boot ----
  resetProject(true);
  let coldOutput = "";
  const cold = await startCommand(command, root, {
    args: ["--port", "5430", "--strictPort"],
    native: nativeBin,
    onOutput: (t) => {
      coldOutput += t;
    },
  });

  const page = await browser.newPage();
  let loads = 0;
  const pageErrors = [];
  page.on("load", () => loads++);
  page.on("pageerror", (e) => pageErrors.push(e.message));

  let coldWorkers = [];
  try {
    await page.goto(cold.url);
    await page.waitForSelector("h1", { timeout: 15_000 });

    const initialStyle = await page.evaluate(() => {
      const h = document.querySelector("h1");
      const s = getComputedStyle(h);
      return { color: s.color, paddingTop: s.paddingTop, bg: s.backgroundColor, text: h.textContent };
    });
    assert(initialStyle.paddingTop === "16px", `expected p-4 (16px), got ${initialStyle.paddingTop}`);
    assert(initialStyle.color !== "rgb(0, 0, 0)", `expected text-red-500 color, got ${initialStyle.color}`);
    assert(pageErrors.length === 0, `unexpected page errors: ${pageErrors.join("; ")}`);

    // Confirm native engine served (no fallback to Node Vite server)
    const coldEvents = cold.events();
    assert(coldEvents[0]?.event === "listen" && coldEvents[0]?.engine === "native", `expected native listen, got ${JSON.stringify(coldEvents)}`);
    assert(!coldEvents.some((e) => e.event === "fallback"), `unexpected fallback: ${JSON.stringify(coldEvents)}`);

    // Confirm disk cache was written
    const cacheDir = path.join(root, "node_modules/.vite/blood-tailwind");
    assert(
      fs.existsSync(cacheDir) && fs.readdirSync(cacheDir).some((f) => f.endsWith(".meta.json")),
      `expected disk cache under ${cacheDir}`,
    );

    // ---- 2. Live edit adding bg-emerald-500 without reload, keeping React state ----
    await page.click("button");
    await page.click("button");
    const beforeCount = await page.textContent("button");
    assert(beforeCount === "count 2", `expected count 2 before edit, got ${beforeCount}`);
    const loadsBeforeEdit = loads;

    const appFile = path.join(root, "src/App.tsx");
    fs.writeFileSync(
      appFile,
      fs.readFileSync(appFile, "utf8").replace("text-red-500 p-4", "text-red-500 p-4 bg-emerald-500").replace(">hello<", ">updated<"),
    );

    const updatedStyle = await waitFor(
      async () => {
        const s = await page.evaluate(() => {
          const h = document.querySelector("h1");
          const b = document.querySelector("button");
          if (!h || !b) return null;
          const cs = getComputedStyle(h);
          return { bg: cs.backgroundColor, text: h.textContent, button: b.textContent };
        });
        return s && s.text === "updated" && s.bg !== "rgba(0, 0, 0, 0)" ? s : null;
      },
      15_000,
      "bg-emerald-500 HMR update",
    );
    assert(loads === loadsBeforeEdit, `expected zero page reloads on Tailwind edit, loads went ${loadsBeforeEdit} -> ${loads}`);
    assert(updatedStyle.button === "count 2", `expected React state preserved (count 2), got ${updatedStyle.button}`);
    console.log(`ok  cold boot + live Tailwind HMR preserved React state (${updatedStyle.bg})`);

    // ---- 3. Invalid Tailwind CSS -> HTTP 500 + Vite error overlay, then recover ----
    const cssFile = path.join(root, "src/index.css");
    fs.writeFileSync(cssFile, '@import "tailwindcss";\n.broken { @apply not-a-real-tailwind-utility-xyz; }\n');

    await waitFor(
      () => page.evaluate(() => !!document.querySelector("vite-error-overlay")),
      15_000,
      "vite-error-overlay on invalid Tailwind CSS",
    );
    const errRes = await fetch(`${cold.origin}/src/index.css`);
    assert(errRes.status === 500, `expected HTTP 500 on broken Tailwind CSS, got ${errRes.status}`);

    // Recover on fix
    fs.writeFileSync(cssFile, '@import "tailwindcss";\n');
    await waitFor(
      () => page.evaluate(() => !document.querySelector("vite-error-overlay")),
      15_000,
      "error overlay to clear after fixing Tailwind CSS",
    );
    const fixedRes = await fetch(`${cold.origin}/src/index.css`);
    assert(fixedRes.status === 200, `expected HTTP 200 after fixing Tailwind CSS, got ${fixedRes.status}`);
    console.log("ok  invalid Tailwind CSS returned 500 + error overlay and recovered on fix");

    // Capture worker PIDs before shutting down
    coldWorkers = childPidsOf(cold.child.pid);
    assert(coldWorkers.length >= 1, "expected on-demand CSS worker process to be running after cold compile");
  } finally {
    await page.close();
    await cold.stop("SIGTERM");
  }

  // ---- 4. Zero orphan worker processes after graceful exit ----
  await waitFor(() => coldWorkers.every((w) => !isAlive(w.pid)), 5_000, "CSS worker exit after SIGTERM");
  console.log(`ok  graceful exit left zero orphan CSS worker processes (checked pids: ${coldWorkers.map((w) => w.pid).join(", ")})`);

  // ---- 5. Warm restart serves from disk cache with ZERO Node processes ----
  // Keep src/App.tsx with bg-emerald-500 and keep node_modules/.vite/blood-tailwind cache!
  const warm = await startCommand(command, root, {
    args: ["--port", "5431", "--strictPort"],
    native: nativeBin,
  });
  const warmPage = await browser.newPage();
  let warmWorkersAfterEdit = [];
  try {
    await warmPage.goto(warm.url);
    await warmPage.waitForSelector("h1", { timeout: 15_000 });
    const warmStyle = await warmPage.evaluate(() => {
      const h = document.querySelector("h1");
      const cs = getComputedStyle(h);
      return { bg: cs.backgroundColor, paddingTop: cs.paddingTop, text: h.textContent };
    });
    assert(warmStyle.text === "updated", `expected warm text 'updated', got ${warmStyle.text}`);
    assert(warmStyle.paddingTop === "16px", `expected warm p-4 (16px), got ${warmStyle.paddingTop}`);
    assert(warmStyle.bg !== "rgba(0, 0, 0, 0)", `expected warm bg-emerald-500, got ${warmStyle.bg}`);

    const info = program(warm.child.pid, warm.port);
    assert(info.started.length === 0, `warm boot MUST spawn ZERO child/Node processes, found: ${info.started.join(", ")}`);
    const who = warm.who();
    assert(who.node === null && !who.wrong, `expected pure native zero-Node warm boot, got ${JSON.stringify(who)}`);
    console.log("ok  warm restart served compiled Tailwind CSS from disk cache with ZERO Node processes");

    // ---- 6. On-demand spawn on live edit after warm boot + SIGKILL leaves zero orphans ----
    const appFile = path.join(root, "src/App.tsx");
    fs.writeFileSync(appFile, fs.readFileSync(appFile, "utf8").replace("bg-emerald-500", "bg-amber-400"));
    await waitFor(
      async () => {
        const bg = await warmPage.evaluate(() => getComputedStyle(document.querySelector("h1")).backgroundColor);
        return bg && bg !== warmStyle.bg && bg !== "rgba(0, 0, 0, 0)";
      },
      15_000,
      "bg-amber-400 update after warm boot",
    );
    warmWorkersAfterEdit = childPidsOf(warm.child.pid);
    assert(warmWorkersAfterEdit.length >= 1, "expected lazy CSS worker to spawn on live edit");
  } finally {
    await warmPage.close();
    await warm.stop("SIGKILL");
  }

  await waitFor(() => warmWorkersAfterEdit.every((w) => !isAlive(w.pid)), 5_000, "CSS worker exit after parent SIGKILL");
  console.log(`ok  parent SIGKILL left zero orphan CSS worker processes (checked pids: ${warmWorkersAfterEdit.map((w) => w.pid).join(", ")})`);
} finally {
  await browser.close();
}

console.log("All Tailwind CSS v4 E2E checks passed.");
