#!/usr/bin/env node
// End-to-end verification of 100% native Sass/SCSS compilation in Blood (`.scss`, `_vars.scss`
// partial, `.module.scss`, `.sass` indented syntax) in headless Chromium with ZERO Node processes:
//   1. Cold boot renders React + `.scss` (using `_vars.scss`) + `.module.scss` + `.sass` natively
//      with ZERO Node child processes and no `sass` npm package installed.
//   2. Live edit of `_vars.scss` updates computed color in Chromium WITHOUT page reload while
//      preserving React useState counter state.
//   3. Live edit of `.module.scss` updates scoped styles without reload while preserving state.
//   4. Broken `.scss` returns HTTP 500 + Vite error overlay and recovers cleanly on fix.
//   5. Recursive Sass mixin returns HTTP 500 without crashing the native dev server (OJ trap #53).
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { program, startCommand } from "./native.mjs";
import { dependencies, hasNative, NATIVE_PACKAGE, repoRoot } from "./package.mjs";
import { launchBrowser } from "./templates/projects.mjs";

if (!hasNative) {
  console.log("skipping sass native test: no native binary for this platform");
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
    await sleep(100);
  }
  throw new Error(`Timed out waiting for ${label}${lastErr ? `: ${lastErr.message}` : ""}`);
}

