#!/usr/bin/env node
// End-to-end drop-in Vite & npm install verification suite.
// 1. Packs `packages/blood-vite` with `npm pack`
// 2. Installs the tarball into a fresh temp Vite project via `npm install`
// 3. Verifies EVERY drop-in Vite dev server feature across WASM/JS API and Native Blood binary!

import assert from "node:assert/strict";
import { execSync, spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const pkgDir = path.join(repoRoot, "packages/blood-vite");
const nativeBin = path.join(pkgDir, "dist/blood-vite");

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "blood-vite-e2e-"));
let tgzPath = null;

async function testWsHandshake(port) {
  return new Promise((resolve, reject) => {
    const sock = net.connect(port, "127.0.0.1");
    let buf = Buffer.alloc(0);
    sock.on("connect", () => {
      sock.write(
        `GET / HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Protocol: vite-hmr\r\n\r\n`
      );
    });
    sock.on("data", (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      const sep = buf.indexOf("\r\n\r\n");
      if (sep !== -1 && buf.length > sep + 6) {
        const hdr = buf.subarray(0, sep).toString("utf8");
        const frame = buf.subarray(sep + 4);
        assert(hdr.includes("101 Switching Protocols"), `Expected 101, got: ${hdr}`);
        assert(hdr.includes("s3pPLMBiTxaQ9kYGzzhZRbK+xOo="), `Bad Sec-WebSocket-Accept: ${hdr}`);
        assert.equal(frame[0], 0x81, "Expected WebSocket text frame opcode 0x81");
        const payload = frame.subarray(2, 2 + frame[1]).toString("utf8");
        assert.equal(payload, '{"type":"connected"}');
        sock.destroy();
        resolve();
      }
    });
    sock.on("error", reject);
  });
}

