#!/usr/bin/env node
// End-to-end verification of native SolidJS (`@solidjs/vite-plugin`) with Blood's disk-cached
// lazy persistent Solid JSX worker in headless Chromium:
//   1. Cold boot compiles Solid TSX via the lazy worker, renders the app, and counter clicks work.
//   2. Live component edit updates DOM without page reload, and CSS HMR updates without reload.
//   3. Broken TSX returns HTTP 500 + Vite error overlay (never silent 200) and recovers on fix.
//   4. Graceful SIGTERM shutdown leaves zero orphan worker processes.
//   5. Warm restart serves compiled Solid TSX from disk cache with ZERO Node processes spawned.
//   6. Live edit after warm boot spawns the worker lazily, updates without reload, and SIGKILL
//      leaves zero orphan worker processes.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { differences, program, startCommand, valuesOf } from "./native.mjs";
import { dependencies, hasNative, NATIVE_PACKAGE, repoRoot } from "./package.mjs";
import { launchBrowser } from "./templates/projects.mjs";

if (!hasNative) {
  console.log("skipping solid native test: no native binary for this platform");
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

const cacheRoot = path.join(repoRoot, ".conformance/solid-e2e");
const deps = dependencies();
const pkgJson = JSON.stringify(
  {
    name: "solid-e2e",
    private: true,
    type: "module",
    dependencies: {
      "@solidjs/web": "2.0.6",
      "solid-js": "2.0.6",
    },
    devDependencies: {
      "@solidjs/vite-plugin": "3.0.1",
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
    "import solid from '@solidjs/vite-plugin'",
    "import { defineConfig } from 'vite'",
    "",
    "export default defineConfig({",
    "  plugins: [solid()],",
    "})",
    "",
  ].join("\n"),
  "index.html":
    '<!doctype html>\n<html><head><title>Solid E2E</title></head><body><div id="root"></div><script type="module" src="/src/index.tsx"></script></body></html>\n',
  "src/index.css": "body { margin: 0; color: rgb(20, 30, 40); }\n",
  "src/index.tsx": [
    "/* @refresh reload */",
    "import { render } from '@solidjs/web'",
    "import './index.css'",
    "import App from './App.tsx'",
    "",
    "const root = document.getElementById('root')",
    "render(() => <App />, root!)",
    "",
  ].join("\n"),
  "src/App.tsx": [
    "import { createSignal } from 'solid-js'",
    "",
    "function App() {",
    "  const [count, setCount] = createSignal(0)",
    "  return (",
    "    <main>",
    "      <h1>Hello Solid</h1>",
    '      <button type="button" class="counter" onClick={() => setCount((c) => c + 1)}>Count is {count()}</button>',
    "    </main>",
    "  )",
    "}",
    "",
    "export default App",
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
  // ---- 0. Config parity against real @solidjs/vite-plugin@3.0.1 resolveConfig() ----
  resetProject(true);
  const printEnv = { PATH: process.env.PATH, HOME: process.env.HOME, TMPDIR: process.env.TMPDIR, BLOOD_VITE_ENGINE: "print", BLOOD_VITE_PACKAGE: path.join(root, "node_modules/vite") };
  const printed = JSON.parse(execFileSync(nativeBin, [], { cwd: root, env: printEnv, encoding: "utf8", timeout: 20_000 }));
  assert(printed.engine === "native", `expected native engine for real @solidjs/vite-plugin, got ${JSON.stringify(printed)}`);
  const viteMod = await import(pathToFileURL(path.join(root, "node_modules/vite/dist/node/index.js")).href);
  const prevCwd = process.cwd();
  const prevEnv = { ...process.env };
  for (const k of Object.keys(process.env)) delete process.env[k];
  Object.assign(process.env, { PATH: prevEnv.PATH, HOME: prevEnv.HOME, TMPDIR: prevEnv.TMPDIR });
  process.chdir(root);
  let viteVals;
  try {
    viteVals = await valuesOf(viteMod, {});
  } finally {
    process.chdir(prevCwd);
    for (const k of Object.keys(process.env)) delete process.env[k];
    Object.assign(process.env, prevEnv);
  }
  const diffs = differences(printed.config, viteVals);
  assert(diffs.length === 0, `resolveConfig() parity mismatch with real @solidjs/vite-plugin:\n  ${diffs.join("\n  ")}`);
  console.log("ok  resolveConfig() matches real @solidjs/vite-plugin@3.0.1 100%");

  // ---- 1. Cold boot + counter works ----
  resetProject(true);
  const cold = await startCommand(command, root, {
    args: ["--port", "5440", "--strictPort"],
    native: nativeBin,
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
    assert((await page.textContent("h1")) === "Hello Solid", `unexpected heading: ${await page.textContent("h1")}`);
    assert((await page.textContent("button.counter")) === "Count is 0", `unexpected counter: ${await page.textContent("button.counter")}`);
    await page.click("button.counter");
    await page.click("button.counter");
    assert((await page.textContent("button.counter")) === "Count is 2", `counter did not increment: ${await page.textContent("button.counter")}`);
    assert(pageErrors.length === 0, `unexpected page errors: ${pageErrors.join("; ")}`);

    // Confirm native server with ZERO fallback to Node Vite engine
    const coldEvents = cold.events();
    assert(coldEvents[0]?.event === "listen" && coldEvents[0]?.engine === "native", `expected native listen, got ${JSON.stringify(coldEvents)}`);
    assert(!coldEvents.some((e) => e.event === "fallback"), `unexpected fallback: ${JSON.stringify(coldEvents)}`);
    const whoCold = cold.who({ allowSolidWorker: true });
    assert(whoCold.node === null && !whoCold.wrong, `expected native server with solid worker, got ${JSON.stringify(whoCold)}`);

    // Confirm disk cache was written under node_modules/.vite/blood-solid
    const cacheDir = path.join(root, "node_modules/.vite/blood-solid");
    assert(
      fs.existsSync(cacheDir) && fs.readdirSync(cacheDir).some((f) => f.endsWith(".meta.json")),
      `expected disk cache under ${cacheDir}`,
    );

    // ---- 2. Live component edit without page reload + CSS HMR without reload ----
    const loadsBeforeEdit = loads;
    const appFile = path.join(root, "src/App.tsx");
    fs.writeFileSync(appFile, fs.readFileSync(appFile, "utf8").replace("Hello Solid", "Updated Solid"));
    await waitFor(
      async () => (await page.textContent("h1")) === "Updated Solid",
      15_000,
      "Solid component HMR update",
    );
    await sleep(250);
    assert(loads === loadsBeforeEdit, `expected zero page reloads on Solid component edit, loads went ${loadsBeforeEdit} -> ${loads}`);

    const cssFile = path.join(root, "src/index.css");
    fs.writeFileSync(cssFile, "body { margin: 0; color: rgb(20, 30, 40); outline: 0 solid rgb(1, 2, 3); }\n");
    await waitFor(
      async () => (await page.evaluate(() => getComputedStyle(document.body).outlineColor)) === "rgb(1, 2, 3)",
      15_000,
      "CSS HMR update",
    );
    await sleep(250);
    assert(loads === loadsBeforeEdit, `expected zero page reloads on CSS edit, loads went ${loadsBeforeEdit} -> ${loads}`);
    assert(pageErrors.length === 0, `unexpected page errors after HMR: ${pageErrors.join("; ")}`);
    console.log("ok  cold boot + counter + live Solid component HMR + CSS HMR without reload");

    // ---- 3. Broken TSX -> HTTP 500 + Vite error overlay, then recover on fix ----
    const brokenApp = fs.readFileSync(appFile, "utf8").replace("import { createSignal } from 'solid-js'", "import { createSignal } form 'solid-js'");
    fs.writeFileSync(appFile, brokenApp);

    await waitFor(
      () => page.evaluate(() => !!document.querySelector("vite-error-overlay")),
      15_000,
      "vite-error-overlay on broken TSX",
    );
    const overlayText = await page.evaluate(() => document.querySelector("vite-error-overlay")?.shadowRoot?.textContent ?? "");
    assert(overlayText.includes("App.tsx"), `expected overlay to mention App.tsx, got: ${overlayText.slice(0, 120)}`);
    const errRes = await fetch(`${cold.origin}/src/App.tsx`);
    assert(errRes.status === 500, `expected HTTP 500 on broken Solid TSX, got ${errRes.status}`);

    // Fix syntax error and change heading to verify live recovery
    await sleep(300);
    fs.writeFileSync(
      appFile,
      brokenApp
        .replace("import { createSignal } form 'solid-js'", "import { createSignal } from 'solid-js'")
        .replace("Updated Solid", "Recovered Solid"),
    );
    await waitFor(
      () => page.evaluate(() => !document.querySelector("vite-error-overlay")),
      15_000,
      "error overlay to clear after fixing TSX",
    );
    await waitFor(
      async () => (await page.textContent("h1")) === "Recovered Solid",
      15_000,
      "recovered Solid component text",
    );
    const fixedRes = await fetch(`${cold.origin}/src/App.tsx`);
    assert(fixedRes.status === 200, `expected HTTP 200 after fixing TSX, got ${fixedRes.status}`);
    console.log("ok  broken TSX returned 500 + error overlay and recovered cleanly on fix");

    // Capture worker PIDs before shutting down
    coldWorkers = childPidsOf(cold.child.pid);
    assert(coldWorkers.length >= 1, "expected on-demand Solid worker process to be running after cold compile");
  } finally {
    await page.close();
    await cold.stop("SIGTERM");
  }

  // ---- 4. Zero orphan worker processes after graceful SIGTERM ----
  await waitFor(() => coldWorkers.every((w) => !isAlive(w.pid)), 5_000, "Solid worker exit after SIGTERM");
  console.log(`ok  graceful SIGTERM left zero orphan Solid worker processes (checked pids: ${coldWorkers.map((w) => w.pid).join(", ")})`);

  // ---- 5. Warm restart serves from disk cache with ZERO Node processes ----
  // Keep src/App.tsx ("Recovered Solid") and keep node_modules/.vite/blood-solid cache!
  const warm = await startCommand(command, root, {
    args: ["--port", "5441", "--strictPort"],
    native: nativeBin,
  });
  const warmPage = await browser.newPage();
  let warmWorkersAfterEdit = [];
  try {
    await warmPage.goto(warm.url);
    await warmPage.waitForSelector("h1", { timeout: 15_000 });
    assert((await warmPage.textContent("h1")) === "Recovered Solid", `expected warm heading 'Recovered Solid', got ${await warmPage.textContent("h1")}`);
    await warmPage.click("button.counter");
    assert((await warmPage.textContent("button.counter")) === "Count is 1", `warm counter failed: ${await warmPage.textContent("button.counter")}`);

    const info = program(warm.child.pid, warm.port);
    assert(info.started.length === 0, `warm boot MUST spawn ZERO child/Node processes, found: ${info.started.join(", ")}`);
    const whoWarm = warm.who();
    assert(whoWarm.node === null && !whoWarm.wrong, `expected pure native zero-Node warm boot, got ${JSON.stringify(whoWarm)}`);
    console.log("ok  warm restart served compiled Solid TSX from disk cache with ZERO Node processes");

    // ---- 6. Lazy spawn on live edit after warm boot + SIGKILL leaves zero orphans ----
    const appFile = path.join(root, "src/App.tsx");
    fs.writeFileSync(appFile, fs.readFileSync(appFile, "utf8").replace("Recovered Solid", "Post-Warm Edit"));
    await waitFor(
      async () => (await warmPage.textContent("h1")) === "Post-Warm Edit",
      15_000,
      "Post-Warm Edit HMR update",
    );
    warmWorkersAfterEdit = childPidsOf(warm.child.pid);
    assert(warmWorkersAfterEdit.length >= 1, "expected lazy Solid worker to spawn on live edit after warm boot");
  } finally {
    await warmPage.close();
    await warm.stop("SIGKILL");
  }

  await waitFor(() => warmWorkersAfterEdit.every((w) => !isAlive(w.pid)), 5_000, "Solid worker exit after parent SIGKILL");
  console.log(`ok  parent SIGKILL left zero orphan Solid worker processes (checked pids: ${warmWorkersAfterEdit.map((w) => w.pid).join(", ")})`);
} finally {
  await browser.close();
}

console.log("All SolidJS native E2E checks passed.");