const cacheRoot = path.join(repoRoot, ".conformance/sass-e2e");
const deps = dependencies();
const pkgJson = JSON.stringify(
  {
    name: "sass-e2e",
    private: true,
    type: "module",
    dependencies: {
      react: "19.3.1",
      "react-dom": "19.3.1",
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
  "vite.config.ts": [
    "import { defineConfig } from 'vite'",
    "import react from '@vitejs/plugin-react'",
    "",
    "export default defineConfig({",
    "  plugins: [react()],",
    "})",
    "",
  ].join("\n"),
  "index.html":
    '<!doctype html>\n<html><body><div id="root"></div><script type="module" src="/src/main.tsx"></script></body></html>\n',
  "src/main.tsx": [
    "import './app.scss'",
    "import './indented.sass'",
    "import { createRoot } from 'react-dom/client'",
    "import App from './App'",
    "createRoot(document.getElementById('root')!).render(<App />)",
    "",
  ].join("\n"),
  "src/_vars.scss": "$primary: rgb(220, 38, 38);\n$pad: 14px;\n",
  "src/app.scss": [
    "@use './vars';",
    ".heading {",
    "  color: vars.$primary;",
    "  padding-top: vars.$pad;",
    "}",
    "",
  ].join("\n"),
  "src/indented.sass": [
    "@use './vars'",
    ".badge",
    "  border-left: 4px solid vars.$primary",
    "",
  ].join("\n"),
  "src/Card.module.scss": [
    "@use './vars';",
    ".card {",
    "  background-color: rgb(30, 41, 59);",
    "  .accent { color: vars.$primary; }",
    "}",
    "",
  ].join("\n"),
  "src/recursive.scss": "@mixin boom { @include boom; }\n.x { @include boom; }\n",
  "src/App.tsx": [
    "import { useState } from 'react'",
    "import styles from './Card.module.scss'",
    "export default function App() {",
    "  const [count, setCount] = useState(0)",
    "  return (",
    "    <div className={styles.card}>",
    "      <h1 className=\"heading\">Sass Native</h1>",
    "      <span className={`badge ${styles.accent}`}>accent</span>",
    "      <button onClick={() => setCount((c) => c + 1)}>count {count}</button>",
    "    </div>",
    "  )",
    "}",
    "",
  ].join("\n"),
};

for (const [rel, content] of Object.entries(INITIAL_FILES)) {
  const abs = path.join(root, rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, content);
}
fs.rmSync(path.join(root, "node_modules/.vite"), { recursive: true, force: true });

const browser = await launchBrowser();
try {
  const server = await startCommand(command, root, {
    args: ["--port", "5440", "--strictPort"],
    native: nativeBin,
  });

  const page = await browser.newPage();
  let loads = 0;
  const pageErrors = [];
  page.on("load", () => loads++);
  page.on("pageerror", (e) => pageErrors.push(e.message));

  try {
    // ---- 1. Cold boot renders .scss + _vars.scss + .module.scss + .sass natively ----
    await page.goto(server.url);
    await page.waitForSelector("h1.heading", { timeout: 15_000 });

    const initial = await page.evaluate(() => {
      const h1 = document.querySelector("h1.heading");
      const card = h1.parentElement;
      const badge = document.querySelector(".badge");
      return {
        h1Color: getComputedStyle(h1).color,
        h1Pad: getComputedStyle(h1).paddingTop,
        cardBg: getComputedStyle(card).backgroundColor,
        cardClass: card.className,
        badgeBorder: getComputedStyle(badge).borderLeftColor,
        badgeColor: getComputedStyle(badge).color,
      };
    });

    assert(initial.h1Color === "rgb(220, 38, 38)", `expected initial h1 color rgb(220, 38, 38), got ${initial.h1Color}`);
    assert(initial.h1Pad === "14px", `expected initial h1 paddingTop 14px, got ${initial.h1Pad}`);
    assert(initial.cardBg === "rgb(30, 41, 59)", `expected .module.scss card bg rgb(30, 41, 59), got ${initial.cardBg}`);
    assert(initial.cardClass.includes("_card_"), `expected scoped .module.scss class name, got ${initial.cardClass}`);
    assert(initial.badgeBorder === "rgb(220, 38, 38)", `expected .sass indented border color rgb(220, 38, 38), got ${initial.badgeBorder}`);
    assert(initial.badgeColor === "rgb(220, 38, 38)", `expected .module.scss nested accent color rgb(220, 38, 38), got ${initial.badgeColor}`);
    assert(pageErrors.length === 0, `unexpected page errors: ${pageErrors.join("; ")}`);

    // Verify 100% native with ZERO Node processes
    const info1 = program(server.child.pid, server.port);
    assert(info1.started.length === 0, `expected ZERO child/Node processes, found: ${info1.started.join(", ")}`);
    const who1 = server.who();
    assert(who1.node === null && !who1.wrong, `expected pure native engine, got ${JSON.stringify(who1)}`);
    console.log("ok  initial React + .scss + _vars.scss + .module.scss + .sass rendered natively (0 Node processes)");

    // ---- 2. Edit _vars.scss -> live computed color update WITHOUT reload, keeping React state ----
    await page.click("button");
    await page.click("button");
    const countBefore = await page.textContent("button");
    assert(countBefore === "count 2", `expected count 2 before edit, got ${countBefore}`);
    const loadsBefore = loads;

    const varsFile = path.join(root, "src/_vars.scss");
    fs.writeFileSync(varsFile, "$primary: rgb(22, 163, 74);\n$pad: 20px;\n");

    const updated = await waitFor(
      async () => {
        const s = await page.evaluate(() => {
          const h1 = document.querySelector("h1.heading");
          const badge = document.querySelector(".badge");
          const btn = document.querySelector("button");
          if (!h1 || !badge || !btn) return null;
          return {
            h1Color: getComputedStyle(h1).color,
            h1Pad: getComputedStyle(h1).paddingTop,
            badgeBorder: getComputedStyle(badge).borderLeftColor,
            badgeColor: getComputedStyle(badge).color,
            btn: btn.textContent,
          };
        });
        return s &&
          s.h1Color === "rgb(22, 163, 74)" &&
          s.h1Pad === "20px" &&
          s.badgeBorder === "rgb(22, 163, 74)" &&
          s.badgeColor === "rgb(22, 163, 74)"
          ? s
          : null;
      },
      15_000,
      "_vars.scss partial HMR update across .scss, .sass, and .module.scss",
    );
    assert(loads === loadsBefore, `expected ZERO page reloads on _vars.scss edit, loads went ${loadsBefore} -> ${loads}`);
    assert(updated.btn === "count 2", `expected React state preserved (count 2), got ${updated.btn}`);
    console.log("ok  editing _vars.scss updated .scss/.sass/.module.scss live without reload while keeping React state");

    // ---- 3. Edit Card.module.scss directly -> updates without reload while keeping React state ----
    const modFile = path.join(root, "src/Card.module.scss");
    fs.writeFileSync(modFile, fs.readFileSync(modFile, "utf8").replace("rgb(30, 41, 59)", "rgb(15, 118, 110)"));
    await waitFor(
      async () => {
        const bg = await page.evaluate(() => getComputedStyle(document.querySelector("h1.heading").parentElement).backgroundColor);
        return bg === "rgb(15, 118, 110)";
      },
      15_000,
      "Card.module.scss HMR update",
    );
    assert(loads === loadsBefore, `expected ZERO page reloads on .module.scss edit, loads went ${loadsBefore} -> ${loads}`);
    assert((await page.textContent("button")) === "count 2", "expected React state still count 2 after .module.scss edit");
    console.log("ok  editing Card.module.scss updated scoped styles live without reload while keeping React state");

    // ---- 4. Broken .scss -> HTTP 500 + Vite error overlay, then recovers on fix ----
    const appScss = path.join(root, "src/app.scss");
    fs.writeFileSync(appScss, "@use './vars';\n.heading {\n  color: $nonexistent-var;\n}\n");

    await waitFor(
      () => page.evaluate(() => !!document.querySelector("vite-error-overlay")),
      15_000,
      "vite-error-overlay on broken .scss",
    );
    const brokenRes = await fetch(`${server.origin}/src/app.scss`);
    assert(brokenRes.status === 500, `expected HTTP 500 on broken .scss, got ${brokenRes.status}`);

    // Fix .scss -> overlay clears and 200 returns
    fs.writeFileSync(appScss, INITIAL_FILES["src/app.scss"]);
    await waitFor(
      () => page.evaluate(() => !document.querySelector("vite-error-overlay")),
      15_000,
      "vite-error-overlay to clear after fixing .scss",
    );
    const fixedRes = await fetch(`${server.origin}/src/app.scss`);
    assert(fixedRes.status === 200, `expected HTTP 200 after fixing .scss, got ${fixedRes.status}`);
    console.log("ok  broken .scss returned HTTP 500 + Vite error overlay and recovered cleanly on fix");

    // ---- 5. Recursive Sass mixin -> HTTP 500 without crashing server (OJ trap #53) ----
    const recRes = await fetch(`${server.origin}/src/recursive.scss`);
    assert(recRes.status === 500, `expected HTTP 500 on recursive Sass mixin, got ${recRes.status}`);
    const healthRes = await fetch(`${server.origin}/src/app.scss`);
    assert(healthRes.status === 200, `expected server to remain healthy (200) after recursive Sass mixin, got ${healthRes.status}`);
    console.log("ok  recursive Sass mixin returned HTTP 500 without crashing server (OJ trap #53)");

    // Final check: STILL zero Node processes throughout entire session
    const infoFinal = program(server.child.pid, server.port);
    assert(infoFinal.started.length === 0, `expected ZERO child/Node processes at end, found: ${infoFinal.started.join(", ")}`);
    const whoFinal = server.who();
    assert(whoFinal.node === null && !whoFinal.wrong, `expected pure native throughout, got ${JSON.stringify(whoFinal)}`);
  } finally {
    await page.close();
    await server.stop("SIGTERM");
  }
} finally {
  await browser.close();
}

console.log("All native Sass/SCSS E2E checks passed (0 Node processes).");