try {
  // 1. Pack blood-vite tarball
  const packOut = execSync("npm pack --json", { cwd: pkgDir, encoding: "utf8" });
  const [{ filename, size, unpackedSize }] = JSON.parse(packOut);
  tgzPath = path.join(pkgDir, filename);
  console.log(`✓ npm pack created ${filename} (${(size / 1024).toFixed(1)} KB packed / ${(unpackedSize / 1024).toFixed(1)} KB unpacked)`);

  // 2. Create a realistic test Vite app & install blood-vite from the packed tarball!
  fs.mkdirSync(path.join(tmpDir, "src/mods"), { recursive: true });
  fs.mkdirSync(path.join(tmpDir, "public"), { recursive: true });
  fs.mkdirSync(path.join(tmpDir, "node_modules/fake-cjs"), { recursive: true });

  fs.writeFileSync(
    path.join(tmpDir, "package.json"),
    JSON.stringify({ name: "e2e-app", type: "module", private: true }, null, 2)
  );
  execSync(`npm install --no-audit --no-fund ${JSON.stringify(tgzPath)}`, { cwd: tmpDir, stdio: "pipe" });
  assert(fs.existsSync(path.join(tmpDir, "node_modules/.bin/blood-vite")), "blood-vite bin missing");
  assert(!fs.existsSync(path.join(tmpDir, "node_modules/.bin/vite")), "must not register a `vite` bin: it shadows the real Vite and breaks `vite build`");
  console.log("✓ npm install blood-vite.tgz succeeded (zero dependencies, bin registered, `vite` left alone)");

  // Populate realistic Vite app files
  fs.mkdirSync(path.join(tmpDir, "node_modules/fake-cjs"), { recursive: true });
  fs.writeFileSync(path.join(tmpDir, ".env"), 'VITE_APP_NAME="BloodDropIn"\nSECRET_TOKEN=nope\n');
  fs.writeFileSync(path.join(tmpDir, "public/robots.txt"), "User-agent: *\nAllow: /\n");
  fs.writeFileSync(
    path.join(tmpDir, "node_modules/fake-cjs/package.json"),
    JSON.stringify({ name: "fake-cjs", main: "index.js" })
  );
  fs.writeFileSync(
    path.join(tmpDir, "node_modules/fake-cjs/index.js"),
    "exports.answer = 42;\n"
  );
  fs.writeFileSync(
    path.join(tmpDir, "index.html"),
    '<!doctype html><html><head><title>%VITE_APP_NAME%</title></head><body><div id="root"></div><script type="module" src="/src/App.tsx"></script></body></html>'
  );
  fs.writeFileSync(
    path.join(tmpDir, "src/Button.module.css"),
    ".btn { color: #ef4444; }\n.primary:hover { opacity: 0.8; }\n"
  );
  fs.writeFileSync(path.join(tmpDir, "src/mods/a.ts"), "export const a: number = 1;\n");
  fs.writeFileSync(path.join(tmpDir, "src/mods/b.ts"), "export const b: number = 2;\n");
  fs.writeFileSync(
    path.join(tmpDir, "src/App.tsx"),
    `import styles from "@/Button.module.css"
import { answer } from "fake-cjs"
export interface Props { name: string }
const mods = import.meta.glob("./mods/*.ts")
export function App(p: Props) {
  const ver = __APP_VER__
  const envName = import.meta.env.VITE_APP_NAME
  return <button className={styles.btn} disabled>{envName} {p.name} {ver} {answer} {Object.keys(mods).length}</button>
}
`
  );

  // Start a tiny local API backend to verify `server.proxy`
  const apiServer = http.createServer((req, res) => {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ proxiedPath: req.url }));
  });
  await new Promise((r) => apiServer.listen(0, "127.0.0.1", r));
  const apiPort = apiServer.address().port;

  // Write a real TypeScript `vite.config.ts` using `import { defineConfig } from 'vite'` + plugin + alias + define + proxy!
  fs.writeFileSync(
    path.join(tmpDir, "vite.config.ts"),
    `import { defineConfig } from "vite"

const virtualPlugin = {
  name: "virtual-test",
  resolveId(id: string) {
    if (id === "virtual:hello") return "\\0virtual:hello"
  },
  load(id: string) {
    if (id === "\\0virtual:hello") return "export const greeting = 'hello-from-plugin';"
  },
  transformIndexHtml(html: string) {
    return html.replace("</body>", "<!-- plugin-injected --></body>")
  },
}

export default defineConfig({
  define: {
    __APP_VER__: '"2.0.0"',
  },
  resolve: {
    alias: {
      "@": "/src",
    },
  },
  server: {
    headers: { "X-Powered-By": "blood-vite" },
    proxy: {
      "/api": {
        target: "http://127.0.0.1:${apiPort}",
        rewrite: (p: string) => p.replace(/^\\/api/, ""),
      },
    },
  },
  plugins: [virtualPlugin],
})
`
  );

  // 3. Test installed `blood-vite` JS API (`createServer`, `vite.config.ts`, plugins, proxy, TSX, CSS Modules, .env, CJS, glob, SPA, WS)
  const installedApi = await import(pathToFileURL(path.join(tmpDir, "node_modules/blood-vite/src/index.mjs")).href);
  const server = await installedApi.createServer({ root: tmpDir, server: { port: 0 } });
  await server.listen();
  const port = server.httpServer.address().port;
  const base = `http://127.0.0.1:${port}`;

  const htmlRes = await fetch(`${base}/`);
  const html = await htmlRes.text();
  assert.equal(htmlRes.headers.get("x-powered-by"), "blood-vite");
  assert(html.includes("<title>BloodDropIn</title>"), `HTML env failed: ${html}`);
  assert(html.includes("/@vite/client"), "HTML missing /@vite/client");
  assert(html.includes("<!-- plugin-injected -->"), "transformIndexHtml hook failed");

  const tsx = await (await fetch(`${base}/src/App.tsx`)).text();
  assert(!tsx.includes("interface Props"), "TS interface not stripped");
  assert(tsx.includes('"/src/Button.module.css"'), `Alias @ failed: ${tsx}`);
  const depMatch = /"(\/\.blood-vite\/deps\/fake-cjs_[0-9a-f]+\.js)"/.exec(tsx);
  assert(depMatch, `Bare CJS pre-cache resolve failed: ${tsx}`);
  assert(tsx.includes("React.createElement(\"button\""), `JSX transform failed: ${tsx}`);
  assert(tsx.includes('"2.0.0"'), `define __APP_VER__ failed: ${tsx}`);
  assert(tsx.includes('"VITE_APP_NAME":"BloodDropIn"'), `import.meta.env failed: ${tsx}`);
  assert(!tsx.includes("SECRET_TOKEN"), "Non-VITE_ env var leaked!");
  assert(tsx.includes('import("/src/mods/a.ts")') && tsx.includes('import("/src/mods/b.ts")'), `import.meta.glob failed: ${tsx}`);

  const cssMod = await (await fetch(`${base}/src/Button.module.css`)).text();
  assert(cssMod.includes("updateStyle") && cssMod.includes('"btn": "btn_'), `CSS module failed: ${cssMod}`);

  const cjsMod = await (await fetch(`${base}${depMatch[1]}`)).text();
  assert(cjsMod.includes("export const answer = __cjs_exports.answer;"), `CJS interop failed: ${cjsMod}`);

  const virtMod = await (await fetch(`${base}/@id/virtual:hello`)).text();
  assert(virtMod.includes("hello-from-plugin"), `Virtual plugin failed: ${virtMod}`);

  const pubTxt = await (await fetch(`${base}/robots.txt`)).text();
  assert(pubTxt.includes("User-agent: *"), "publicDir failed");

  const spaHtml = await (await fetch(`${base}/dashboard/settings`, { headers: { Accept: "text/html" } })).text();
  assert(spaHtml.includes("/@vite/client"), "SPA fallback failed");

  const proxyJson = await (await fetch(`${base}/api/ping`)).json();
  assert.equal(proxyJson.proxiedPath, "/ping", "server.proxy rewrite failed");

  await testWsHandshake(port);
  console.log("✓ WASM/Node installed package passed ALL 12 drop-in Vite checks (config.ts, TSX, CSS Modules, .env, define, alias, glob, CJS, plugins, proxy, SPA, WS HMR)");

  await server.close();
  apiServer.close();

  // 4. Test Native Blood binary (TSX, CSS Modules, .env, alias, define, public/, SPA, RFC 6455 WS HMR!)
  const nativePort = 5488;
  const nativeChild = spawn(
    nativeBin,
    ["--root", tmpDir, "--port", String(nativePort), "--strictPort", "--alias", "@/=/src/", "--define", '__APP_VER__="2.0.0"'],
    { stdio: ["ignore", "pipe", "pipe"] }
  );
  await new Promise((res, rej) => {
    nativeChild.stdout.on("data", (d) => { if (/ready in/i.test(d.toString())) res(); });
    nativeChild.once("exit", (c) => rej(new Error(`Native exited early: ${c}`)));
  });

  const nBase = `http://127.0.0.1:${nativePort}`;
  const nHtml = await (await fetch(`${nBase}/`)).text();
  assert(nHtml.includes("<title>BloodDropIn</title>") && nHtml.includes("/@vite/client"));
  const nTsx = await (await fetch(`${nBase}/src/App.tsx`)).text();
  assert(nTsx.includes('"/src/Button.module.css"') && nTsx.includes('React.createElement("button"') && nTsx.includes('"2.0.0"') && nTsx.includes('"VITE_APP_NAME":"BloodDropIn"'));
  const nCssMod = await (await fetch(`${nBase}/src/Button.module.css`)).text();
  assert(nCssMod.includes('"btn": "btn_'));
  const nPub = await (await fetch(`${nBase}/robots.txt`)).text();
  assert(nPub.includes("User-agent: *"));
  const nSpa = await (await fetch(`${nBase}/users/42`, { headers: { Accept: "text/html" } })).text();
  assert(nSpa.includes("/@vite/client"));
  await testWsHandshake(nativePort);

  nativeChild.kill("SIGKILL");
  await new Promise((r) => nativeChild.once("exit", r));
  console.log("✓ Native Blood binary passed ALL drop-in checks (TSX, CSS Modules, .env, alias, define, public/, SPA, native RFC 6455 WS HMR)");
} finally {
  if (tgzPath && fs.existsSync(tgzPath)) fs.unlinkSync(tgzPath);
  fs.rmSync(tmpDir, { recursive: true, force: true });
}
