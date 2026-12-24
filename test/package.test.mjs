#!/usr/bin/env node
// Checks the package itself: that `"vite": "npm:blood-vite@..."` puts it in the place of Vite,
// that it exports what Vite 8.4.5 exports, and that every command works.
//
//   node test/package.test.mjs
//
// It is installed from a small registry that this test runs, which holds the packed blood-vite
// and hands every other package on to the npm registry.
import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify, stripVTControlCharacters } from "node:util";
import { setup, VITE_TAG } from "./conformance/setup.mjs";
import { assertOurs, bloodEvidence, pack, PACKAGE, packageDir, realVites, VERSION } from "./package.mjs";

const exec = promisify(execFile);
const VITE_VERSION = VITE_TAG.slice(1);
const checkout = setup();
const viteDir = path.join(checkout, "packages/vite");
const tarball = pack();
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "bv-package-")));

const registry = http.createServer(async (req, res) => {
  const { origin } = new URL(`http://${req.headers.host}`);
  if (req.url === `/${PACKAGE}`) {
    const manifest = JSON.parse(fs.readFileSync(path.join(packageDir, "package.json"), "utf8"));
    manifest.dist = { tarball: `${origin}/${PACKAGE}/-/${VERSION}.tgz`, integrity: `sha512-${createHash("sha512").update(fs.readFileSync(tarball)).digest("base64")}` };
    return res.setHeader("content-type", "application/json").end(JSON.stringify({ name: PACKAGE, "dist-tags": { latest: VERSION }, versions: { [VERSION]: manifest } }));
  }
  if (req.url === `/${PACKAGE}/-/${VERSION}.tgz`) return res.end(fs.readFileSync(tarball));
  res.writeHead(302, { location: `https://registry.npmjs.org${req.url}` }).end();
});
await new Promise((ok) => registry.listen(0, "127.0.0.1", ok));
const registryUrl = `http://127.0.0.1:${registry.address().port}/`;
const env = { ...process.env, NO_COLOR: "1", FORCE_COLOR: undefined, DEBUG: undefined, npm_config_registry: registryUrl, npm_config_cache: path.join(tmp, "npm-cache"), CI: "1" };

const children = new Set();
/** Runs until it exits, or until its output matches `until`. */
function run(command, args, { cwd, until, more } = {}) {
  const child = spawn(command, args, { cwd, env: { ...env, ...more }, stdio: ["ignore", "pipe", "pipe"], detached: true });
  children.add(child);
  child.stop = () => { try { process.kill(-child.pid, "SIGKILL"); } catch {} children.delete(child); };
  return new Promise((ok, fail) => {
    let output = "";
    const timer = setTimeout(() => { child.stop(); fail(new Error(`${args.join(" ")} took over 60 s:\n${output}`)); }, 60_000);
    for (const stream of [child.stdout, child.stderr]) {
      stream.on("data", (d) => {
        output += stripVTControlCharacters(String(d));
        if (until?.test(output)) done();
      });
    }
    const done = (code = null) => { clearTimeout(timer); ok({ child, code, output, url: /http:\/\/(?:localhost|127\.0\.0\.1):\d+\//.exec(output)?.[0] }); };
    child.once("error", fail);
    child.once("close", (code) => { children.delete(child); done(code); });
  });
}
process.on("exit", () => {
  for (const child of children) child.stop();
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 3 });
});
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(signal, () => process.exit(130));

let failures = 0;
async function check(name, body) {
  try {
    await body();
    console.log(`  ok   ${name}`);
  } catch (e) {
    failures++;
    console.log(`  FAIL ${name}\n${String(e.stack).slice(0, 3000)}`);
  }
}

const FILES = {
  "index.html": '<!doctype html><title>app</title><div id="root"></div><script type="module" src="/main.tsx"></script>',
  "main.tsx": 'import { createRoot } from "react-dom/client";\nimport "./style.css";\nimport { a } from "./a";\ncreateRoot(document.getElementById("root")!).render(<b>{a}</b>);\n',
  "a.ts": 'export const a: string = import.meta.env.MODE;\n',
  "style.css": "body { margin: 0 }\n",
  // The plugin imports `vite` itself, and must get this one.
  "vite.config.ts": 'import react from "@vitejs/plugin-react";\nimport { defineConfig, version, type Plugin } from "vite";\nconst own: Plugin = { name: "own", configResolved() { if (version !== "8.4.5") throw new Error(version) } };\nexport default defineConfig({ plugins: [react(), own] });\n',
};
const project = (name, dependencies) => {
  const dir = path.join(tmp, name);
  fs.mkdirSync(dir);
  for (const [file, text] of Object.entries(FILES)) fs.writeFileSync(path.join(dir, file), text);
  fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ private: true, type: "module", dependencies }));
  return dir;
};
const DEPENDENCIES = { vite: `npm:${PACKAGE}@${VERSION}`, "@vitejs/plugin-react": "^6.0.0", react: "^19.0.0", "react-dom": "^19.0.0" };

