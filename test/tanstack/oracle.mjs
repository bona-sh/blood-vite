#!/usr/bin/env node
// Differential oracle for TanStack Start: boots BOTH real Vite 8.4.5 + @tanstack/react-start
// (control) and packed blood-vite + @tanstack/react-start (under test) against the same pinned
// fixture app, verifying SSR HTTP parity, API route parity, headless Chromium hydration/DOM/nav/RPC,
// server-secret leak prevention across every client-visible payload & sourcemap, HMR live edits,
// engine-proof reporting, and dead-server failure sanity.
//
//   node test/tanstack/oracle.mjs
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { startCommand } from "../native.mjs";
import { assertOurs, dependencies, hasNative, isNativeCommand, nativeProgram, realVites, repoRoot } from "../package.mjs";
import { launchBrowser, VITE_VERSION } from "../templates/projects.mjs";

const exec = promisify(execFile);
const here = path.dirname(fileURLToPath(import.meta.url));
const fixtureDir = path.join(here, "fixture");
const cacheDir = path.join(repoRoot, ".conformance/tanstack-oracle");
const SECRET_SENTINEL = "SERVER_ONLY_SECRET_999";
const INSTALLED = new Set(["node_modules", "package-lock.json"]);

const remove = (p) => fs.rmSync(p, { recursive: true, force: true, maxRetries: 5 });
const copy = (from, to) => fs.cpSync(from, to, { recursive: true, verbatimSymlinks: true, mode: fs.constants.COPYFILE_FICLONE });
const readJson = (file) => JSON.parse(fs.readFileSync(file, "utf8"));
const npm = (args, cwd) => exec("npm", [...args, "--no-audit", "--no-fund", "--loglevel=error"], { cwd, maxBuffer: 1 << 26 });

function hashFixture() {
  const h = createHash("sha256");
  const pkg = fs.readFileSync(path.join(fixtureDir, "package.json"), "utf8");
  h.update(pkg);
  return h.digest("hex").slice(0, 12);
}

function resetFixtureFiles(project) {
  for (const name of fs.readdirSync(project)) {
    if (!INSTALLED.has(name) && name !== "package.json") remove(path.join(project, name));
  }
  for (const name of fs.readdirSync(fixtureDir)) {
    if (name === "package.json") continue;
    copy(path.join(fixtureDir, name), path.join(project, name));
  }
  for (const name of [".vite", ".vite-temp", ".blood-vite", ".tmp"]) {
    remove(path.join(project, "node_modules", name));
  }
  remove(path.join(project, "src/routeTree.gen.ts"));
}

async function prepareProjects() {
  const viteDir = path.join(cacheDir, "vite");
  const bloodDir = path.join(cacheDir, "blood");
  const pkgStamp = path.join(cacheDir, "vite-ready");
  const wantedPkg = hashFixture();

  if (!fs.existsSync(pkgStamp) || fs.readFileSync(pkgStamp, "utf8") !== wantedPkg || !fs.existsSync(path.join(viteDir, "node_modules/vite/package.json"))) {
    remove(viteDir);
    fs.mkdirSync(viteDir, { recursive: true });
    copy(path.join(fixtureDir, "package.json"), path.join(viteDir, "package.json"));
    await npm(["install"], viteDir);
    const { version } = readJson(path.join(viteDir, "node_modules/vite/package.json"));
    if (version !== VITE_VERSION) throw new Error(`fixture installed Vite ${version}, expected ${VITE_VERSION}`);
    fs.writeFileSync(pkgStamp, wantedPkg);
  }
  resetFixtureFiles(viteDir);

  const ours = dependencies();
  const bloodStamp = path.join(cacheDir, "blood-ready");
  const wantedBlood = `${wantedPkg}\n${Object.values(ours).map((f) => path.basename(f)).join("\n")}`;
  if (!fs.existsSync(bloodStamp) || fs.readFileSync(bloodStamp, "utf8") !== wantedBlood || !fs.existsSync(path.join(bloodDir, "node_modules/vite/package.json"))) {
    remove(bloodStamp);
    remove(bloodDir);
    copy(viteDir, bloodDir);
    await npm(["install", "-D", ...Object.entries(ours).map(([name, file]) => `${name}@${file}`)], bloodDir);
    await exec(path.join(bloodDir, "node_modules/.bin/vite"), ["--version"], { cwd: bloodDir });
    fs.writeFileSync(bloodStamp, wantedBlood);
  }
  resetFixtureFiles(bloodDir);
  assertOurs(path.join(bloodDir, "node_modules/vite"));
  if (hasNative && !isNativeCommand(path.join(bloodDir, "node_modules/vite"))) {
    throw new Error("the command `vite` in blood-vite TanStack fixture is not the native program");
  }
  const others = realVites(path.join(bloodDir, "node_modules"));
  if (others.length) throw new Error(`real Vite is still installed in blood-vite fixture: ${others.join(", ")}`);

  return { viteDir, bloodDir };
}

