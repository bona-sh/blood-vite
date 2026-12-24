#!/usr/bin/env node
// End-to-end verification of native Vue 3 SFC (`.vue`, `@vitejs/plugin-vue`) with Blood's
// disk-cached lazy persistent SFC worker in headless Chromium:
//   1. Cold boot compiles `.vue` (<script setup lang="ts">, <template>, <style scoped>,
//      <style scoped lang="scss">, <style module>), renders app & computed styles, 0 worker ports.
//   2. Counter clicks work; live <template> edit updates WITHOUT page reload keeping counter state.
//   3. Live <style scoped> and <style scoped lang="scss"> edits update CSS live without reload,
//      keeping counter state.
//   4. Broken `.vue` returns HTTP 500 + Vite error overlay and recovers cleanly on fix.
//   5. Graceful SIGTERM leaves ZERO orphan worker processes.
//   6. Warm restart serves from disk cache with ZERO Node processes spawned.
//   7. Live edit after warm boot spawns lazy worker on demand; parent SIGKILL leaves ZERO orphans.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { program, startCommand } from "./native.mjs";
import { dependencies, hasNative, NATIVE_PACKAGE, repoRoot } from "./package.mjs";
import { launchBrowser } from "./templates/projects.mjs";

if (!hasNative) {
  console.log("skipping vue native test: no native binary for this platform");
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

function listeningPortsOf(pid) {
  try {
    return execFileSync("lsof", ["-nP", "-a", "-p", String(pid), "-iTCP", "-sTCP:LISTEN"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    return "";
  }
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

const cacheRoot = path.join(repoRoot, ".conformance/vue-e2e");
const deps = dependencies();
const pkgJson = JSON.stringify(
  {
    name: "vue-e2e",
    private: true,
    type: "module",
    dependencies: {
      vue: "^3.5.0",
    },
    devDependencies: {
      "@vitejs/plugin-vue": "^6.1.0",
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
    "import vue from '@vitejs/plugin-vue'",
    "",
    "export default defineConfig({",
    "  plugins: [vue()],",
    "})",
    "",
  ].join("\n"),
  "index.html":
    '<!doctype html>\n<html><body><div id="app"></div><script type="module" src="/src/main.ts"></script></body></html>\n',
  "src/main.ts": [
    "import { createApp } from 'vue'",
    "import App from './App.vue'",
    "createApp(App).mount('#app')",
    "",
  ].join("\n"),
  "src/App.vue": [
    '<script setup lang="ts">',
    "import { ref } from 'vue'",
    "const count = ref<number>(0)",
    "const label: string = 'hello vue'",
    "</script>",
    "",
    "<template>",
    '  <main class="wrap">',
    '    <h1 class="title">{{ label }}</h1>',
    '    <p class="scss-note">sass styled</p>',
    '    <span :class="$style.badge">css module</span>',
    '    <button type="button" class="counter" @click="count++">count {{ count }}</button>',
    "  </main>",
    "</template>",
    "",
    "<style scoped>",
    ".title {",
    "  color: rgb(220, 38, 38);",
    "}",
    "</style>",
    "",
    '<style scoped lang="scss">',
    "$accent: rgb(16, 185, 129);",
    ".scss-note {",
    "  color: $accent;",
    "}",
    "</style>",
    "",
    "<style module>",
    ".badge {",
    "  background-color: rgb(59, 130, 246);",
    "}",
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

const browser = await launchBrowser();
try {
  // ---- 1. Cold boot ----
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
    await page.waitForSelector("h1.title", { timeout: 15_000 });

    const initial = await page.evaluate(() => {
      const h = document.querySelector("h1.title");
      const p = document.querySelector("p.scss-note");
      const span = document.querySelector("span");
      const btn = document.querySelector("button.counter");
      return {
        text: h.textContent,
        titleColor: getComputedStyle(h).color,
        hasScopeAttr: [...h.attributes].some((a) => a.name.startsWith("data-v-")),
        scssColor: getComputedStyle(p).color,
        badgeBg: getComputedStyle(span).backgroundColor,
        badgeClass: span.className,
        btnText: btn.textContent,
      };
    });
    assert(initial.text === "hello vue", `expected 'hello vue', got ${initial.text}`);
    assert(initial.titleColor === "rgb(220, 38, 38)", `expected scoped red, got ${initial.titleColor}`);
    assert(initial.hasScopeAttr, "expected data-v-* scope attribute on h1");
    assert(initial.scssColor === "rgb(16, 185, 129)", `expected scoped scss green, got ${initial.scssColor}`);
    assert(initial.badgeBg === "rgb(59, 130, 246)", `expected css module blue bg, got ${initial.badgeBg}`);
    assert(initial.badgeClass && initial.badgeClass !== "badge", `expected hashed CSS module class, got ${initial.badgeClass}`);
    assert(initial.btnText === "count 0", `expected count 0, got ${initial.btnText}`);
    assert(pageErrors.length === 0, `unexpected page errors: ${pageErrors.join("; ")}`);

    // Confirm pure native engine (no fallback to Node Vite) and disk cache written.
    const coldEvents = cold.events();
    assert(coldEvents[0]?.event === "listen" && coldEvents[0]?.engine === "native", `expected native listen, got ${JSON.stringify(coldEvents)}`);
    assert(!coldEvents.some((e) => e.event === "fallback"), `unexpected fallback: ${JSON.stringify(coldEvents)}`);
    const coldWho = cold.who({ allowVueWorker: true });
    assert(coldWho.node === null && !coldWho.wrong, `expected native + vue-worker only, got ${JSON.stringify(coldWho)}`);

    const cacheDir = path.join(root, "node_modules/.vite/blood-vue");
    assert(
      fs.existsSync(cacheDir) && fs.readdirSync(cacheDir).some((f) => f.endsWith(".json")),
      `expected disk cache under ${cacheDir}`,
    );

    coldWorkers = childPidsOf(cold.child.pid);
    assert(coldWorkers.length >= 1, "expected lazy Vue SFC worker process to be running after cold compile");
    for (const w of coldWorkers) {
      assert(listeningPortsOf(w.pid) === "", `Vue worker pid ${w.pid} must open 0 TCP ports`);
    }

    // ---- 2. Counter clicks + live <template> edit keeping counter state with 0 reloads ----
    await page.click("button.counter");
    await page.click("button.counter");
    assert((await page.textContent("button.counter")) === "count 2", "expected count 2 before template edit");
    const loadsBeforeEdit = loads;

    const appFile = path.join(root, "src/App.vue");
    fs.writeFileSync(
      appFile,
      fs.readFileSync(appFile, "utf8").replace("{{ label }}", "{{ label }} updated"),
    );

    const afterTemplate = await waitFor(
      async () => {
        const s = await page.evaluate(() => ({
          text: document.querySelector("h1.title")?.textContent,
          btn: document.querySelector("button.counter")?.textContent,
        }));
        return s.text === "hello vue updated" ? s : null;
      },
      15_000,
      "template HMR update",
    );
    assert(loads === loadsBeforeEdit, `expected 0 reloads on template edit, loads went ${loadsBeforeEdit} -> ${loads}`);
    assert(afterTemplate.btn === "count 2", `expected counter state preserved (count 2), got ${afterTemplate.btn}`);
    console.log("ok  cold boot + counter + live <template> HMR preserved state with 0 reloads");

    // ---- 3. Live <style scoped> & <style scoped lang="scss"> edits without reload ----
    fs.writeFileSync(
      appFile,
      fs.readFileSync(appFile, "utf8").replace("rgb(220, 38, 38)", "rgb(147, 51, 234)"),
    );
    const afterScopedStyle = await waitFor(
      async () => {
        const s = await page.evaluate(() => ({
          color: getComputedStyle(document.querySelector("h1.title")).color,
          btn: document.querySelector("button.counter")?.textContent,
        }));
        return s.color === "rgb(147, 51, 234)" ? s : null;
      },
      15_000,
      "scoped CSS HMR update",
    );
    assert(loads === loadsBeforeEdit, `expected 0 reloads on scoped style edit, loads went ${loadsBeforeEdit} -> ${loads}`);
    assert(afterScopedStyle.btn === "count 2", `expected counter preserved after style edit, got ${afterScopedStyle.btn}`);

    fs.writeFileSync(
      appFile,
      fs.readFileSync(appFile, "utf8").replace("rgb(16, 185, 129)", "rgb(245, 158, 11)"),
    );
    await waitFor(
      async () => (await page.evaluate(() => getComputedStyle(document.querySelector("p.scss-note")).color)) === "rgb(245, 158, 11)",
      15_000,
      "scoped SCSS HMR update",
    );
    assert(loads === loadsBeforeEdit, `expected 0 reloads on scoped SCSS edit`);
    console.log("ok  <style scoped> and <style scoped lang=\"scss\"> HMR updated live without reload");

    // ---- 4. Broken .vue returns HTTP 500 + Vite error overlay and recovers on fix ----
    const goodSource = fs.readFileSync(appFile, "utf8");
    fs.writeFileSync(appFile, goodSource.replace("import { ref } from 'vue'", "import { ref } form 'vue'"));

    await waitFor(
      () => page.evaluate(() => !!document.querySelector("vite-error-overlay")),
      15_000,
      "vite-error-overlay on broken .vue",
    );
    const errRes = await fetch(`${cold.origin}/src/App.vue`);
    assert(errRes.status === 500, `expected HTTP 500 on broken .vue, got ${errRes.status}`);

    // Recover on fix (also update template text so we observe fresh render)
    const recoveredSource = goodSource.replace("hello vue updated", "hello vue recovered");
    // Wait briefly as real users do before saving the fix
    await sleep(300);
    fs.writeFileSync(appFile, recoveredSource.replace("{{ label }} updated", "{{ label }} recovered"));

    await waitFor(
      () => page.evaluate(() => !document.querySelector("vite-error-overlay") && document.querySelector("h1.title")?.textContent === "hello vue recovered"),
      15_000,
      "error overlay to clear and recovered template to render",
    );
    const fixedRes = await fetch(`${cold.origin}/src/App.vue`);
    assert(fixedRes.status === 200, `expected HTTP 200 after fixing .vue, got ${fixedRes.status}`);
    console.log("ok  broken .vue returned 500 + Vite error overlay and recovered on fix");
  } finally {
    await page.close();
    await cold.stop("SIGTERM");
  }

  // ---- 5. Graceful SIGTERM leaves 0 orphan worker processes ----
  await waitFor(() => coldWorkers.every((w) => !isAlive(w.pid)), 5_000, "Vue worker exit after SIGTERM");
  console.log(`ok  SIGTERM left 0 orphan Vue worker processes (checked pids: ${coldWorkers.map((w) => w.pid).join(", ")})`);

  // ---- 6. Warm restart serves from disk cache with ZERO Node processes ----
  const warm = await startCommand(command, root, {
    args: ["--port", "5441", "--strictPort"],
    native: nativeBin,
  });
  const warmPage = await browser.newPage();
  let warmWorkersAfterEdit = [];
  try {
    await warmPage.goto(warm.url);
    await warmPage.waitForSelector("h1.title", { timeout: 15_000 });
    const warmState = await warmPage.evaluate(() => ({
      text: document.querySelector("h1.title")?.textContent,
      titleColor: getComputedStyle(document.querySelector("h1.title")).color,
      scssColor: getComputedStyle(document.querySelector("p.scss-note")).color,
      badgeBg: getComputedStyle(document.querySelector("span")).backgroundColor,
    }));
    assert(warmState.text === "hello vue recovered", `expected warm text 'hello vue recovered', got ${warmState.text}`);
    assert(warmState.titleColor === "rgb(147, 51, 234)", `expected warm scoped purple, got ${warmState.titleColor}`);
    assert(warmState.scssColor === "rgb(245, 158, 11)", `expected warm scoped scss amber, got ${warmState.scssColor}`);
    assert(warmState.badgeBg === "rgb(59, 130, 246)", `expected warm css module blue, got ${warmState.badgeBg}`);

    const info = program(warm.child.pid, warm.port);
    assert(info.started.length === 0, `warm boot MUST spawn ZERO child/Node processes, found: ${info.started.join(", ")}`);
    const who = warm.who();
    assert(who.node === null && !who.wrong, `expected pure native zero-Node warm boot, got ${JSON.stringify(who)}`);
    console.log("ok  warm restart served compiled Vue SFC + scoped CSS/SCSS from disk cache with ZERO Node processes");

    // ---- 7. Lazy worker spawn on live edit after warm boot + SIGKILL leaves 0 orphans ----
    const appFile = path.join(root, "src/App.vue");
    fs.writeFileSync(appFile, fs.readFileSync(appFile, "utf8").replace("{{ label }} recovered", "{{ label }} after warm"));
    await waitFor(
      async () => (await warmPage.textContent("h1.title")) === "hello vue after warm",
      15_000,
      "HMR update after warm boot",
    );
    warmWorkersAfterEdit = childPidsOf(warm.child.pid);
    assert(warmWorkersAfterEdit.length >= 1, "expected lazy Vue worker to spawn on live edit after warm boot");
  } finally {
    await warmPage.close();
    await warm.stop("SIGKILL");
  }

  await waitFor(() => warmWorkersAfterEdit.every((w) => !isAlive(w.pid)), 5_000, "Vue worker exit after parent SIGKILL");
  console.log(`ok  SIGKILL left 0 orphan Vue worker processes (checked pids: ${warmWorkersAfterEdit.map((w) => w.pid).join(", ")})`);
} finally {
  await browser.close();
}

console.log("All native Vue 3 SFC E2E checks passed.");
