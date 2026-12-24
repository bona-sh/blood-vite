#!/usr/bin/env node
// End-to-end verification of native `blood-vite build` and native `blood-vite preview`
// (0 Node processes!) in headless Chromium.
//
//   node test/build-preview.test.mjs
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { stripVTControlCharacters } from "node:util";
import { installed } from "../native/fixtures/harness.mjs";
import { installAsVite, nativeProgram, VERSION } from "./package.mjs";
import { launchBrowser, VITE_VERSION } from "./templates/projects.mjs";

const program = nativeProgram();
const modules = installed("react-ts");
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "bv-build-preview-")));
const children = new Set();

function cleanup() {
  for (const c of children) {
    try { process.kill(-c.pid, "SIGKILL"); } catch {}
  }
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 3 });
}
process.on("exit", cleanup);
for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(sig, () => process.exit(130));

function runProc(cmd, args, { cwd, env = {}, until } = {}) {
  const child = spawn(cmd, args, {
    cwd,
    env: { ...process.env, NO_COLOR: "1", FORCE_COLOR: undefined, ...env },
    stdio: ["ignore", "pipe", "pipe"],
    detached: true,
  });
  children.add(child);
  const ended = new Promise((ok) => child.once("exit", ok));
  child.stop = () => {
    try { process.kill(-child.pid, "SIGTERM"); } catch {}
    setTimeout(() => { try { process.kill(-child.pid, "SIGKILL"); } catch {} }, 500).unref();
    children.delete(child);
    return ended;
  };
  return new Promise((ok, fail) => {
    let output = "";
    const timer = setTimeout(() => {
      child.stop();
      fail(new Error(`${cmd} ${args.join(" ")} timed out:\n${output}`));
    }, 30_000);
    const done = (code = null) => {
      clearTimeout(timer);
      ok({ child, code, output, url: /http:\/\/(?:localhost|127\.0\.0\.1):\d+\/\S*/.exec(output)?.[0] });
    };
    for (const s of [child.stdout, child.stderr]) {
      s.on("data", (d) => {
        output += stripVTControlCharacters(String(d));
        if (until?.test(output)) done();
      });
    }
    child.once("error", fail);
    child.once("close", (code) => { children.delete(child); done(code); });
  });
}

function comm(pid) {
  try { return path.basename(execFileSync("ps", ["-o", "comm=", "-p", String(pid)], { encoding: "utf8" }).trim()); } catch { return ""; }
}

function createReactProject(name, { base = "/", extraConfig = "" } = {}) {
  const dir = path.join(tmp, name);
  fs.mkdirSync(path.join(dir, "src/components"), { recursive: true });
  fs.mkdirSync(path.join(dir, "src/assets"), { recursive: true });
  fs.mkdirSync(path.join(dir, "public"), { recursive: true });
  fs.symlinkSync(modules, path.join(dir, "node_modules"), "dir");

  fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name, private: true, type: "module" }, null, 2));
  fs.writeFileSync(path.join(dir, ".env.production"), "VITE_TITLE=Native Prod App\nVITE_API=https://prod.example.com\n");
  fs.writeFileSync(path.join(dir, "public/favicon.svg"), '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><circle cx="8" cy="8" r="7" fill="#646cff"/></svg>');
  fs.writeFileSync(path.join(dir, "src/assets/logo.svg"), `<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="0 0 64 64"><!-- ${"x".repeat(5000)} --><rect width="64" height="64" rx="12" fill="#646cff"/></svg>`);
  fs.writeFileSync(path.join(dir, "src/data.json"), JSON.stringify({ badge: "json-ok", initial: 0 }));
  fs.writeFileSync(path.join(dir, "src/reset.css"), "*, *::before, *::after { box-sizing: border-box; }\n");
  fs.writeFileSync(path.join(dir, "src/index.css"), "@import './reset.css';\nbody { margin: 0; font-family: system-ui; }\n");
  fs.writeFileSync(path.join(dir, "src/App.module.css"), ".card { background-color: rgb(18, 52, 86); color: white; padding: 16px; }\n");
  fs.writeFileSync(path.join(dir, "src/components/Counter.tsx"), `import { useState } from "react";
export function Counter({ start }: { start: number }) {
  const [count, setCount] = useState(start);
  return (
    <button type="button" className="counter" onClick={() => setCount((c) => c + 1)}>
      Count is {count}
    </button>
  );
}
`);
  fs.writeFileSync(path.join(dir, "src/App.tsx"), `import styles from "./App.module.css";
import data from "./data.json";
import logo from "./assets/logo.svg";
import { Counter } from "@/components/Counter";

declare const __BUILD_TAG__: string;

export default function App() {
  return (
    <main className={styles.card} data-testid="card">
      <h1>{import.meta.env.VITE_TITLE}</h1>
      <p id="meta">{import.meta.env.MODE}|{String(import.meta.env.PROD)}|{import.meta.env.VITE_API}|{__BUILD_TAG__}|{data.badge}</p>
      <img id="logo" src={logo} width={64} height={64} alt="logo" />
      <Counter start={data.initial} />
    </main>
  );
}
`);
  fs.writeFileSync(path.join(dir, "src/main.tsx"), `import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./index.css";
import App from "./App";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>
);
`);
  fs.writeFileSync(path.join(dir, "index.html"), `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <link rel="icon" type="image/svg+xml" href="/favicon.svg" />
    <title>%VITE_TITLE%</title>
  </head>
  <body>
    <div id="root"></div>
    <script type="module" src="/src/main.tsx"></script>
  </body>
</html>
`);
  fs.writeFileSync(path.join(dir, "vite.config.ts"), `import path from "node:path";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  base: ${JSON.stringify(base)},
  plugins: [react()],
  define: { __BUILD_TAG__: JSON.stringify("native-ok") },
  resolve: { alias: { "@": path.resolve(__dirname, "src") } },
  preview: { headers: { "X-Preview-Check": "blood-native" } },
  ${extraConfig}
});
`);
  return dir;
}

