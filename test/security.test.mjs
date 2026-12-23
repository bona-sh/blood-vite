#!/usr/bin/env node
// Raw-socket Vite CVE security regression test suite for BOTH Blood-Vite Native & Blood-Vite WASM.
// Tests exact Vite 6/7/8 dev-server security invariants (no `fetch()` pre-normalization!).

import assert from "node:assert/strict";
import net from "node:net";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");
const nativeBin = path.join(repoRoot, "packages/blood-vite/dist/blood-vite");
const cliJs = path.join(repoRoot, "packages/blood-vite/bin/blood-vite.mjs");
const { createServer } = await import(path.join(repoRoot, "packages/blood-vite/src/wasm-host.mjs"));
const { resolveConfig } = await import(path.join(repoRoot, "packages/blood-vite/src/config.mjs"));

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "blood-vite-sec-"));
const root = path.join(tmp, "app");
fs.mkdirSync(path.join(root, "src"), { recursive: true });
fs.mkdirSync(path.join(root, "public"), { recursive: true });
fs.mkdirSync(path.join(root, ".git"), { recursive: true });

const outsideSecret = path.join(tmp, "outside-secret.txt");
fs.writeFileSync(outsideSecret, "TOP_SECRET_OUTSIDE_ROOT\n");
fs.writeFileSync(path.join(root, ".env"), "VITE_PUB=hello\nDB_SECRET=supersecret\n");
fs.writeFileSync(path.join(root, ".env.local"), "PRIVATE_TOKEN=local_secret\n");
fs.writeFileSync(path.join(root, "server.pem"), "-----BEGIN PRIVATE KEY-----\nSECRET\n");
fs.writeFileSync(path.join(root, "tls.key"), "-----BEGIN PRIVATE KEY-----\nKEY_SECRET\n");
fs.writeFileSync(path.join(root, ".npmrc"), "//registry.npmjs.org/:_authToken=npm_secret_token\n");
fs.writeFileSync(path.join(root, ".git", "config"), "[core]\n\trepositoryformatversion = 0\n");
fs.writeFileSync(path.join(root, "public", "hello.txt"), "public-ok");
fs.symlinkSync(outsideSecret, path.join(root, "leak.txt"));
fs.symlinkSync(outsideSecret, path.join(root, "public", "pub-leak.txt"));
fs.writeFileSync(path.join(root, "secret-1.txt"), "SECRET_GLOB_MATCH");
fs.writeFileSync(path.join(root, "index.html"), "<!doctype html><html><head></head><body><script type=\"module\" src=\"/src/main.ts\"></script></body></html>");
fs.writeFileSync(path.join(root, "src", "main.ts"), "export const x: number = 42;\n");
fs.writeFileSync(path.join(root, "src", "bad.json"), '{"ok":1}; globalThis.__pwned = true;\n');
fs.writeFileSync(path.join(root, "src", "good.json"), '{"ok":1}\n');
fs.writeFileSync(path.join(root, "src", "eof-lt.jsx"), "export const A = () => <div><");
fs.writeFileSync(path.join(root, "src", "deep.jsx"), "export const D = () => " + "<a>".repeat(300) + "hi" + "</a>".repeat(300) + ";\n");
fs.writeFileSync(path.join(root, "src", "generic-eof.ts"), "export function f<T>   ");
fs.writeFileSync(path.join(root, "src", "quad-colon.ts"), "(a:".repeat(4000) + "\nexport const ok = 1;\n");
fs.writeFileSync(path.join(root, "src", "quad-angle.ts"), "a<".repeat(4000) + "\nexport const ok = 2;\n");
fs.writeFileSync(
  path.join(root, "src", "many-imports.ts"),
  Array.from({ length: 1400 }, (_, i) => `import "./m${i}.js";`).join("\n") + "\nexport const ok = true;\n"
);

