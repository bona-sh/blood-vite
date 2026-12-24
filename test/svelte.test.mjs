#!/usr/bin/env node
// End-to-end verification of Svelte 5 (`@sveltejs/vite-plugin-svelte`) with Blood's disk-cached
// on-demand Svelte compiler worker in headless Chromium:
//   1. Exact resolveConfig() parity against real installed `@sveltejs/vite-plugin-svelte` + `svelte@5`.
//   2. Cold boot renders Svelte 5 runes (`$state`, `$derived`), `<script lang="ts">`, scoped
//      `<style>`, `<style lang="scss">` (via Blood's native Sass), and `.svelte.ts` rune modules.
//   3. Counter clicks work; live `.svelte` edit (markup + scoped CSS) updates WITHOUT page reload;
//      external CSS HMR updates without reload.
//   4. Broken `.svelte` returns HTTP 500 + Vite error overlay and recovers on fix.
//   5. Graceful `SIGTERM` leaves 0 orphan worker processes.
//   6. Warm restart serves from `<cache_dir>/blood-svelte/` with ZERO Node processes spawned.
//   7. Hard `SIGKILL` after lazy worker spawn on live edit leaves 0 orphan worker processes.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { differences, program, startCommand, valuesOf } from "./native.mjs";
import { dependencies, hasNative, NATIVE_PACKAGE, repoRoot } from "./package.mjs";
import { launchBrowser } from "./templates/projects.mjs";