const app = project("npm", DEPENDENCIES);
await check('npm takes "vite": "npm:blood-vite@..." as Vite, peer dependencies included', async () => {
  await exec("npm", ["install", "--no-audit", "--no-fund", "--strict-peer-deps"], { cwd: app, env });
  assertOurs(path.join(app, "node_modules/vite"));
  assert.deepEqual(realVites(path.join(app, "node_modules")), []);
  for (const name of ["vite", "blood-vite"]) assert.ok(fs.existsSync(path.join(app, "node_modules/.bin", name)), `no command ${name}`);
});
if (failures) process.exit(1); // nothing below can work

await check("so does pnpm", async () => {
  const dir = project("pnpm", DEPENDENCIES);
  const { packageManager } = JSON.parse(fs.readFileSync(path.join(checkout, "package.json"), "utf8"));
  fs.writeFileSync(path.join(dir, ".npmrc"), `registry=${registryUrl}\n`);
  await exec("npx", ["--yes", packageManager, "install", "--config.strict-peer-dependencies=true", `--store-dir=${path.join(tmp, "pnpm-store")}`], { cwd: dir, env: { ...env, npm_config_cache: process.env.npm_config_cache } });
  assertOurs(path.join(dir, "node_modules/vite"));
  assert.ok(!fs.readdirSync(path.join(dir, "node_modules/.pnpm")).some((d) => d.startsWith("vite@") && !d.includes(PACKAGE)), "pnpm installed real Vite too");
  const { output, code } = await run(path.join(dir, "node_modules/.bin/vite"), ["build"], { cwd: dir });
  assert.equal(code, 0, output);
});

const bin = (name) => path.join(app, "node_modules/.bin", name);
const banner = `${VERSION} (Vite ${VITE_VERSION})`;

await check("--version and --help say blood-vite", async () => {
  for (const name of ["vite", "blood-vite"]) {
    assert.match((await run(bin(name), ["--version"], { cwd: app })).output, new RegExp(`^blood-vite/${banner.replace(/[().]/g, "\\$&")} `));
  }
  assert.match((await run(bin("vite"), ["--help"], { cwd: app })).output, /\$ blood-vite/);
});

await check("npx blood-vite serves a folder where nothing is installed", async () => {
  const dir = path.join(tmp, "npx");
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, "index.html"), "<h1>hello</h1>");
  const { child, output, url } = await run("npx", ["--yes", PACKAGE, "--port", "0"], { cwd: dir, until: /Local:.*\n/ });
  try {
    assert.ok(output.includes(`BLOOD-VITE v${banner}`), output);
    assert.match(await (await fetch(url)).text(), /@vite\/client[^]*hello/);
  } finally {
    child.stop();
  }
});