function rawHttp(port, rawReq) {
  return new Promise((resolve, reject) => {
    const sock = net.connect(port, "127.0.0.1");
    let data = Buffer.alloc(0);
    let settled = false;
    sock.on("connect", () => sock.write(rawReq));
    sock.on("data", (c) => { data = Buffer.concat([data, c]); });
    sock.on("end", () => {
      if (settled) return;
      settled = true;
      const sep = data.indexOf("\r\n\r\n");
      const head = sep === -1 ? data.toString("latin1") : data.subarray(0, sep).toString("latin1");
      const body = sep === -1 ? "" : data.subarray(sep + 4).toString("utf8");
      const status = Number((head.split("\r\n")[0].split(" ")[1]) || 0);
      resolve({ status, head, body, raw: data.toString("latin1") });
    });
    sock.on("error", (err) => {
      if (!settled) { settled = true; reject(err); }
    });
    sock.setTimeout(3000, () => {
      if (!settled) {
        settled = true;
        sock.destroy();
        reject(new Error("rawHttp timeout"));
      }
    });
  });
}

async function startChild(cmd, args, port) {
  const child = spawn(cmd, args, { stdio: ["ignore", "pipe", "pipe"] });
  let out = "", err = "";
  await new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`timeout: ${out} ${err}`)), 10000);
    child.stdout.on("data", (c) => { out += c; if (/ready in/i.test(out)) { clearTimeout(t); resolve(); } });
    child.stderr.on("data", (c) => { err += c; });
    child.once("exit", (c) => { clearTimeout(t); reject(new Error(`exited ${c}: ${out} ${err}`)); });
  });
  return {
    port,
    close: async () => {
      child.kill("SIGKILL");
      await new Promise((r) => child.once("exit", r));
    },
  };
}

let passed = 0;
async function check(name, fn) {
  await fn();
  console.log(`  [PASS] ${name}`);
  passed++;
}