function normalizeSsrHtml(html) {
  return html
    .replace(/\?v=[0-9a-f]+/g, "?v=HASH")
    .replace(/t=\d+/g, "t=TIME")
    .replace(/,u:\d+,/g, ",u:TIMESTAMP,")
    .replace(/http:\/\/localhost:\d+/g, "http://localhost:PORT")
    .replace(/http:\/\/127\.0\.0\.1:\d+/g, "http://127.0.0.1:PORT")
    .replace(/__TSR_SSR__\.stream\([^)]*\)/g, "__TSR_SSR__.stream(...)")
    .replace(/\s+/g, " ")
    .trim();
}

function decodeInlineSourceMap(body) {
  const match = body.match(/sourceMappingURL=data:application\/json[^,]*;base64,([A-Za-z0-9+/=]+)/);
  if (!match) return null;
  try {
    return Buffer.from(match[1], "base64").toString("utf8");
  } catch {
    return null;
  }
}

async function probeHttp(origin) {
  const routes = [
    { path: "/", expectedStatus: 200, mustContain: ["TanStack Start Oracle Home", "Count: 0", "Call Server Fn"] },
    { path: "/posts/42", expectedStatus: 200, mustContain: ["Oracle Post #42", "ID: 42"] },
    { path: "/about", expectedStatus: 200, mustContain: ["Pathless Layout Shell", "About TanStack Oracle"] },
    { path: "/api/health", expectedStatus: 200, json: { ok: true, route: "/api/health", engine: "tanstack-start" } },
    { path: "/nonexistent-404", expectedStatus: 404, mustContain: ["Page Not Found"] },
  ];

  const results = {};
  for (const r of routes) {
    const res = await fetch(`${origin}${r.path}`);
    const body = await res.text();
    assert.equal(res.status, r.expectedStatus, `${origin}${r.path}: expected status ${r.expectedStatus}, got ${res.status}`);
    assert.ok(!body.includes(SECRET_SENTINEL), `SECRET LEAK in HTTP response for ${r.path}`);
    if (r.json) {
      assert.deepEqual(JSON.parse(body), r.json, `${r.path}: JSON mismatch`);
    }
    const textBody = body.replace(/<!--[\s\S]*?-->/g, "");
    for (const needle of r.mustContain ?? []) {
      assert.ok(textBody.includes(needle), `${origin}${r.path}: SSR response missing "${needle}"`);
    }
    results[r.path] = {
      status: res.status,
      contentType: (res.headers.get("content-type") ?? "").split(";")[0].trim(),
      normalized: r.json ? body : normalizeSsrHtml(body),
      rawLength: body.length,
    };
  }
  return results;
}