await check("dev, optimize, build and preview", async () => {
  const evidence = bloodEvidence(path.join(tmp, "dev.blood"));
  const optimize = await run(bin("vite"), ["optimize"], { cwd: app });
  assert.equal(optimize.code, 0, optimize.output);
  assert.ok(fs.existsSync(path.join(app, "node_modules/.vite/deps/_metadata.json")));

  const dev = await run(bin("vite"), ["--port", "0"], { cwd: app, until: /Local:.*\n/, more: { BLOOD_EVIDENCE: evidence.file } });
  try {
    assert.ok(dev.output.includes(`BLOOD-VITE v${banner}`), dev.output);
    const main = await (await fetch(`${dev.url}main.tsx`)).text();
    assert.match(main, /from "\/a\.ts"|\/node_modules\/\.vite\/deps\/react-dom_client/);
    assert.match(main, /jsxDEV/);
    assert.ok([...evidence.read().values()].flat().includes("scan"), "served without Blood");
  } finally {
    dev.child.stop();
  }

  const build = await run(bin("vite"), ["build"], { cwd: app });
  assert.equal(build.code, 0, build.output);
  assert.ok(build.output.includes(`blood-vite v${banner} building`), build.output);
  const preview = await run(bin("vite"), ["preview", "--port", "0"], { cwd: app, until: /Local:.*\n/ });
  try {
    const script = /src="\/(assets\/[^"]+\.js)"/.exec(await (await fetch(preview.url)).text())[1];
    assert.equal(await (await fetch(preview.url + script)).text(), fs.readFileSync(path.join(app, "dist", script), "utf8"));
  } finally {
    preview.child.stop();
  }
});

const [ours, theirs] = [path.join(app, "node_modules/vite"), viteDir];
await check("every export of Vite is there, with the same names in it", async () => {
  const { exports } = JSON.parse(fs.readFileSync(path.join(viteDir, "package.json"), "utf8"));
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(ours, "package.json"), "utf8")).exports, exports);
  const names = async (dir, file) => Object.keys(await import(pathToFileURL(path.join(dir, file)).href)).sort();
  for (const file of Object.values(exports).filter((f) => typeof f === "string" && f.endsWith(".js"))) assert.deepEqual(await names(ours, file), await names(theirs, file), file);
  assert.equal((await import(pathToFileURL(path.join(ours, "dist/node/index.js")).href)).version, VITE_VERSION);
  for (const file of Object.values(exports).filter((f) => typeof f === "string" && f.endsWith(".js"))) assert.ok(fs.existsSync(path.join(ours, file.replace(/js$/, "d.ts"))), `no types for ${file}`);
  // The checkout is built without type declarations.
  const files = (dir) => ["bin", "dist", "misc", "types", "client.d.ts"].flatMap((d) => (fs.statSync(path.join(dir, d)).isFile() ? [d] : fs.readdirSync(path.join(dir, d), { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => path.relative(dir, path.join(e.parentPath, e.name))))).filter((f) => !/^(dist|misc)\/.*\.d\.ts$/.test(f)).sort();
  assert.deepEqual(files(ours), files(theirs));
  assert.equal(fs.readFileSync(path.join(ours, "LICENSE-vite.md"), "utf8"), fs.readFileSync(path.join(theirs, "LICENSE.md"), "utf8"));
});

await check("its types compile", async () => {
  fs.writeFileSync(path.join(app, "types.ts"), `/// <reference types="vite/client" />
import { createServer, defineConfig, type Plugin, type ViteDevServer } from "vite";
import { ModuleRunner } from "vite/module-runner";
import type { CustomEventMap } from "vite/types/customEvent.js";
const plugin: Plugin = { name: "x", transform: { filter: { id: /x/ }, handler: (code) => code } };
export const config = defineConfig({ plugins: [plugin], server: { port: 1 } });
export const server: Promise<ViteDevServer> = createServer();
export const event = (e: CustomEventMap["vite:beforeUpdate"]) => e.updates.length;
export const mode: string = import.meta.env.MODE;
import.meta.hot?.accept();
// @ts-expect-error there is no such option
defineConfig({ servers: {} });
export { ModuleRunner };
`);
  for (const mode of [["nodenext", "nodenext"], ["esnext", "bundler"]]) {
    await exec(process.execPath, [path.join(checkout, "node_modules/typescript/bin/tsc"), "--noEmit", "--strict", "--skipLibCheck", "--target", "es2023", "--lib", "es2023,dom", "--module", mode[0], "--moduleResolution", mode[1], "--typeRoots", path.join(checkout, "node_modules/@types"), "--types", "node", "types.ts"], { cwd: app })
      .catch((e) => assert.fail(e.stdout));
  }
});