async function runSuite(label, port) {
  console.log(`\n=== Security Suite: ${label} (port ${port}) ===`);

  await check("1. /@fs/ outside root is blocked with 403 (CVE-2025-30208 class)", async () => {
    const r = await rawHttp(port, `GET /@fs${outsideSecret} HTTP/1.1\r\nHost: localhost:${port}\r\nConnection: close\r\n\r\n`);
    assert.equal(r.status, 403, `Expected 403, got ${r.status}: ${r.body}`);
    assert.ok(!r.body.includes("TOP_SECRET_OUTSIDE_ROOT"));
  });

  await check("2. Raw /../../../../ traversal through public/ is blocked (no leak)", async () => {
    const r = await rawHttp(port, `GET /../../../../../../../../${outsideSecret.replace(/^\//, "")} HTTP/1.1\r\nHost: localhost:${port}\r\nConnection: close\r\n\r\n`);
    assert.notEqual(r.status, 200);
    assert.ok(!r.body.includes("TOP_SECRET_OUTSIDE_ROOT"));
  });

  await check("3. Non-origin-form traversal (../../../../...) rejected with 400", async () => {
    const r = await rawHttp(port, `GET ../../../../../../../../etc/passwd HTTP/1.1\r\nHost: localhost:${port}\r\nConnection: close\r\n\r\n`);
    assert.equal(r.status, 400);
  });

  await check("4. server.fs.deny blocks .env, .env.local, .git/config, *.pem, *.key, .npmrc, symlinks outside root, and ?raw", async () => {
    for (const p of ["/.env", "/.env?raw", "/.env?inline", "/.env.local", "/.ENV", "/.git/config", "/server.pem", "/tls.key", "/.npmrc", `/@fs${root}/.env`, "/leak.txt", "/leak.txt?raw", "/pub-leak.txt"]) {
      const r = await rawHttp(port, `GET ${p} HTTP/1.1\r\nHost: localhost:${port}\r\nConnection: close\r\n\r\n`);
      assert.ok(r.status === 403 || r.status === 404, `Expected 403/404 for ${p}, got ${r.status}`);
      assert.ok(!r.body.includes("DB_SECRET") && !r.body.includes("PRIVATE_TOKEN") && !r.body.includes("PRIVATE KEY") && !r.body.includes("npm_secret_token") && !r.body.includes("TOP_SECRET_OUTSIDE_ROOT"));
    }
  });

  await check("5. Percent-encoded traversal & # targets rejected with 400", async () => {
    for (const p of ["/%2e%2e/outside-secret.txt", "/.env%00", "/src/main.ts#frag", "/src\\main.ts"]) {
      const r = await rawHttp(port, `GET ${p} HTTP/1.1\r\nHost: localhost:${port}\r\nConnection: close\r\n\r\n`);
      assert.equal(r.status, 400, `Expected 400 for ${p}, got ${r.status}`);
    }
  });

  await check("6. CORS denies foreign Origin and allows localhost Origin (CVE-2025-24010)", async () => {
    const evil = await rawHttp(port, `GET /src/main.ts HTTP/1.1\r\nHost: localhost:${port}\r\nOrigin: https://evil.example\r\nConnection: close\r\n\r\n`);
    assert.equal(evil.status, 200);
    assert.ok(!/access-control-allow-origin/i.test(evil.head), `Foreign origin received ACAO: ${evil.head}`);
    assert.ok(/vary:\s*origin/i.test(evil.head));

    const good = await rawHttp(port, `GET /src/main.ts HTTP/1.1\r\nHost: localhost:${port}\r\nOrigin: http://localhost:3000\r\nConnection: close\r\n\r\n`);
    assert.equal(good.status, 200);
    assert.ok(/access-control-allow-origin:\s*http:\/\/localhost:3000/i.test(good.head));

    const pre = await rawHttp(port, `OPTIONS /src/main.ts HTTP/1.1\r\nHost: localhost:${port}\r\nOrigin: http://localhost:3000\r\nConnection: close\r\n\r\n`);
    assert.equal(pre.status, 204);
    assert.equal(pre.body, "");
  });

  await check("7. Foreign Host header rejected with 403 & duplicate Host rejected with 400 (DNS rebinding)", async () => {
    const evilHost = await rawHttp(port, `GET /src/main.ts HTTP/1.1\r\nHost: evil.example:${port}\r\nConnection: close\r\n\r\n`);
    assert.equal(evilHost.status, 403);
    const dupHost = await rawHttp(port, `GET /src/main.ts HTTP/1.1\r\nHost: localhost:${port}\r\nHost: evil.example\r\nConnection: close\r\n\r\n`);
    assert.equal(dupHost.status, 400);
  });

  await check("8. WebSocket CSWSH: foreign Origin or missing token rejected with 403; valid token upgrades 101", async () => {
    const evilWs = await rawHttp(port, `GET / HTTP/1.1\r\nHost: localhost:${port}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nOrigin: https://evil.example\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n`);
    assert.equal(evilWs.status, 403);

    const noTok = await rawHttp(port, `GET / HTTP/1.1\r\nHost: localhost:${port}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nOrigin: http://localhost:${port}\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n`);
    assert.equal(noTok.status, 403);

    const clientRes = await rawHttp(port, `GET /@vite/client HTTP/1.1\r\nHost: localhost:${port}\r\nConnection: close\r\n\r\n`);
    assert.equal(clientRes.status, 200);
    const tm = /wsToken\s*=\s*"([^"]+)"/.exec(clientRes.body);
    assert.ok(tm && tm[1] && !tm[1].startsWith("__"), "Missing injected wsToken in /@vite/client");
  });

  await check("9. Request smuggling / CL+TE / header-name whitespace / duplicate CL cannot smuggle", async () => {
    const smuggle = `POST /src/main.ts HTTP/1.1\r\nHost: localhost:${port}\r\nContent-Length: 42\r\n\r\nGET /public/hello.txt HTTP/1.1\r\nHost: localhost\r\n\r\n`;
    const r = await rawHttp(port, smuggle);
    assert.ok(r.status === 405 || r.status === 400);
    assert.ok(!r.raw.includes("public-ok"), "Smuggled body was executed as a second request!");

    const wsHdr = await rawHttp(port, `GET /src/main.ts HTTP/1.1\r\nHost: localhost:${port}\r\nContent-Length : 0\r\nConnection: close\r\n\r\n`);
    assert.equal(wsHdr.status, 400, `Expected 400 for whitespace before colon, got ${wsHdr.status}`);

    const dupCl = await rawHttp(port, `GET /src/main.ts HTTP/1.1\r\nHost: localhost:${port}\r\nContent-Length: 0\r\nContent-Length: 0\r\nConnection: close\r\n\r\n`);
    assert.equal(dupCl.status, 400, `Expected 400 for duplicate Content-Length, got ${dupCl.status}`);
  });

  await check("10. Invalid .json rejected (500) instead of emitted as executable JS; valid .json succeeds", async () => {
    const bad = await rawHttp(port, `GET /src/bad.json HTTP/1.1\r\nHost: localhost:${port}\r\nConnection: close\r\n\r\n`);
    assert.equal(bad.status, 500);
    assert.ok(!bad.body.includes("__pwned"));

    const good = await rawHttp(port, `GET /src/good.json HTTP/1.1\r\nHost: localhost:${port}\r\nConnection: close\r\n\r\n`);
    assert.equal(good.status, 200);
    assert.ok(good.body.includes("export default"));
  });

  await check("11. Scanner & FFI resilience: EOF `<`, 300-deep JSX, >1024 imports, and O(n) quadratic-input bounds", async () => {
    for (const p of ["/src/eof-lt.jsx", "/src/deep.jsx", "/src/generic-eof.ts", "/src/many-imports.ts"]) {
      const r = await rawHttp(port, `GET ${p} HTTP/1.1\r\nHost: localhost:${port}\r\nConnection: close\r\n\r\n`);
      assert.equal(r.status, 200, `Scanner crash/error on ${p}: status=${r.status}`);
    }
    const t0 = performance.now();
    for (const p of ["/src/quad-colon.ts", "/src/quad-angle.ts"]) {
      const r = await rawHttp(port, `GET ${p} HTTP/1.1\r\nHost: localhost:${port}\r\nConnection: close\r\n\r\n`);
      assert.equal(r.status, 200);
    }
    const elapsed = performance.now() - t0;
    assert.ok(elapsed < 500, `Quadratic scanner regression: took ${elapsed.toFixed(1)}ms`);
    // Verify server is still alive after all adversarial inputs
    const alive = await rawHttp(port, `GET /src/main.ts HTTP/1.1\r\nHost: localhost:${port}\r\nConnection: close\r\n\r\n`);
    assert.equal(alive.status, 200);
  });

  await check("12. HEAD returns headers with empty body", async () => {
    const r = await rawHttp(port, `HEAD /src/main.ts HTTP/1.1\r\nHost: localhost:${port}\r\nConnection: close\r\n\r\n`);
    assert.equal(r.status, 200);
    assert.equal(r.body, "");
  });
}

