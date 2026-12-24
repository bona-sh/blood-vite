#!/usr/bin/env node
// End-to-end verification of 100% native Preact + Prefresh (`@preact/preset-vite`) in headless
// Chromium with ZERO Node processes:
//   1. Cold boot serves Preact JSX + Prefresh natively (0 Node child processes).
//   2. Initial render + React-compat alias (`react` -> `preact/compat`) + counter click work.
//   3. Live TSX component edit updates DOM via Prefresh WITHOUT page reload while preserving
//      useState counter state.
//   4. Live CSS edit updates computed styles without page reload and preserves counter state.
//   5. Syntax error in TSX returns HTTP 500 + shows <vite-error-overlay>, and fixing it recovers
//      cleanly with zero Node processes throughout.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { startCommand } from "./native.mjs";
import { dependencies, hasNative, NATIVE_PACKAGE, repoRoot } from "./package.mjs";
import { launchBrowser } from "./templates/projects.mjs";

if (!hasNative) {
  console.log("skipping preact native test: no native binary for this platform");
  process.exit(0);
}

const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));
const assert = (cond, msg) => {
  if (!cond) throw new Error(`FAIL: ${msg}`);
};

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
    await sleep(75);
  }
  throw new Error(`Timed out waiting for ${label}${lastErr ? `: ${lastErr.message}` : ""}`);
}

