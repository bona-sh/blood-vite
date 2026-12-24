// The checks. The same code runs against real Vite (the control) and blood-vite.
import { execFile, spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { stripVTControlCharacters } from "node:util";
import { VERSION } from "../package.mjs";
import { VITE_VERSION } from "./projects.mjs";

const TIMEOUT = 5000;
const START_TIMEOUT = 20000;
const NOT_RUN = "did not run, no server";
const BUILD = "vite build works";
// How each target introduces itself when it builds. The native program does not build, it gives that to Node.
const BANNER = { vite: `vite v${VITE_VERSION} `, blood: `blood-vite v${VERSION} ` };

// component: the file that holds the "Explore Vite" link. hmr: whether Vite hot-updates it
// or reloads the page (vanilla and Lit accept no updates). keepsState: whether the counter
// survives that update; the Svelte and Solid plugins remount the component by design.
// engine: who serves it, "native" for the program in Blood, else the reason for Node that it has to give.
export const TEMPLATES = {
  "vanilla-ts": { engine: "native", component: "src/main.ts", css: "src/style.css", hmr: false },
  "react-ts": { engine: "native", component: "src/App.tsx", css: "src/index.css", hmr: true, keepsState: true },
  "vue-ts": { engine: /@vitejs\/plugin-vue/, component: "src/components/HelloWorld.vue", css: "src/style.css", hmr: true, keepsState: true },
  "svelte-ts": { engine: /svelte/, component: "src/App.svelte", css: "src/app.css", hmr: true },
  "preact-ts": { engine: /preact/, component: "src/app.tsx", css: "src/index.css", hmr: true, keepsState: true },
  "solid-ts": { engine: /solid/, component: "src/App.tsx", css: "src/index.css", hmr: true },
  "lit-ts": { engine: /helpers of oxc for decorators/, component: "src/my-element.ts", css: "src/index.css", hmr: false },
};

const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));
const assert = (ok, message) => {
  if (!ok) throw new Error(message);
};

export function checkNames(template) {
  const { hmr, keepsState } = TEMPLATES[template];
  return [
    "server starts",
    "page renders",
    "counter works",
    "component edit shows up",
    hmr ? "component edit does not reload the page" : "component edit reloads the page",
    ...(keepsState ? ["component edit keeps the counter"] : []),
    "css edit updates without reload",
    "syntax error shows the overlay",
    "fixing the syntax error recovers",
    BUILD,
  ];
}

function freePort() {
  return new Promise((ok, fail) => {
    const server = net.createServer().once("error", fail);
    server.listen(0, () => {
      const { port } = server.address();
      server.close(() => ok(port));
    });
  });
}

// Everything runs in its own process group, because npm starts children too.
const running = new Set();
const kill = (child) => {
  try { process.kill(-child.pid, "SIGKILL"); } catch {}
  running.delete(child);
  reaper?.stdin.write(`${-child.pid}\n`);
};
// Outlives this process when it is killed outright, and then stops what was still running.
let reaper;
const REAPER = `const pids = new Set(); let text = "";
process.stdin.on("data", (d) => { text += d; const lines = text.split("\\n"); text = lines.pop(); for (const n of lines.map(Number)) n > 0 ? pids.add(n) : pids.delete(-n); });
process.stdin.on("end", () => { for (const p of pids) try { process.kill(-p, "SIGKILL"); } catch {} });`;
function start(command, args, options) {
  if (!reaper) {
    reaper = spawn(process.execPath, ["-e", REAPER], { detached: true, stdio: ["pipe", "ignore", "ignore"] });
    reaper.unref();
    reaper.stdin.unref();
  }
  const child = spawn(command, args, { ...options, detached: true, stdio: ["ignore", "pipe", "pipe"] });
  running.add(child);
  if (child.pid) reaper.stdin.write(`${child.pid}\n`);
  return child;
}
export const killAll = () => running.forEach(kill);