if (!hasNative) {
  console.log("skipping svelte native test: no native binary for this platform");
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

const cacheRoot = path.join(repoRoot, ".conformance/svelte-e2e");
const deps = dependencies();
const pkgJson = JSON.stringify(
  {
    name: "svelte-e2e",
    private: true,
    type: "module",
    devDependencies: {
      "@sveltejs/vite-plugin-svelte": "^7.3.3",
      svelte: "^5.62.0",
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
  "vite.config.ts": [
    "import { defineConfig } from 'vite'",
    "import { svelte } from '@sveltejs/vite-plugin-svelte'",
    "",
    "export default defineConfig({",
    "  plugins: [svelte()],",
    "})",
    "",
  ].join("\n"),
  "svelte.config.js": [
    "import { vitePreprocess } from '@sveltejs/vite-plugin-svelte'",
    "export default {",
    "  preprocess: vitePreprocess(),",
    "}",
    "",
  ].join("\n"),
  "index.html":
    '<!doctype html>\n<html><head><title>Svelte 5 E2E</title></head><body><div id="app"></div><script type="module" src="/src/main.ts"></script></body></html>\n',
  "src/app.css": "body { margin: 0; background-color: rgb(250, 250, 250); }\n",
  "src/main.ts": [
    "import { mount } from 'svelte'",
    "import './app.css'",
    "import App from './App.svelte'",
    "mount(App, { target: document.getElementById('app')! })",
    "",
  ].join("\n"),
  "src/lib/store.svelte.ts": [
    "export function createSharedCounter(initial: number = 0) {",
    "  let value: number = $state(initial)",
    "  return {",
    "    get value() { return value },",
    "    inc() { value += 1 },",
    "  }",
    "}",
    "",
  ].join("\n"),
  "src/lib/Counter.svelte": [
    '<script lang="ts">',
    "  import { createSharedCounter } from './store.svelte'",
    "  const counter = createSharedCounter(0)",
    "  let doubled: number = $derived(counter.value * 2)",
    "</script>",
    "",
    '<button type="button" class="counter" onclick={() => counter.inc()}>',
    "  Count is {counter.value} (x2={doubled})",
    "</button>",
    "",
    '<style lang="scss">',
    "  $accent: rgb(16, 185, 129);",
    "  .counter {",
    "    color: $accent;",
    "    padding: 8px;",
    "  }",
    "</style>",
    "",
  ].join("\n"),
  "src/App.svelte": [
    '<script lang="ts">',
    "  import Counter from './lib/Counter.svelte'",
    "  const title: string = 'Hello Svelte 5'",
    "</script>",
    "",
    "<main>",
    "  <h1>{title}</h1>",
    "  <Counter />",
    "</main>",
    "",
    "<style>",
    "  h1 {",
    "    color: rgb(220, 38, 38);",
    "    padding-top: 12px;",
    "  }",
    "</style>",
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

// ---- 1. Real Vite resolveConfig() parity ----
resetProject(true);
{
  const cleanEnv = { PATH: process.env.PATH, HOME: process.env.HOME, TMPDIR: process.env.TMPDIR };
  const printed = JSON.parse(
    execFileSync(nativeBin, [], {
      cwd: root,
      env: { ...cleanEnv, BLOOD_VITE_ENGINE: "print", BLOOD_VITE_PACKAGE: path.join(root, "node_modules/vite") },
      encoding: "utf8",
      timeout: 20_000,
    }),
  );
  assert(printed.engine === "native", `expected native engine for real svelte project, got ${JSON.stringify(printed)}`);
  const viteMod = await import(pathToFileURL(path.join(root, "node_modules/vite/dist/node/index.js")).href);
  const prevCwd = process.cwd();
  const prevEnv = { ...process.env };
  for (const k of Object.keys(process.env)) delete process.env[k];
  Object.assign(process.env, cleanEnv);
  process.chdir(root);
  let theirs;
  try {
    theirs = await valuesOf(viteMod, {});
  } finally {
    process.chdir(prevCwd);
    for (const k of Object.keys(process.env)) delete process.env[k];
    Object.assign(process.env, prevEnv);
  }
  const diffs = differences(printed.config, theirs);
  assert(diffs.length === 0, `resolveConfig mismatch vs real Vite:\n  ${diffs.join("\n  ")}`);
  console.log("ok  resolveConfig() matches real Vite + @sveltejs/vite-plugin-svelte 100%");
}

const browser = await launchBrowser();
try {
  // ---- 2. Cold boot ----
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
    await page.waitForSelector("button.counter", { timeout: 15_000 });

    const initial = await page.evaluate(() => {
      const h = document.querySelector("h1");
      const b = document.querySelector("button.counter");
      return {
        heading: h.textContent.trim(),
        hColor: getComputedStyle(h).color,
        hPad: getComputedStyle(h).paddingTop,
        btnText: b.textContent.trim(),
        btnColor: getComputedStyle(b).color,
        bodyBg: getComputedStyle(document.body).backgroundColor,
      };
    });
    assert(initial.heading === "Hello Svelte 5", `unexpected heading: ${initial.heading}`);
    assert(initial.hColor === "rgb(220, 38, 38)", `expected scoped <style> color rgb(220, 38, 38), got ${initial.hColor}`);
    assert(initial.hPad === "12px", `expected scoped <style> paddingTop 12px, got ${initial.hPad}`);
    assert(initial.btnText === "Count is 0 (x2=0)", `unexpected counter text: ${initial.btnText}`);
    assert(initial.btnColor === "rgb(16, 185, 129)", `expected <style lang="scss"> color rgb(16, 185, 129), got ${initial.btnColor}`);
    assert(initial.bodyBg === "rgb(250, 250, 250)", `expected app.css background, got ${initial.bodyBg}`);
    assert(pageErrors.length === 0, `unexpected page errors: ${pageErrors.join("; ")}`);

    // Counter clicks work (Svelte 5 runes + .svelte.ts shared rune store)
    await page.click("button.counter");
    await page.click("button.counter");
    const afterClick = (await page.textContent("button.counter")).trim();
    assert(afterClick === "Count is 2 (x2=4)", `expected Count is 2 (x2=4), got ${afterClick}`);

    // Confirm native engine served (no fallback to Node Vite server) & zero worker ports
    const coldEvents = cold.events();
    assert(coldEvents[0]?.event === "listen" && coldEvents[0]?.engine === "native", `expected native listen, got ${JSON.stringify(coldEvents)}`);
    assert(!coldEvents.some((e) => e.event === "fallback"), `unexpected fallback: ${JSON.stringify(coldEvents)}`);
    const whoCold = cold.who({ allowSvelteWorker: true });
    assert(whoCold.node === null && !whoCold.wrong, `expected native server with svelte worker, got ${JSON.stringify(whoCold)}`);

    // Confirm disk cache was written under <cache_dir>/blood-svelte/
    const cacheDir = path.join(root, "node_modules/.vite/blood-svelte");
    assert(
      fs.existsSync(cacheDir) && fs.readdirSync(cacheDir).some((f) => f.endsWith(".meta.json")),
      `expected disk cache under ${cacheDir}`,
    );
    console.log("ok  cold boot rendered Svelte 5 runes, <script lang=\"ts\">, scoped CSS, <style lang=\"scss\">, and .svelte.ts");

    // ---- 3. Live .svelte edit (markup + scoped <style>) updates WITHOUT reload ----
    const loadsBeforeEdit = loads;
    const appFile = path.join(root, "src/App.svelte");
    fs.writeFileSync(
      appFile,
      fs.readFileSync(appFile, "utf8")
        .replace("Hello Svelte 5", "Updated Svelte 5")
        .replace("rgb(220, 38, 38)", "rgb(37, 99, 235)"),
    );

    await waitFor(
      async () => {
        const s = await page.evaluate(() => {
          const h = document.querySelector("h1");
          return h ? { text: h.textContent.trim(), color: getComputedStyle(h).color } : null;
        });
        return s && s.text === "Updated Svelte 5" && s.color === "rgb(37, 99, 235)" ? s : null;
      },
      15_000,
      "Svelte component + scoped CSS HMR update",
    );
    assert(loads === loadsBeforeEdit, `expected zero page reloads on .svelte edit, loads went ${loadsBeforeEdit} -> ${loads}`);

    // External CSS HMR updates without reload
    const cssFile = path.join(root, "src/app.css");
    fs.writeFileSync(cssFile, "body { margin: 0; background-color: rgb(224, 242, 254); }\n");
    await waitFor(
      async () => (await page.evaluate(() => getComputedStyle(document.body).backgroundColor)) === "rgb(224, 242, 254)",
      15_000,
      "app.css HMR update",
    );
    assert(loads === loadsBeforeEdit, `expected zero page reloads on app.css edit, loads went ${loadsBeforeEdit} -> ${loads}`);
    console.log("ok  live .svelte + scoped CSS + app.css HMR updated without page reload");

    // ---- 4. Broken .svelte -> HTTP 500 + Vite error overlay, then recover on fix ----
    fs.writeFileSync(
      appFile,
      fs.readFileSync(appFile, "utf8").replace("import Counter from", "import Counter form"),
    );
    await waitFor(
      () => page.evaluate(() => !!document.querySelector("vite-error-overlay")),
      15_000,
      "vite-error-overlay on broken .svelte",
    );
    const overlayText = await page.evaluate(() => document.querySelector("vite-error-overlay")?.shadowRoot?.textContent ?? "");
    assert(overlayText.includes("App.svelte"), `expected overlay to mention App.svelte, got: ${overlayText.slice(0, 120)}`);
    const errRes = await fetch(`${cold.origin}/src/App.svelte`);
    assert(errRes.status === 500, `expected HTTP 500 on broken .svelte, got ${errRes.status}`);

    // Recover on fix
    await sleep(300);
    fs.writeFileSync(
      appFile,
      fs.readFileSync(appFile, "utf8")
        .replace("import Counter form", "import Counter from")
        .replace("Updated Svelte 5", "Recovered Svelte 5"),
    );
    await waitFor(
      () => page.evaluate(() => !document.querySelector("vite-error-overlay") && document.querySelector("h1")?.textContent?.trim() === "Recovered Svelte 5"),
      15_000,
      "recovery after fixing broken .svelte",
    );
    const okRes = await fetch(`${cold.origin}/src/App.svelte`);
    assert(okRes.status === 200, `expected HTTP 200 after fixing .svelte, got ${okRes.status}`);
    console.log("ok  broken .svelte returned 500 + error overlay and recovered on fix");

    // Capture worker PIDs before shutting down
    coldWorkers = childPidsOf(cold.child.pid);
    assert(coldWorkers.length >= 1, "expected on-demand Svelte worker process to be running after cold compile");
  } finally {
    await page.close();
    await cold.stop("SIGTERM");
  }

  // ---- 5. Zero orphan worker processes after graceful SIGTERM ----
  await waitFor(() => coldWorkers.every((w) => !isAlive(w.pid)), 5_000, "Svelte worker exit after SIGTERM");
  console.log(`ok  graceful SIGTERM left zero orphan Svelte worker processes (checked pids: ${coldWorkers.map((w) => w.pid).join(", ")})`);

  // ---- 6. Warm restart serves from disk cache with ZERO Node processes ----
  const warm = await startCommand(command, root, {
    args: ["--port", "5441", "--strictPort"],
    native: nativeBin,
  });
  const warmPage = await browser.newPage();
  let warmWorkersAfterEdit = [];
  try {
    await warmPage.goto(warm.url);
    await warmPage.waitForSelector("h1", { timeout: 15_000 });
    await warmPage.waitForSelector("button.counter", { timeout: 15_000 });
    const warmState = await warmPage.evaluate(() => {
      const h = document.querySelector("h1");
      const b = document.querySelector("button.counter");
      return {
        heading: h.textContent.trim(),
        hColor: getComputedStyle(h).color,
        btnColor: getComputedStyle(b).color,
        bodyBg: getComputedStyle(document.body).backgroundColor,
      };
    });
    assert(warmState.heading === "Recovered Svelte 5", `expected warm heading 'Recovered Svelte 5', got ${warmState.heading}`);
    assert(warmState.hColor === "rgb(37, 99, 235)", `expected warm scoped CSS color, got ${warmState.hColor}`);
    assert(warmState.btnColor === "rgb(16, 185, 129)", `expected warm SCSS color, got ${warmState.btnColor}`);
    assert(warmState.bodyBg === "rgb(224, 242, 254)", `expected warm app.css background, got ${warmState.bodyBg}`);

    const info = program(warm.child.pid, warm.port);
    assert(info.started.length === 0, `warm boot MUST spawn ZERO child/Node processes, found: ${info.started.join(", ")}`);
    const whoWarm = warm.who();
    assert(whoWarm.node === null && !whoWarm.wrong, `expected pure native zero-Node warm boot, got ${JSON.stringify(whoWarm)}`);
    console.log("ok  warm restart served Svelte 5 app from disk cache with ZERO Node processes");

    // ---- 6b. Security: `?svelte&type=style&lang.css` MUST NOT bypass server.fs.strict / .. traversal ----
    const outsideDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "bv-svelte-secret-")));
    const outsideSvelte = path.join(outsideDir, "outside-secret.svelte");
    const outsideJson = path.join(outsideDir, "outside-secret.json");
    fs.writeFileSync(outsideSvelte, "<style>.x { content: 'SUPER_SECRET_CSS_67890'; }</style>\n");
    fs.writeFileSync(outsideJson, '{"secret":"SUPER_SECRET_LEAK_12345"}\n');
    const rawGet = (reqPath) =>
      new Promise((resolve, reject) => {
        const req = http.request(
          { host: "localhost", port: warm.port, method: "GET", path: reqPath, headers: { Host: `localhost:${warm.port}`, Accept: "text/css" } },
          (res) => {
            let body = "";
            res.setEncoding("utf8");
            res.on("data", (c) => (body += c));
            res.on("end", () => resolve({ status: res.statusCode, body }));
          },
        );
        req.on("error", reject);
        req.end();
      });
    try {
      const relSvelte = path.relative(path.join(root, "src"), outsideSvelte).replaceAll("\\", "/");
      const relJson = path.relative(path.join(root, "src"), outsideJson).replaceAll("\\", "/");
      for (const reqPath of [
        `/src/${relSvelte}?svelte&type=style&lang.css`,
        `/src/${relJson}?svelte&type=style&lang.css`,
        `/@fs${root}/src/${relSvelte}?svelte&type=style&lang.css`,
        `/@fs${outsideSvelte}?svelte&type=style&lang.css`,
      ]) {
        const { status, body } = await rawGet(reqPath);
        assert(status === 403 || status === 404, `expected 403/404 for ${reqPath}, got ${status}`);
        assert(!body.includes("SUPER_SECRET"), `secret leaked in response for ${reqPath}`);
      }
    } finally {
      fs.rmSync(outsideDir, { recursive: true, force: true });
    }
    console.log("ok  Svelte virtual style resolver blocks ../ and non-.svelte server.fs.strict traversal");

    // ---- 7. On-demand spawn on live edit after warm boot + SIGKILL leaves zero orphans ----
    const appFile = path.join(root, "src/App.svelte");
    fs.writeFileSync(appFile, fs.readFileSync(appFile, "utf8").replace("Recovered Svelte 5", "Live After Warm"));
    await waitFor(
      async () => (await warmPage.evaluate(() => document.querySelector("h1")?.textContent?.trim())) === "Live After Warm",
      15_000,
      "live .svelte update after warm boot",
    );
    warmWorkersAfterEdit = childPidsOf(warm.child.pid);
    assert(warmWorkersAfterEdit.length >= 1, "expected lazy Svelte worker to spawn on live edit");
  } finally {
    await warmPage.close();
    await warm.stop("SIGKILL");
  }

  await waitFor(() => warmWorkersAfterEdit.every((w) => !isAlive(w.pid)), 5_000, "Svelte worker exit after parent SIGKILL");
  console.log(`ok  parent SIGKILL left zero orphan Svelte worker processes (checked pids: ${warmWorkersAfterEdit.map((w) => w.pid).join(", ")})`);
} finally {
  await browser.close();
}

console.log("All Svelte 5 E2E checks passed.");