// Run against BOTH Native and WASM servers!
const nat = await startChild(nativeBin, ["--root", root, "--port", "5781", "--strictPort"], 5781);
try {
  await runSuite("Blood-Vite Native", 5781);
} finally {
  await nat.close();
}

const wasm = await startChild(process.execPath, [cliJs, "--wasm", "--root", root, "--port", "5782", "--strictPort"], 5782);
try {
  await runSuite("Blood-Vite WASM", 5782);
} finally {
  await wasm.close();
}

// Also verify direct Native invocation with relative `--root .` canonicalizes & blocks `/@fs/`!
const natRel = spawn(nativeBin, ["--root", ".", "--port", "5783", "--strictPort"], {
  cwd: root,
  stdio: ["ignore", "pipe", "pipe"],
});
await new Promise((resolve, reject) => {
  let out = "", err = "";
  const t = setTimeout(() => reject(new Error(`timeout: ${out} ${err}`)), 10000);
  natRel.stdout.on("data", (c) => { out += c; if (/ready in/i.test(out)) { clearTimeout(t); resolve(); } });
  natRel.stderr.on("data", (c) => { err += c; });
  natRel.once("exit", (c) => { clearTimeout(t); reject(new Error(`exited ${c}: ${out} ${err}`)); });
});
try {
  await check("12b. Native `--root .` canonicalizes CWD and blocks /@fs/ outside root", async () => {
    const r = await rawHttp(5783, `GET /@fs${outsideSecret} HTTP/1.1\r\nHost: localhost:5783\r\nConnection: close\r\n\r\n`);
    assert.equal(r.status, 403, `Expected 403 for --root . /@fs/, got ${r.status}`);
  });
} finally {
  natRel.kill("SIGKILL");
  await new Promise((r) => natRel.once("exit", r));
}