// Looks again and again at which programs a process group consists of.
function watchGroup(pgid, seen) {
  let over = false;
  const look = async () => {
    while (!over) {
      await new Promise((ok) => execFile("ps", ["-axo", "pgid=,pid=,comm="], { maxBuffer: 1 << 26 }, (_, out) => {
        for (const line of over ? [] : String(out).split("\n")) {
          const [, group, pid, name] = line.match(/^\s*(\d+)\s+(\d+)\s+(.*)$/) ?? [];
          if (Number(group) !== pgid) continue;
          // On Linux `comm` is only the start of the name.
          try { seen.add(process.platform === "linux" ? fs.readlinkSync(`/proc/${pid}/exe`) : fs.realpathSync(name)); } catch { seen.add(name); }
        }
        ok();
      }));
      await sleep(50);
    }
  };
  look();
  return () => (over = true);
}

async function startServer(project, evidence, logFile, engineLog, processes) {
  const port = String(await freePort());
  const child = start(path.join(project, "node_modules/.bin/vite"), ["--port", port, "--strictPort"], {
    cwd: project,
    env: { ...process.env, NO_COLOR: "1", FORCE_COLOR: undefined, BLOOD_EVIDENCE: evidence, BLOOD_VITE_ENGINE_LOG: engineLog },
  });
  const unwatch = processes && watchGroup(child.pid, processes);
  const server = { child, output: "", stop: () => (unwatch?.(), kill(child)) };
  const log = fs.createWriteStream(logFile);
  for (const stream of [child.stdout, child.stderr]) {
    stream.on("data", (data) => {
      server.output += stripVTControlCharacters(String(data));
      log.write(data);
    });
  }
  let dead;
  child.once("error", (e) => (dead = e.message));
  child.once("exit", (code, signal) => (dead = `exited with ${code ?? signal}`));
  const deadline = Date.now() + START_TIMEOUT;
  try {
    while (!(server.url = server.output.match(/https?:\/\/localhost:\d+\/\S*/)?.[0])) {
      assert(!dead, `vite ${dead}: ${crash(server.output)}`);
      assert(Date.now() < deadline, `vite printed no URL in ${START_TIMEOUT / 1000} s`);
      await sleep(25);
    }
    // Any other port may belong to somebody else's server.
    assert(new URL(server.url).port === port, `vite printed ${server.url} instead of port ${port}`);
    const res = await fetch(server.url, { headers: { accept: "text/html" }, signal: AbortSignal.timeout(TIMEOUT) });
    assert(res.status === 200, `GET ${server.url} answered ${res.status}`);
    const html = await res.text();
    assert(html.includes('<div id="app">') || html.includes('<div id="root">') || html.includes("<my-element"), `GET ${server.url} is not the project's index.html`);
    assert(html.includes("/@vite/client"), "index.html does not load the Vite client");
  } catch (error) {
    server.stop();
    throw error;
  }
  return server;
}

// Playwright's own messages span many lines; the first says what happened. The first problem
// the page reported usually says why.
const reason = (error, page) => {
  const what = String(error.message || error).split("\n")[0];
  const why = page?.problems[0]?.split("\n")[0];
  return why && !what.includes(why) ? `${what} (${why})` : what;
};
// Node prints the source line before the error itself.
const crash = (output) => {
  const lines = output.trim().split("\n");
  return lines.find((l) => /^\w*Error\b/.test(l)) || lines[0];
};

const heading = (page) => page.getByRole("heading", { name: "Get started" });
const link = (page, text) => page.getByRole("link", { name: text });
const counter = (page) => page.locator("button.counter");
const overlay = (page) => page.locator("vite-error-overlay");
const bodyOutline = (page) => page.evaluate(() => getComputedStyle(document.body).outlineColor);

async function until(what, condition, timeout = TIMEOUT) {
  const deadline = Date.now() + timeout;
  for (;;) {
    // A reload in progress makes a single look fail; look again.
    const ok = await Promise.resolve().then(condition).catch(() => false);
    if (ok) return;
    assert(Date.now() < deadline, `timed out waiting for ${what}`);
    await sleep(50);
  }
}

const countIs = (page, n) =>
  until(`"Count is ${n}"`, async () => (await counter(page).textContent({ timeout: 500 })).trim() === `Count is ${n}`);

async function clickCounter(page) {
  await countIs(page, 0);
  await counter(page).click({ timeout: TIMEOUT });
  await countIs(page, 1);
  await counter(page).click({ timeout: TIMEOUT });
  await countIs(page, 2);
}

const mark = (page) => page.evaluate(() => { window.__sameDocument = true; });
const reloaded = async (page) => {
  await sleep(300); // a late reload counts too
  await page.waitForLoadState("load", { timeout: TIMEOUT });
  return !(await page.evaluate(() => window.__sameDocument));
};

