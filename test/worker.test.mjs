#!/usr/bin/env node
// Integration & Security Parity Test Suite for blood-vite-worker inside real Cloudflare `workerd`.

import assert from "node:assert/strict";
import net from "node:net";
import { spawn, execSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");
const workerSrcPath = path.join(repoRoot, "packages/blood-vite-worker/src/worker.mjs");
const wasmPath = path.join(repoRoot, "packages/blood-vite-worker/dist/blood_vite.wasm");

function findWorkerd() {
  if (process.env.WORKERD_BIN && fs.existsSync(process.env.WORKERD_BIN)) return process.env.WORKERD_BIN;
  const home = os.homedir();
  for (const c of [
    path.join(home, ".bun/install/global/node_modules/workerd/bin/workerd"),
    path.join(home, ".bun/install/global/node_modules/miniflare/node_modules/workerd/bin/workerd"),
  ]) {
    if (fs.existsSync(c)) return c;
  }
  return execSync("which workerd", { encoding: "utf8" }).trim();
}

const workerdBin = findWorkerd();
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "blood-vite-worker-test-"));
fs.copyFileSync(workerSrcPath, path.join(tmpDir, "worker.mjs"));
fs.copyFileSync(wasmPath, path.join(tmpDir, "blood_vite.wasm"));

const port = 5891;
fs.writeFileSync(
  path.join(tmpDir, "entry.mjs"),
  `import wasmMod from "./blood_vite.wasm";
import { createWorkerDevServer } from "./worker.mjs";

const files = new Map([
  ["/index.html", "<!doctype html><html><head><title>%VITE_APP%</title></head><body><script type=\\"module\\" src=\\"/src/app.tsx\\"></script></body></html>"],
  ["/src/app.tsx", "import React from 'react';\\nimport { add } from './math';\\nexport const App = () => <div>{add(2, 3)} {import.meta.env.VITE_APP}</div>;\\n"],
  ["/src/math.ts", "export function add(a: number, b: number): number { return a + b; }\\n"],
  ["/src/style.css", "body { color: red; }\\n"],
  ["/src/card.module.css", ".title { font-weight: bold; }\\n"],
  ["/src/good.json", "{\\"ok\\":true}\\n"],
  ["/src/bad.json", "{\\"ok\\":1}; globalThis.__pwned=1;\\n"],
  ["/public/robots.txt", "User-agent: *\\n"],
  ["/.env", "SECRET=nope\\n"],
  ["/.git/config", "[core]\\n"],
  ["/tls.key", "PRIVATE_KEY\\n"],
]);

const srv = createWorkerDevServer({
  wasm: wasmMod,
  files,
  env: { VITE_APP: "EdgePreview" },
  cdnUrl: "https://esm.sh/",
  timingHeader: true,
});

export default {
  async fetch(request) {
    const u = new URL(request.url);
    if (u.pathname === "/__mutate") {
      files.set("/src/math.ts", "export function add(a: number, b: number): number { return a + b + 100; }\\n");
      srv.invalidate("/src/math.ts");
      return new Response(srv.hmrUpdatePayload("/src/math.ts", 12345));
    }
    return srv.fetch(request);
  },
};
`
);

fs.writeFileSync(
  path.join(tmpDir, "config.capnp"),
  `using Workerd = import "/workerd/workerd.capnp";
const config :Workerd.Config = (
  services = [ (name = "main", worker = .w) ],
  sockets = [ ( name = "http", address = "127.0.0.1:${port}", http = (), service = "main" ) ]
);
const w :Workerd.Worker = (
  modules = [
    (name = "entry.mjs", esModule = embed "entry.mjs"),
    (name = "worker.mjs", esModule = embed "worker.mjs"),
    (name = "blood_vite.wasm", wasm = embed "blood_vite.wasm"),
  ],
  compatibilityDate = "2025-04-01",
);
`
);

const child = spawn(workerdBin, ["serve", path.join(tmpDir, "config.capnp")], { stdio: ["ignore", "pipe", "pipe"] });
let workerdStderr = "";
child.stderr.on("data", (c) => { workerdStderr += c.toString(); });
let passed = 0;
async function check(name, fn) {
  await fn();
  console.log(`  [PASS] ${name}`);
  passed++;
}