// Runs `code` in a process of its own for both packages. `vite` is the package in it.
async function both(code, more = {}) {
  const script = path.join(app, "both.mjs");
  fs.writeFileSync(script, `const vite = await import(process.argv[2]);\n${code}`);
  const results = [];
  for (const dir of [theirs, ours]) {
    const { output, code } = await run(process.execPath, [script, pathToFileURL(path.join(dir, "dist/node/index.js")).href], { cwd: app, more });
    assert.equal(code, 0, output);
    results.push(output);
  }
  return results;
}

await check("text that is not valid Unicode comes out as Vite serves it", async () => {
  const [want, got] = await both(String.raw`
const source = "import '/a.ts';\nexport const s = '\ud800 \udc00 \udfff\ud83d é😀';\nimport('/a.ts'); console.log(import.meta.env.MODE, '\ud800');\n";
const server = await vite.createServer({ configFile: false, logLevel: "silent", optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true, ws: false },
  plugins: [{ name: "v", resolveId: (id) => (id === "/virtual.js" ? id : null), load: (id) => (id === "/virtual.js" ? source : null) }] });
const { code } = await server.transformRequest("/virtual.js");
if (!code.includes("'\ud800 \udc00 \udfff\ud83d é😀'")) throw new Error("the text was changed: " + JSON.stringify(code));
console.log(JSON.stringify(code));
await server.close();`);
  assert.equal(got, want);
});

await check("DEBUG=vite:hmr says what it says in Vite", async () => {
  fs.writeFileSync(path.join(app, "loop-a.js"), 'import { b } from "./loop-b.js";\nexport const a = () => b;\n');
  fs.writeFileSync(path.join(app, "loop-b.js"), 'import { a } from "./loop-a.js";\nexport const b = () => a;\nimport.meta.hot.accept();\n');
  fs.writeFileSync(path.join(app, "main.js"), 'import "./unseen.js";\n');
  fs.writeFileSync(path.join(app, "unseen.js"), "");
  const [want, got] = await both(`
const server = await vite.createServer({ configFile: false, optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true, ws: false, watch: null, preTransformRequests: false } });
for (const file of ["loop-a.js", "loop-b.js", "main.js"]) await server.transformRequest("/" + file);
for (const file of ["loop-a.js", "loop-b.js", "unseen.js"]) {
  server.watcher.emit("change", vite.normalizePath(process.cwd() + "/" + file));
  await new Promise((ok) => setTimeout(ok, 200));
}
await server.close();`, { DEBUG: "vite:hmr" });
  const clean = (log) => log.replace(/\+\d+ms/g, "").replace(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, "").replace(/\d+:\d\d:\d\d [AP]M/g, "").replace(/ +$/gm, "");
  assert.equal(clean(got), clean(want));
  assert.match(got, /circular imports detected: .*loop-a\.js -> .*loop-b\.js|circular imports detected: .*loop-b\.js -> .*loop-a\.js/);
  assert.match(got, /stop propagation because not analyzed: .*unseen\.js/);
});

await check("a missing or broken engine is a clear error, never JavaScript instead", async () => {
  const wasm = path.join(app, "node_modules/vite/blood/engine.wasm");
  const good = fs.readFileSync(wasm);
  const ask = async () => {
    const server = await run(bin("vite"), ["--port", "0"], { cwd: app, until: /Local:.*\n/ });
    try {
      const res = await fetch(`${server.url}main.tsx`);
      return [res.status, await res.text()];
    } finally {
      server.child.stop();
    }
  };
  try {
    fs.rmSync(wasm);
    const [status, text] = await ask();
    assert.equal(status, 500);
    assert.match(text, /Blood engine failed.*engine\.wasm is missing, install blood-vite again/);
    fs.writeFileSync(wasm, good.subarray(0, 1000));
    const [brokenStatus, brokenText] = await ask();
    assert.equal(brokenStatus, 500);
    assert.match(brokenText, /Blood engine failed/);
  } finally {
    fs.writeFileSync(wasm, good);
  }
  assert.equal((await ask())[0], 200);
});

registry.close();
console.log(failures ? `\n${failures} FAILED` : "\nAll checks of the package pass.");
process.exit(failures ? 1 : 0);