function build(project) {
  return new Promise((ok) => {
    const child = start("npm", ["run", "build"], { cwd: project, env: { ...process.env, NO_COLOR: "1" } });
    let output = "";
    for (const stream of [child.stdout, child.stderr]) stream.on("data", (data) => (output += data));
    const timer = setTimeout(kill, 60000, child);
    child.once("error", (error) => (output += error.message));
    child.once("close", (code) => {
      clearTimeout(timer);
      kill(child);
      ok({ failed: code !== 0, output: stripVTControlCharacters(output) });
    });
  });
}

// Returns { check name: null when it passed, else the reason }.
export async function runChecks({ template, target, project, evidence, engineLog, processes, browser, logFile }) {
  const { component, css, hmr, keepsState } = TEMPLATES[template];
  const results = Object.fromEntries(checkNames(template).map((name) => [name, NOT_RUN]));
  const check = async (name, body) => {
    try {
      await body();
      results[name] = null;
    } catch (error) {
      results[name] = reason(error, current);
    }
    return results[name] === null;
  };

  let server;
  let current; // the page in use
  const context = await browser.newContext();
  context.setDefaultTimeout(TIMEOUT);

  const open = async () => {
    if (!server || server.child.exitCode !== null) server = await startServer(project, evidence, logFile, engineLog, processes);
    const page = await context.newPage();
    page.problems = [];
    current = page;
    page.on("console", (m) => m.type() === "error" && page.problems.push(`console error: ${m.text()}`));
    page.on("pageerror", (e) => page.problems.push(`page error: ${e.message}`));
    page.on("requestfailed", (r) => page.problems.push(`request failed: ${r.url()} ${r.failure()?.errorText}`));
    page.on("response", (r) => r.status() >= 400 && page.problems.push(`${r.status()} ${r.url()}`));
    await page.goto(server.url, { waitUntil: "load", timeout: 15000 });
    return page;
  };
  const openReady = async () => {
    const page = await open();
    await until("the page to render", () => heading(page).isVisible());
    await countIs(page, 0);
    await page.waitForLoadState("networkidle");
    return page;
  };
  // Runs `body` in a fresh page; edits made through `edit` are undone afterwards, and the page
  // stays open until it shows the original again so the undo cannot leak into the next check.
  const session = async (names, body) => {
    const undo = new Map();
    let page;
    const edit = (file, change) => {
      const full = path.join(project, file);
      const before = fs.readFileSync(full, "utf8");
      if (!undo.has(full)) undo.set(full, before);
      const after = change(before);
      assert(after !== before, `the edit to ${file} changed nothing`);
      fs.writeFileSync(full, after);
    };
    try {
      page = await openReady();
      await body(page, edit);
    } catch (error) {
      for (const name of names) if (results[name] === NOT_RUN) results[name] = reason(error, current);
    } finally {
      for (const [file, before] of undo) if (fs.readFileSync(file, "utf8") !== before) fs.writeFileSync(file, before);
      if (page && undo.size) {
        await until("the undo", async () =>
          (await link(page, "Explore Vite").isVisible()) && (await bodyOutline(page)) !== "rgb(1, 2, 3)" && !(await overlay(page).count()), 2000).catch(() => {});
        await sleep(200);
      }
      await current?.close();
    }
  };

  try {
    if (await check("server starts", async () => { server = await startServer(project, evidence, logFile, engineLog, processes); })) {
      await check("page renders", async () => {
        const page = await open();
        const title = fs.readFileSync(path.join(project, "index.html"), "utf8").match(/<title>(.*)<\/title>/)[1];
        await until("the page to render", () => heading(page).isVisible());
        assert((await page.title()) === title, `title is "${await page.title()}"`);
        await link(page, "Explore Vite").waitFor();
        for (const name of ["Documentation", "Connect with us"]) await page.getByRole("heading", { name }).waitFor();
        await page.waitForLoadState("networkidle");
        await countIs(page, 0);
        const images = await page.locator("img").evaluateAll((all) => all.map((i) => [i.src, i.complete && i.naturalWidth > 0]));
        assert(images.length >= 3, `only ${images.length} images`);
        assert(images.every(([, ok]) => ok), `broken image ${images.find(([, ok]) => !ok)}`);
        assert((await page.evaluate(() => getComputedStyle(document.body).margin)) === "0px", "the stylesheet is not applied");
        for (const file of fs.readdirSync(path.join(project, "public"))) {
          const res = await page.request.get(new URL(file, server.url).href);
          assert(res.ok() && /svg/.test(res.headers()["content-type"]), `/${file} answered ${res.status()} ${res.headers()["content-type"]}`);
        }
        assert(!page.problems.length, page.problems[0]);
      });
      await current?.close();

      await session(["counter works"], (page) =>
        check("counter works", async () => {
          await clickCounter(page);
          assert(!page.problems.length, page.problems[0]);
        }));

      const reload = hmr ? "component edit does not reload the page" : "component edit reloads the page";
      const keeps = "component edit keeps the counter";
      await session(["component edit shows up", reload, keeps].filter((n) => n in results), async (page, edit) => {
        await clickCounter(page);
        await mark(page);
        const shown = await check("component edit shows up", async () => {
          edit(component, (code) => code.replace("Explore Vite", "Explore the edit"));
          await until("the edited text", () => link(page, "Explore the edit").isVisible());
          await sleep(100);
          assert(!page.problems.length, page.problems[0]);
        });
        if (!shown) throw new Error("the edit did not show up");
        await check(reload, async () => {
          const was = await reloaded(page);
          assert(was !== hmr, was ? "the page was reloaded" : "the page was not reloaded");
        });
        if (keepsState) await check(keeps, () => countIs(page, 2));
      });

      await session(["css edit updates without reload"], (page, edit) =>
        check("css edit updates without reload", async () => {
          await clickCounter(page);
          await mark(page);
          edit(css, (code) => `${code}\nbody { outline: 0 solid rgb(1, 2, 3); }\n`);
          await until("the edited style", async () => (await bodyOutline(page)) === "rgb(1, 2, 3)");
          assert(!(await reloaded(page)), "the page was reloaded");
          await countIs(page, 2);
          assert(!page.problems.length, page.problems[0]);
        }));

      await session(["syntax error shows the overlay", "fixing the syntax error recovers"], async (page, edit) => {
        const shown = await check("syntax error shows the overlay", async () => {
          edit(component, (code) => code.replace("import viteLogo from", "import viteLogo form"));
          await until("the error overlay", () => overlay(page).count());
          const text = await overlay(page).evaluate((el) => el.shadowRoot.textContent);
          assert(text.includes(path.basename(component)), `the overlay does not name ${component}: ${text.trim().slice(0, 80)}`);
        });
        if (!shown) throw new Error("the overlay did not show");
        // Nobody fixes a typo within milliseconds, and Vite itself can miss a write that lands
        // while it still handles the broken one.
        await sleep(500);
        await check("fixing the syntax error recovers", async () => {
          // The fix also changes the text: the Svelte plugin sends no update when the compiled
          // output equals the last good one, so real Vite keeps the overlay after a plain undo.
          edit(component, (code) => code.replace("import viteLogo form", "import viteLogo from").replace("Explore Vite", "Explore the fix"));
          await until("the overlay to close", async () => !(await overlay(page).count()));
          await until("the fixed page", () => link(page, "Explore the fix").isVisible());
          await page.waitForLoadState("networkidle");
          await clickCounter(page);
        });
      });
    }
  } finally {
    server?.stop();
    await context.close();
  }

  current = undefined;
  await check(BUILD, async () => {
    const { failed, output } = await build(project);
    assert(!failed, output.trim().split("\n").find((l) => /error/i.test(l)) || output.trim().slice(-200));
    const banner = output.match(/^(\S+ v\S+ ).*building/m)?.[1];
    assert(banner === BANNER[target], `the build was run by ${banner}, expected ${BANNER[target]}`);
    const dist = path.join(project, "dist");
    const html = fs.readFileSync(path.join(dist, "index.html"), "utf8");
    const files = [...html.matchAll(/(?:src|href)="\/([^"]+\.(?:js|css))"/g)].map((m) => m[1]);
    assert([".js", ".css"].every((ext) => files.some((f) => f.endsWith(ext))), `dist/index.html loads only ${files}`);
    for (const file of files) assert(fs.statSync(path.join(dist, file)).size > 0, `dist/${file} is empty`);
  });
  return results;
}