async function runBrowserAndSecuritySuite(browser, origin, projectDir, label) {
  const context = await browser.newContext();
  const page = await context.newPage();

  const consoleErrors = [];
  const hydrationIssues = [];
  const pageErrors = [];
  const capturedResponses = [];

  page.on("console", (msg) => {
    const text = msg.text();
    const type = msg.type();
    if (type === "error") consoleErrors.push(text);
    if (/hydrat|did not match|mismatch|recoverable error/i.test(text)) {
      hydrationIssues.push(`[${type}] ${text}`);
    }
  });
  page.on("pageerror", (err) => {
    pageErrors.push(err.message);
    if (/hydrat|did not match|mismatch/i.test(err.message)) {
      hydrationIssues.push(`[pageerror] ${err.message}`);
    }
  });
  page.on("response", async (res) => {
    const url = res.url();
    const ct = res.headers()["content-type"] ?? "";
    if (/text|javascript|json|html|css|map/i.test(ct) || /\.(m?js|tsx?|css|map)(\?|$)/.test(url)) {
      try {
        const text = await res.text();
        capturedResponses.push({ url, status: res.status(), contentType: ct, text });
      } catch {
        // Response body may be unavailable for redirects or aborted requests.
      }
    }
  });

  try {
    // 1. Load home page and verify hydration, DOM, style, counter, and server-fn RPC.
    await page.goto(`${origin}/`, { waitUntil: "networkidle" });
    await page.waitForSelector('[data-testid="home-heading"]');

    const homeHeading = await page.textContent('[data-testid="home-heading"]');
    const initialAccentColor = await page.locator('[data-testid="home-heading"]').evaluate((el) => getComputedStyle(el).color);
    assert.equal(homeHeading?.trim(), "TanStack Start Oracle Home", `${label}: home heading mismatch`);
    assert.equal(initialAccentColor, "rgb(20, 40, 60)", `${label}: initial CSS color mismatch`);

    // Wait briefly for hydration to settle and interactive handlers to attach.
    await page.click('[data-testid="counter-btn"]');
    await page.waitForFunction(() => document.querySelector('[data-testid="counter-btn"]')?.textContent?.trim() === "Count: 1");
    await page.click('[data-testid="counter-btn"]');
    await page.waitForFunction(() => document.querySelector('[data-testid="counter-btn"]')?.textContent?.trim() === "Count: 2");
    const counterText = (await page.textContent('[data-testid="counter-btn"]'))?.trim();
    assert.equal(counterText, "Count: 2", `${label}: counter did not increment`);

    // Invoke createServerFn RPC via button click.
    await page.click('[data-testid="rpc-btn"]');
    await page.waitForFunction(
      () => document.querySelector('[data-testid="rpc-result"]')?.textContent?.trim() === "ok-derived:22",
      { timeout: 10_000 },
    );
    const rpcText = (await page.textContent('[data-testid="rpc-result"]'))?.trim();
    assert.equal(rpcText, "ok-derived:22", `${label}: server fn RPC result mismatch`);

    // 2. Client-side <Link> navigation (verify SPA navigation without full document reload).
    await page.evaluate(() => { window.__oracleNavMarker = "alive"; });
    await page.click('[data-testid="nav-post-42"]');
    await page.waitForSelector('[data-testid="post-title"]');
    const postTitle = (await page.textContent('[data-testid="post-title"]'))?.trim();
    const postId = (await page.textContent('[data-testid="post-id"]'))?.trim();
    assert.equal(postTitle, "Oracle Post #42", `${label}: client nav post title mismatch`);
    assert.equal(postId, "ID: 42", `${label}: client nav post id mismatch`);
    assert.equal(new URL(page.url()).pathname, "/posts/42", `${label}: client nav URL mismatch`);
    assert.equal(await page.evaluate(() => window.__oracleNavMarker), "alive", `${label}: client nav triggered full reload`);

    await page.click('[data-testid="nav-about"]');
    await page.waitForSelector('[data-testid="about-heading"]');
    const layoutBanner = (await page.textContent('[data-testid="layout-banner"]'))?.trim();
    const aboutHeading = (await page.textContent('[data-testid="about-heading"]'))?.trim();
    assert.equal(layoutBanner, "Pathless Layout Shell", `${label}: layout shell missing on /about`);
    assert.equal(aboutHeading, "About TanStack Oracle", `${label}: about heading mismatch`);
    assert.equal(new URL(page.url()).pathname, "/about", `${label}: client nav /about URL mismatch`);
    assert.equal(await page.evaluate(() => window.__oracleNavMarker), "alive", `${label}: client nav to /about triggered full reload`);

    // 3. Direct SSR visits to parameterized route, layout route, and 404.
    await page.goto(`${origin}/posts/42`, { waitUntil: "networkidle" });
    assert.equal((await page.textContent('[data-testid="post-title"]'))?.trim(), "Oracle Post #42");

    await page.goto(`${origin}/about`, { waitUntil: "networkidle" });
    assert.equal((await page.textContent('[data-testid="about-heading"]'))?.trim(), "About TanStack Oracle");

    // Verify 404 page in an isolated page so Chromium's built-in 404 network log doesn't pollute 200-route console assertions.
    const page404 = await context.newPage();
    try {
      const res404 = await page404.goto(`${origin}/nonexistent-404`, { waitUntil: "networkidle" });
      assert.equal(res404?.status(), 404, `${label}: Chromium 404 status mismatch`);
      assert.equal((await page404.textContent('[data-testid="not-found"]'))?.trim(), "Page Not Found");
    } finally {
      await page404.close();
    }

    // 4. HMR live edit check: reload home, set state, edit route TSX and CSS, verify state preserved.
    await page.goto(`${origin}/`, { waitUntil: "networkidle" });
    await page.waitForSelector('[data-testid="counter-btn"]');
    await page.click('[data-testid="counter-btn"]');
    await page.waitForFunction(() => document.querySelector('[data-testid="counter-btn"]')?.textContent?.trim() === "Count: 1");
    await page.evaluate(() => { window.__oracleHmrMarker = "preserved"; });

    const indexFile = path.join(projectDir, "src/routes/index.tsx");
    const origIndex = fs.readFileSync(indexFile, "utf8");
    fs.writeFileSync(indexFile, origIndex.replace("TanStack Start Oracle Home", "TanStack Start Oracle HMR Updated"));
    await page.waitForFunction(
      () => document.querySelector('[data-testid="home-heading"]')?.textContent?.trim() === "TanStack Start Oracle HMR Updated",
      { timeout: 10_000 },
    );
    const hmrHeading = (await page.textContent('[data-testid="home-heading"]'))?.trim();
    const hmrCounterAfterTsx = (await page.textContent('[data-testid="counter-btn"]'))?.trim();
    const hmrMarkerAfterTsx = await page.evaluate(() => window.__oracleHmrMarker);
    assert.equal(hmrHeading, "TanStack Start Oracle HMR Updated", `${label}: TSX HMR did not apply`);
    assert.equal(hmrCounterAfterTsx, "Count: 1", `${label}: TSX HMR lost React component state`);
    assert.equal(hmrMarkerAfterTsx, "preserved", `${label}: TSX HMR reloaded the page`);

    const cssFile = path.join(projectDir, "src/styles.css");
    const origCss = fs.readFileSync(cssFile, "utf8");
    fs.writeFileSync(cssFile, origCss.replace("rgb(20, 40, 60)", "rgb(200, 30, 50)"));
    await page.waitForFunction(
      () => getComputedStyle(document.querySelector('[data-testid="home-heading"]')).color === "rgb(200, 30, 50)",
      { timeout: 10_000 },
    );
    const hmrAccentColor = await page.locator('[data-testid="home-heading"]').evaluate((el) => getComputedStyle(el).color);
    const hmrCounterAfterCss = (await page.textContent('[data-testid="counter-btn"]'))?.trim();
    const hmrMarkerAfterCss = await page.evaluate(() => window.__oracleHmrMarker);
    assert.equal(hmrAccentColor, "rgb(200, 30, 50)", `${label}: CSS HMR did not apply`);
    assert.equal(hmrCounterAfterCss, "Count: 1", `${label}: CSS HMR lost React component state`);
    assert.equal(hmrMarkerAfterCss, "preserved", `${label}: CSS HMR reloaded the page`);

    // 5. Security / Server-Secret Leak Gate across EVERY captured response + direct module/sourcemap probes.
    let inspectedCount = 0;
    let inlineSourceMapsChecked = 0;
    const leakedSources = [];

    for (const entry of capturedResponses) {
      inspectedCount++;
      if (entry.text.includes(SECRET_SENTINEL)) leakedSources.push(`browser response ${entry.url}`);
      const decodedMap = decodeInlineSourceMap(entry.text);
      if (decodedMap) {
        inlineSourceMapsChecked++;
        if (decodedMap.includes(SECRET_SENTINEL)) leakedSources.push(`inline sourcemap ${entry.url}`);
      }
    }

    // Explicitly probe direct requests to the server-fn module, route module, and potential .map endpoints.
    const directProbes = [
      "/src/server/secret.ts",
      "/src/server/secret.ts?import",
      "/src/server/secret.ts.map",
      "/src/routes/index.tsx",
      "/src/routes/index.tsx.map",
    ];
    let directProbesChecked = 0;
    for (const probePath of directProbes) {
      const res = await fetch(`${origin}${probePath}`);
      const text = await res.text();
      directProbesChecked++;
      if (text.includes(SECRET_SENTINEL)) leakedSources.push(`direct probe ${probePath}`);
      const decodedMap = decodeInlineSourceMap(text);
      if (decodedMap) {
        inlineSourceMapsChecked++;
        if (decodedMap.includes(SECRET_SENTINEL)) leakedSources.push(`direct inline sourcemap ${probePath}`);
      }
    }

    assert.equal(leakedSources.length, 0, `${label}: SERVER SECRET LEAKED in: ${leakedSources.join(", ")}`);
    assert.equal(hydrationIssues.length, 0, `${label}: React hydration issues: ${hydrationIssues.join(" | ")}`);
    assert.equal(pageErrors.length, 0, `${label}: uncaught page errors: ${pageErrors.join(" | ")}`);
    assert.equal(consoleErrors.length, 0, `${label}: console errors: ${consoleErrors.join(" | ")}`);

    return {
      homeHeading,
      initialAccentColor,
      counterText,
      rpcText,
      postTitle,
      postId,
      layoutBanner,
      aboutHeading,
      hmrHeading,
      hmrAccentColor,
      hmrCounterAfterCss,
      security: {
        inspectedBrowserResponses: inspectedCount,
        directProbesChecked,
        inlineSourceMapsChecked,
        leaks: leakedSources.length,
      },
      consoleErrors: consoleErrors.length,
      hydrationIssues: hydrationIssues.length,
      pageErrors: pageErrors.length,
    };
  } finally {
    await context.close();
  }
}