const packageDir = installAsVite();
const browser = await launchBrowser();
let failures = 0;

async function check(name, fn) {
  try {
    await fn();
    console.log(`  ok   ${name}`);
  } catch (err) {
    failures++;
    console.log(`  FAIL ${name}\n${String(err.stack || err)}`);
  }
}

await check("native blood-vite build + blood-vite preview (0 Node processes) renders React+TS app in Chromium", async () => {
  const dir = createReactProject("react-app");
  const logFile = path.join(tmp, "engine-react.log");
  const env = { BLOOD_VITE_ENGINE: "native", BLOOD_VITE_ENGINE_LOG: logFile, BLOOD_VITE_PACKAGE: packageDir };

  // 1. Native build (0 Node)
  const build = await runProc(program, ["build"], { cwd: dir, env });
  assert.equal(build.code, 0, build.output);
  assert.ok(build.output.includes(`blood-vite v${VERSION} (Vite ${VITE_VERSION}) building client environment for production...`), build.output);
  assert.match(build.output, /✓ \d+ modules transformed\./, build.output);
  assert.match(build.output, /dist\/index\.html.*kB │ gzip:/, build.output);
  assert.match(build.output, /dist\/assets\/index-.*\.css.*kB │ gzip:/, build.output);
  assert.match(build.output, /dist\/assets\/index-.*\.js.*kB │ gzip:/, build.output);
  assert.match(build.output, /✓ built in /, build.output);
  assert.doesNotMatch(build.output, /\[blood-vite\]/);

  const buildEvents = fs.readFileSync(logFile, "utf8").trim().split("\n").map(JSON.parse);
  assert.equal(buildEvents[0].event, "build");
  assert.equal(buildEvents[0].engine, "native");

  // 2. Native preview (0 Node)
  const preview = await runProc(program, ["preview", "--port", "0", "--strictPort"], { cwd: dir, env, until: /Local:.*\n/ });
  try {
    assert.ok(preview.url, preview.output);
    const port = new URL(preview.url).port;
    const listenPid = Number(execFileSync("lsof", ["-t", "-nP", `-iTCP:${port}`, "-sTCP:LISTEN"], { encoding: "utf8" }).split("\n")[0]);
    assert.match(comm(listenPid), /^(blood-)?vite$/, `expected native binary, got ${comm(listenPid)}`);

    const events = fs.readFileSync(logFile, "utf8").trim().split("\n").map(JSON.parse);
    assert.equal(events.at(-1).event, "preview");
    assert.equal(events.at(-1).engine, "native");

    // 3. Protocol checks: headers, ETag/304, Range/206/416, CORS, SPA fallback, 404
    const res1 = await fetch(preview.url);
    assert.equal(res1.status, 200);
    assert.equal(res1.headers.get("x-preview-check"), "blood-native");
    const etag = res1.headers.get("etag");
    assert.ok(etag, "missing ETag");
    const res304 = await fetch(preview.url, { headers: { "if-none-match": etag } });
    assert.equal(res304.status, 304);

    const html = await res1.text();
    const jsPath = /src="\/(assets\/[^"]+\.js)"/.exec(html)?.[1];
    assert.ok(jsPath, html);
    const rangeRes = await fetch(`${preview.url}${jsPath}`, { headers: { range: "bytes=0-15" } });
    assert.equal(rangeRes.status, 206);
    assert.equal((await rangeRes.text()).length, 16);
    const badRange = await fetch(`${preview.url}${jsPath}`, { headers: { range: "bytes=99999999-" } });
    assert.equal(badRange.status, 416);

    const optRes = await fetch(`${preview.url}${jsPath}`, { method: "OPTIONS", headers: { origin: "http://localhost:3000" } });
    assert.equal(optRes.status, 204);
    assert.equal(optRes.headers.get("access-control-allow-origin"), "http://localhost:3000");

    const spaRes = await fetch(`${preview.url}nested/route`, { headers: { accept: "text/html" } });
    assert.equal(spaRes.status, 200);
    assert.ok((await spaRes.text()).includes('<div id="root">'));

    const missRes = await fetch(`${preview.url}assets/does-not-exist.js`);
    assert.equal(missRes.status, 404);

    const favRes = await fetch(`${preview.url}favicon.svg`);
    assert.equal(favRes.status, 200);
    assert.match(favRes.headers.get("content-type"), /svg/);

    // 4. Headless Chromium rendering & interaction
    const page = await browser.newPage();
    const problems = [];
    page.on("console", (m) => m.type() === "error" && problems.push(`console: ${m.text()}`));
    page.on("pageerror", (e) => problems.push(`pageerror: ${e.message}`));
    page.on("response", (r) => r.status() >= 400 && problems.push(`${r.status()} ${r.url()}`));
    await page.goto(preview.url, { waitUntil: "networkidle" });
    assert.equal(await page.title(), "Native Prod App");
    assert.equal(await page.locator("h1").textContent(), "Native Prod App");
    assert.equal(await page.locator("#meta").textContent(), "production|true|https://prod.example.com|native-ok|json-ok");
    assert.equal(await page.evaluate(() => getComputedStyle(document.body).margin), "0px");
    assert.equal(await page.locator("[data-testid=card]").evaluate((el) => getComputedStyle(el).backgroundColor), "rgb(18, 52, 86)");
    const imgOk = await page.locator("#logo").evaluate((img) => img.complete && img.naturalWidth > 0);
    assert.equal(imgOk, true, "logo image failed to load");
    const btn = page.locator("button.counter");
    assert.equal((await btn.textContent()).trim(), "Count is 0");
    await btn.click();
    assert.equal((await btn.textContent()).trim(), "Count is 1");
    await btn.click();
    assert.equal((await btn.textContent()).trim(), "Count is 2");
    assert.deepEqual(problems, []);
    await page.close();
  } finally {
    await preview.child.stop();
  }
});