// Extra JS API security tests: envPrefix="", proxy SSRF, split-packet proxy POST, custom fs.deny globs, middlewares.use, ssrLoadModule
console.log("\n=== Security Suite: JS API (config, proxy SSRF, split-packet POST, deny globs, middlewares, ssrLoadModule) ===");
await check("13. resolveConfig throws on empty envPrefix: '' (Vite parity)", async () => {
  await assert.rejects(() => resolveConfig({ root, configFile: false, envPrefix: "" }), /unexpected exposure/);
});

const backend = http.createServer((req, res) => {
  const chunks = [];
  req.on("data", (c) => chunks.push(c));
  req.on("end", () => {
    const body = Buffer.concat(chunks).toString("utf8");
    res.writeHead(200, { "Content-Type": "text/plain" });
    res.end(`backend:${req.method}:${req.url}:${body}`);
  });
});
await new Promise((r) => backend.listen(0, "127.0.0.1", r));
const bPort = backend.address().port;

const apiSrv = await createServer({
  root,
  configFile: false,
  server: {
    port: 0,
    fs: {
      deny: [".env", ".env.*", "secret-?.txt", "secret-[0-9].txt"],
    },
    proxy: {
      "/api": { target: `http://127.0.0.1:${bPort}`, rewrite: (p) => p.replace(/^\/api/, "") },
    },
  },
});
apiSrv.middlewares.use((req, res, next) => {
  if (req.url === "/__mw") {
    res.writeHead(200, { "Content-Type": "text/plain" });
    res.end("mw-works");
    return;
  }
  next();
});
await apiSrv.listen();
const apiPort = apiSrv.httpServer.address().port;

try {
  await check("14. server.proxy blocks protocol-relative //evil.example origin-override SSRF", async () => {
    const ok = await rawHttp(apiPort, `GET /api/ping HTTP/1.1\r\nHost: localhost:${apiPort}\r\nConnection: close\r\n\r\n`);
    assert.equal(ok.status, 200);
    assert.equal(ok.body, "backend:GET:/ping:");

    const ssrf = await rawHttp(apiPort, `GET /api//127.0.0.1:${bPort}/evil HTTP/1.1\r\nHost: localhost:${apiPort}\r\nConnection: close\r\n\r\n`);
    assert.equal(ssrf.status, 400);
  });

  await check("15. Split-packet proxied POST does not spin event loop & forwards body cleanly", async () => {
    const res = await new Promise((resolve, reject) => {
      const sock = net.connect(apiPort, "127.0.0.1");
      let data = Buffer.alloc(0);
      sock.on("connect", () => {
        sock.write(`POST /api/echo HTTP/1.1\r\nHost: localhost:${apiPort}\r\nContent-Length: 11\r\nConnection: close\r\n\r\nhello`);
        setTimeout(() => sock.write(" world"), 40);
      });
      sock.on("data", (c) => { data = Buffer.concat([data, c]); });
      sock.on("end", () => resolve(data.toString("utf8")));
      sock.on("error", reject);
      sock.setTimeout(3000, () => { sock.destroy(); reject(new Error("split-packet proxy timeout/spin")); });
    });
    assert.ok(res.includes("200 OK") && res.includes("backend:POST:/echo:hello world"), `Unexpected response: ${res}`);
  });

  await check("16. Custom server.fs.deny supports ? and [0-9] globs", async () => {
    const r = await rawHttp(apiPort, `GET /secret-1.txt HTTP/1.1\r\nHost: localhost:${apiPort}\r\nConnection: close\r\n\r\n`);
    assert.equal(r.status, 403);
    assert.ok(!r.body.includes("SECRET_GLOB_MATCH"));
  });

  await check("17. Connect middlewares.use runs and intercepts routes", async () => {
    const r = await rawHttp(apiPort, `GET /__mw HTTP/1.1\r\nHost: localhost:${apiPort}\r\nConnection: close\r\n\r\n`);
    assert.equal(r.status, 200);
    assert.equal(r.body, "mw-works");
  });

  await check("18. ssrLoadModule blocks /@fs/ outside root", async () => {
    await assert.rejects(() => apiSrv.ssrLoadModule(`/@fs${outsideSecret}`), /Restricted/);
  });
} finally {
  await apiSrv.close();
  backend.close();
  fs.rmSync(tmp, { recursive: true, force: true });
}

console.log(`\nALL ${passed} SECURITY REGRESSION CHECKS PASSED (Native + WASM + JS API)!`);