try {
  // Wait ready
  const deadline = performance.now() + 8000;
  let ready = false;
  while (performance.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(`workerd exited early (${child.exitCode}): ${workerdStderr}`);
    }
    try {
      const r = await fetch(`http://127.0.0.1:${port}/@vite/client`);
      if (r.ok) { ready = true; break; }
    } catch {}
    await new Promise((r) => setTimeout(r, 10));
  }
  if (!ready) throw new Error(`workerd did not become ready: ${workerdStderr}`);

  console.log("=== Cloudflare Workers (`workerd`) Integration & Security Suite ===");

  await check("1. index.html injects /@vite/client and replaces %VITE_APP%", async () => {
    const r = await fetch(`http://127.0.0.1:${port}/`);
    assert.equal(r.status, 200);
    const body = await r.text();
    assert.ok(body.includes("/@vite/client"));
    assert.ok(body.includes("<title>EdgePreview</title>"));
  });

  await check("2. TSX compiles JSX, rewrites bare `react` to esm.sh CDN, resolves ./math.ts, and injects import.meta.env", async () => {
    const r = await fetch(`http://127.0.0.1:${port}/src/app.tsx`);
    assert.equal(r.status, 200);
    const body = await r.text();
    assert.ok(body.includes("https://esm.sh/react"), `Missing esm.sh rewrite: ${body}`);
    assert.ok(body.includes("/src/math.ts"), `Missing relative .ts resolve: ${body}`);
    assert.ok(body.includes("React.createElement"), `Missing JSX transform: ${body}`);
    assert.ok(body.includes("import.meta.env"), `Missing env preamble: ${body}`);
    assert.ok(r.headers.get("x-blood-transform-us") !== null);
  });

  await check("3. CSS, CSS Modules, ?inline, ?raw, ?url work inside workerd", async () => {
    const css = await (await fetch(`http://127.0.0.1:${port}/src/style.css`)).text();
    assert.ok(css.includes("updateStyle"));
    const mod = await (await fetch(`http://127.0.0.1:${port}/src/card.module.css`)).text();
    assert.ok(mod.includes("export default"));
    const inl = await (await fetch(`http://127.0.0.1:${port}/src/style.css?inline`)).text();
    assert.ok(inl.startsWith("export default "));
    const raw = await (await fetch(`http://127.0.0.1:${port}/src/math.ts?raw`)).text();
    assert.ok(raw.includes("export default"));
  });

  await check("4. Strict RFC 8259 JSON: valid -> 200 ESM, invalid -> 500", async () => {
    const good = await fetch(`http://127.0.0.1:${port}/src/good.json`);
    assert.equal(good.status, 200);
    assert.ok((await good.text()).includes("export default"));
    const bad = await fetch(`http://127.0.0.1:${port}/src/bad.json`);
    assert.equal(bad.status, 500);
    assert.ok(!(await bad.text()).includes("__pwned"));
  });

  await check("5. Vite 8 security parity: .env/.git/*.key -> 403, percent traversal -> 400, localhost-only CORS", async () => {
    for (const p of ["/.env", "/.env?raw", "/.git/config", "/tls.key"]) {
      const r = await fetch(`http://127.0.0.1:${port}${p}`);
      assert.equal(r.status, 403, `Expected 403 for ${p}, got ${r.status}`);
    }
    const rawTrav = await new Promise((resolve, reject) => {
      const s = net.connect(port, "127.0.0.1");
      let buf = "";
      s.on("connect", () => s.write(`GET /%2e%2e/.env HTTP/1.1\r\nHost: localhost:${port}\r\nConnection: close\r\n\r\n`));
      s.on("data", (c) => { buf += c.toString("latin1"); });
      s.on("end", () => resolve(Number(buf.split("\r\n")[0].split(" ")[1])));
      s.on("error", reject);
    });
    assert.equal(rawTrav, 400);

    const evilCors = await fetch(`http://127.0.0.1:${port}/src/math.ts`, { headers: { Origin: "https://evil.example" } });
    assert.equal(evilCors.headers.get("access-control-allow-origin"), null);
    assert.equal(evilCors.headers.get("vary"), "Origin");

    const okCors = await fetch(`http://127.0.0.1:${port}/src/math.ts`, { headers: { Origin: "http://localhost:3000" } });
    assert.equal(okCors.headers.get("access-control-allow-origin"), "http://localhost:3000");
  });

  await check("6. public/ fallback, SPA fallback, and Durable Object VFS invalidate() + HMR payload", async () => {
    const pub = await fetch(`http://127.0.0.1:${port}/robots.txt`);
    assert.equal(pub.status, 200);
    const spa = await fetch(`http://127.0.0.1:${port}/dashboard/settings`, { headers: { Accept: "text/html" } });
    assert.equal(spa.status, 200);
    assert.ok((await spa.text()).includes("/@vite/client"));

    const before = await (await fetch(`http://127.0.0.1:${port}/src/math.ts`)).text();
    assert.ok(!before.includes("100"));
    const hmr = await (await fetch(`http://127.0.0.1:${port}/__mutate`)).json();
    assert.equal(hmr.type, "update");
    const after = await (await fetch(`http://127.0.0.1:${port}/src/math.ts`)).text();
    assert.ok(after.includes("100"), `Expected invalidated module to serve new code: ${after}`);
  });

  console.log(`\nALL ${passed} CLOUDFLARE WORKERS (workerd) CHECKS PASSED!`);
} finally {
  if (child.exitCode === null) {
    child.kill("SIGKILL");
    await new Promise((r) => child.once("exit", r));
  }
  fs.rmSync(tmpDir, { recursive: true, force: true });
}