await check("native build + preview works with custom base `/app/` and outDir", async () => {
  const dir = createReactProject("react-base", { base: "/app/", extraConfig: 'build: { outDir: "out-dir" },' });
  const env = { BLOOD_VITE_ENGINE: "native", BLOOD_VITE_PACKAGE: packageDir };
  const build = await runProc(program, ["build"], { cwd: dir, env });
  assert.equal(build.code, 0, build.output);
  const html = fs.readFileSync(path.join(dir, "out-dir/index.html"), "utf8");
  assert.match(html, /src="\/app\/assets\/index-.*\.js"/);
  assert.match(html, /href="\/app\/assets\/index-.*\.css"/);
  assert.match(html, /href="\/app\/favicon\.svg"/);

  const preview = await runProc(program, ["preview", "--port", "0", "--strictPort"], { cwd: dir, env, until: /Local:.*\n/ });
  try {
    assert.ok(preview.url.endsWith("/app/"), preview.url);
    const rootUrl = preview.url.slice(0, -1); // `/app`
    const redir = await fetch(rootUrl, { redirect: "manual" });
    assert.equal(redir.status, 302);
    assert.equal(redir.headers.get("location"), "/app/");

    const page = await browser.newPage();
    const problems = [];
    page.on("pageerror", (e) => problems.push(e.message));
    page.on("response", (r) => r.status() >= 400 && problems.push(`${r.status()} ${r.url()}`));
    await page.goto(preview.url, { waitUntil: "networkidle" });
    assert.equal(await page.locator("h1").textContent(), "Native Prod App");
    assert.equal(await page.locator("#logo").evaluate((img) => img.complete && img.naturalWidth > 0), true);
    assert.deepEqual(problems, []);
    await page.close();
  } finally {
    await preview.child.stop();
  }
});

await check("unsupported build config falls back quietly to Node with zero `[blood-vite]` output", async () => {
  const dir = createReactProject("fallback-app");
  fs.writeFileSync(path.join(dir, "vite.config.ts"), `import path from "node:path";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
export default defineConfig({
  plugins: [react(), { name: "custom-noop" }],
  resolve: { alias: { "@": path.resolve(__dirname, "src") } },
});
`);
  const env = { BLOOD_VITE_PACKAGE: packageDir };
  const build = await runProc(program, ["build"], { cwd: dir, env });
  assert.equal(build.code, 0, build.output);
  assert.doesNotMatch(build.output, /\[blood-vite\]/);
  assert.ok(fs.existsSync(path.join(dir, "dist/index.html")));
});

await browser.close();
console.log(failures ? `\n${failures} FAILED` : "\nAll native build & preview E2E checks passed.");
process.exit(failures ? 1 : 0);