async function runDeadServerSanityCheck() {
  const srv = net.createServer();
  await new Promise((ok) => srv.listen(0, "127.0.0.1", ok));
  const { port } = srv.address();
  await new Promise((ok) => srv.close(ok));
  let failedAsExpected = false;
  try {
    await probeHttp(`http://127.0.0.1:${port}`);
  } catch {
    failedAsExpected = true;
  }
  assert.ok(failedAsExpected, "dead server sanity check unexpectedly passed!");
  return port;
}

async function main() {
  console.log("Preparing pinned TanStack Start fixture (real Vite 8.4.5 + blood-vite)...");
  const { viteDir, bloodDir } = await prepareProjects();
  const browser = await launchBrowser();

  let viteServer;
  let bloodServer;
  try {
    const viteBin = path.join(viteDir, "node_modules/.bin/vite");
    const bloodBin = path.join(bloodDir, "node_modules/.bin/vite");

    console.log("Starting real Vite 8.4.5 + TanStack Start (control)...");
    viteServer = await startCommand(viteBin, viteDir, { args: ["--port", "0"] });

    console.log("Starting blood-vite + TanStack Start (under test)...");
    bloodServer = await startCommand(bloodBin, bloodDir, {
      args: ["--port", "0"],
      native: hasNative ? nativeProgram() : undefined,
    });

    // Engine proof for blood-vite (BLOOD_VITE_ENGINE_LOG + OS ps/lsof verification).
    const who = bloodServer.who();
    const events = bloodServer.events();
    if (who.wrong) {
      throw new Error(`blood-vite engine proof failed: ${who.wrong} (events=${JSON.stringify(events)})`);
    }
    const engineMode = who.node ? "fallback" : "native";
    const engineReason = who.node ?? "native server active";
    console.log(`Engine proof (blood-vite): mode=${engineMode}, reason=${JSON.stringify(engineReason)}, pid=${bloodServer.child.pid}, port=${bloodServer.port}`);

    // 1. Differential HTTP / SSR / API / 404 checks.
    const viteHttp = await probeHttp(viteServer.origin);
    const bloodHttp = await probeHttp(bloodServer.origin);
    for (const routePath of Object.keys(viteHttp)) {
      assert.equal(bloodHttp[routePath].status, viteHttp[routePath].status, `HTTP status mismatch on ${routePath}`);
      assert.equal(bloodHttp[routePath].contentType, viteHttp[routePath].contentType, `Content-Type mismatch on ${routePath}`);
      assert.equal(bloodHttp[routePath].normalized, viteHttp[routePath].normalized, `SSR/API body mismatch on ${routePath}`);
    }
    console.log(`HTTP/SSR/API parity: PASS (${Object.keys(viteHttp).join(", ")})`);

    // 2. Differential Headless Chromium + Security Leak Gate + HMR checks.
    const viteBrowser = await runBrowserAndSecuritySuite(browser, viteServer.origin, viteDir, "real-vite");
    const bloodBrowser = await runBrowserAndSecuritySuite(browser, bloodServer.origin, bloodDir, "blood-vite");

    const comparable = (r) => ({
      homeHeading: r.homeHeading,
      initialAccentColor: r.initialAccentColor,
      counterText: r.counterText,
      rpcText: r.rpcText,
      postTitle: r.postTitle,
      postId: r.postId,
      layoutBanner: r.layoutBanner,
      aboutHeading: r.aboutHeading,
      hmrHeading: r.hmrHeading,
      hmrAccentColor: r.hmrAccentColor,
      hmrCounterAfterCss: r.hmrCounterAfterCss,
      consoleErrors: r.consoleErrors,
      hydrationIssues: r.hydrationIssues,
      pageErrors: r.pageErrors,
    });
    assert.deepEqual(comparable(bloodBrowser), comparable(viteBrowser), "Chromium DOM/RPC/HMR parity mismatch between blood-vite and real Vite");
    console.log("Chromium DOM + hydration + nav + RPC + HMR parity: PASS (0 console errors, 0 hydration warnings)");
    console.log(
      `Security leak gate (${SECRET_SENTINEL}): PASS — control inspected ${viteBrowser.security.inspectedBrowserResponses} browser responses + ${viteBrowser.security.directProbesChecked} direct probes + ${viteBrowser.security.inlineSourceMapsChecked} inline sourcemaps (0 leaks); blood-vite inspected ${bloodBrowser.security.inspectedBrowserResponses} browser responses + ${bloodBrowser.security.directProbesChecked} direct probes + ${bloodBrowser.security.inlineSourceMapsChecked} inline sourcemaps (0 leaks)`,
    );

    // 3. Dead-server negative sanity check.
    const deadPort = await runDeadServerSanityCheck();
    console.log(`Dead-server sanity check (port ${deadPort}): PASS (probe failed as expected)`);

    console.log("\nALL TANSTACK START DIFFERENTIAL ORACLE CHECKS PASSED.");
  } finally {
    await browser.close();
    if (viteServer) await viteServer.stop();
    if (bloodServer) await bloodServer.stop();
  }
}

await main();