const cacheRoot = path.join(repoRoot, ".conformance/preact-e2e");
const deps = dependencies();
const pkgJson = JSON.stringify(
  {
    name: "preact-e2e",
    private: true,
    type: "module",
    dependencies: {
      preact: "^11.3.0",
    },
    devDependencies: {
      "@preact/preset-vite": "^2.10.6",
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
    "import preact from '@preact/preset-vite'",
    "import { defineConfig } from 'vite'",
    "",
    "export default defineConfig({",
    "  plugins: [preact()],",
    "})",
    "",
  ].join("\n"),
  "index.html":
    '<!doctype html>\n<html><head><title>Preact E2E</title></head><body><div id="app"></div><script type="module" src="/src/main.tsx"></script></body></html>\n',
  "src/index.css": "body { margin: 0; font-family: sans-serif; }\n",
  "src/compat-badge.tsx": [
    "import { useMemo } from 'react'",
    "export function CompatBadge({ label }: { label: string }) {",
    "  const text = useMemo(() => `compat:${label}`, [label])",
    "  return <span data-testid=\"compat\">{text}</span>",
    "}",
    "",
  ].join("\n"),
  "src/main.tsx": [
    "import { render } from 'preact'",
    "import './index.css'",
    "import { App } from './app.tsx'",
    "",
    "render(<App />, document.getElementById('app')!)",
    "",
  ].join("\n"),
  "src/app.tsx": [
    "import { useState } from 'preact/hooks'",
    "import { CompatBadge } from './compat-badge.tsx'",
    "",
    "export function App() {",
    "  const [count, setCount] = useState(0)",
    "  return (",
    "    <main>",
    "      <h1>Hello Preact</h1>",
    "      <CompatBadge label=\"ok\" />",
    "      <button type=\"button\" class=\"counter\" onClick={() => setCount((c) => c + 1)}>",
    "        Count is {count}",
    "      </button>",
    "    </main>",
    "  )",
    "}",
    "",
  ].join("\n"),
};

function resetProject() {
  fs.rmSync(path.join(root, "src"), { recursive: true, force: true });
  fs.rmSync(path.join(root, "node_modules/.vite"), { recursive: true, force: true });
  for (const [rel, content] of Object.entries(INITIAL_FILES)) {
    const full = path.join(root, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content);
  }
}

resetProject();

const server = await startCommand(command, root, { args: ["--port", "0"], native: nativeBin });
const browser = await launchBrowser();
try {
  const assertNativeOnly = (phase) => {
    const w = server.who();
    assert(!w.node, `${phase}: fell back to Node because of ${w.node}`);
    assert(!w.wrong, `${phase}: ${w.wrong}`);
  };
  assertNativeOnly("startup");

  const context = await browser.newContext();
  const page = await context.newPage();
  const problems = [];
  page.on("console", (m) => m.type() === "error" && problems.push(`console error: ${m.text()}`));
  page.on("pageerror", (e) => problems.push(`page error: ${e.message}`));
  page.on("requestfailed", (r) => problems.push(`request failed: ${r.url()} ${r.failure()?.errorText}`));
  page.on("response", (r) => r.status() >= 400 && problems.push(`${r.status()} ${r.url()}`));

  await page.goto(server.url, { waitUntil: "networkidle" });
  await waitFor(async () => (await page.locator("h1").textContent()) === "Hello Preact", 10_000, "initial render");
  assert((await page.locator('[data-testid="compat"]').textContent()) === "compat:ok", "react -> preact/compat alias works");

  // 1. Counter works
  const counter = page.locator("button.counter");
  assert((await counter.textContent()).trim() === "Count is 0", "initial count is 0");
  await counter.click();
  await waitFor(async () => (await counter.textContent()).trim() === "Count is 1", 5_000, "count 1");
  await counter.click();
  await waitFor(async () => (await counter.textContent()).trim() === "Count is 2", 5_000, "count 2");
  assert(problems.length === 0, `unexpected errors on load/click: ${problems.join("; ")}`);
  assertNativeOnly("after load & click");
  console.log("ok   1. initial render, react->preact/compat alias, counter works (0 Node processes)");

  // 2. Live TSX component edit updates WITHOUT reload AND preserves counter state
  await page.evaluate(() => { window.__sameDocument = true; });
  const appPath = path.join(root, "src/app.tsx");
  fs.writeFileSync(appPath, INITIAL_FILES["src/app.tsx"].replace("Hello Preact", "Hello Prefresh"));
  await waitFor(async () => (await page.locator("h1").textContent()) === "Hello Prefresh", 10_000, "Prefresh DOM update");
  await sleep(300);
  assert(await page.evaluate(() => window.__sameDocument === true), "component edit reloaded the page");
  assert((await counter.textContent()).trim() === "Count is 2", `counter state lost: ${await counter.textContent()}`);
  await counter.click();
  await waitFor(async () => (await counter.textContent()).trim() === "Count is 3", 5_000, "count 3 after Prefresh");
  assert(problems.length === 0, `unexpected errors after Prefresh: ${problems.join("; ")}`);
  assertNativeOnly("after Prefresh edit");
  console.log("ok   2. Prefresh updates component without reload & preserves counter state (Count is 2 -> 3)");

  // 3. CSS HMR updates without reload and keeps counter state
  const cssPath = path.join(root, "src/index.css");
  fs.writeFileSync(cssPath, `${INITIAL_FILES["src/index.css"]}body { outline: 0 solid rgb(1, 2, 3); }\n`);
  await waitFor(
    async () => (await page.evaluate(() => getComputedStyle(document.body).outlineColor)) === "rgb(1, 2, 3)",
    10_000,
    "CSS HMR outline",
  );
  await sleep(200);
  assert(await page.evaluate(() => window.__sameDocument === true), "CSS edit reloaded the page");
  assert((await counter.textContent()).trim() === "Count is 3", `counter state lost after CSS HMR: ${await counter.textContent()}`);
  assert(problems.length === 0, `unexpected errors after CSS HMR: ${problems.join("; ")}`);
  assertNativeOnly("after CSS HMR");
  console.log("ok   3. CSS HMR updates without reload & keeps counter state");

  // 4. Syntax error shows 500 + overlay, and fixing recovers cleanly
  fs.writeFileSync(appPath, INITIAL_FILES["src/app.tsx"].replace("import { useState } from", "import { useState } form"));
  await waitFor(async () => (await page.locator("vite-error-overlay").count()) > 0, 10_000, "error overlay");
  const overlayText = await page.locator("vite-error-overlay").evaluate((el) => el.shadowRoot.textContent);
  assert(overlayText.includes("app.tsx"), `overlay did not mention app.tsx: ${overlayText.slice(0, 120)}`);
  const errRes = await fetch(new URL("/src/app.tsx", server.url));
  assert(errRes.status === 500, `expected HTTP 500 for broken TSX, got ${errRes.status}`);

  await sleep(300);
  fs.writeFileSync(appPath, INITIAL_FILES["src/app.tsx"].replace("Hello Preact", "Recovered Preact"));
  await waitFor(async () => (await page.locator("vite-error-overlay").count()) === 0, 10_000, "overlay close");
  await waitFor(async () => (await page.locator("h1").textContent()) === "Recovered Preact", 10_000, "recovered heading");
  await page.waitForLoadState("networkidle");
  await counter.click();
  await waitFor(async () => /Count is [1-9]/.test((await counter.textContent()).trim()), 5_000, "counter clickable after recovery");
  assertNativeOnly("after syntax error recovery");
  console.log("ok   4. broken TSX shows 500 + error overlay and recovers cleanly (0 Node processes)");

  await context.close();
} finally {
  await browser.close();
  await server.stop();
}
console.log("All native Preact + Prefresh E2E checks passed with 0 Node processes.");
