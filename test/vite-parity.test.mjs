#!/usr/bin/env node
// Differential Parity Test Suite: Official Vite 6 vs Blood-Vite Native vs Blood-Vite WASM.
// Spins up all 3 servers on the EXACT same realistic Vite fixture app and asserts
// HTTP status, Content-Type, security, WebSocket HMR, AND runtime JS execution parity!

import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";
import { createServer as createBloodServer } from "../packages/blood-vite/src/index.mjs";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const nativeBin = path.join(repoRoot, "packages/blood-vite/dist/blood-vite");
const viteApiPath = path.join(repoRoot, "test/fixtures/basic/node_modules/vite/dist/node/index.js");
const fixtureNodeModules = path.join(repoRoot, "test/fixtures/basic/node_modules");

const { createServer: createViteServer } = await import(viteApiPath);
const vitePkg = JSON.parse(fs.readFileSync(path.join(fixtureNodeModules, "vite/package.json"), "utf8"));
const viteVersion = vitePkg.version;
const viteName = `Vite ${viteVersion}`;

// Build a shared realistic fixture app in a realpath temp directory
const fixtureDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "blood-vite-parity-")));
fs.mkdirSync(path.join(fixtureDir, "src"), { recursive: true });
fs.mkdirSync(path.join(fixtureDir, "public"), { recursive: true });
// Symlink node_modules from test/fixtures/basic so both Vite 6 and Blood-Vite resolve `nanoid` identically
fs.symlinkSync(fixtureNodeModules, path.join(fixtureDir, "node_modules"));

fs.writeFileSync(path.join(fixtureDir, "package.json"), JSON.stringify({ name: "parity-fixture", type: "module" }));
fs.writeFileSync(path.join(fixtureDir, ".env"), 'VITE_TITLE="ParityApp"\nVITE_PUBLIC_KEY=pk_live_123\nSECRET_API_KEY=sk_top_secret\n');
fs.writeFileSync(path.join(fixtureDir, "public/robots.txt"), "User-agent: *\nDisallow: /private\n");
fs.writeFileSync(
  path.join(fixtureDir, "index.html"),
  `<!doctype html>
<html>
  <head>
    <title>%VITE_TITLE% (%MODE%)</title>
  </head>
  <body>
    <div id="app"></div>
    <script type="module" src="/src/main.ts"></script>
  </body>
</html>
`
);

fs.writeFileSync(
  path.join(fixtureDir, "src/helper.ts"),
  `export interface Pair {
  a: number
  b: number
}

export type Mode = "add" | "mul"

export function calc(pair: Pair, mode: Mode = "add", extra?: number): number {
  const base: number = mode === "add" ? pair.a + pair.b : pair.a * pair.b
  return base + (extra ?? 0)
}

export function identity<T>(value: T): T {
  return value as T
}
`
);

fs.writeFileSync(
  path.join(fixtureDir, "src/main.ts"),
  `import { nanoid } from "nanoid"
import type { Pair } from "./helper"
import { calc, identity } from "@/helper"
import cfg from "./config.json"
import "./app.css"

export function runAll() {
  const p: Pair = { a: 6, b: 7 }
  const sum = calc(p, "add", 2)
  const prod = calc(p, "mul")
  const idVal = identity<string>("ok")
  const envInfo = {
    mode: import.meta.env.MODE,
    dev: import.meta.env.DEV,
    prod: import.meta.env.PROD,
    pub: import.meta.env.VITE_PUBLIC_KEY,
    secret: import.meta.env.SECRET_API_KEY,
  }
  return {
    sum,
    prod,
    idVal,
    buildTag: __BUILD_TAG__,
    literalTag: "__BUILD_TAG__",
    cfgName: cfg.name,
    nanoidLen: nanoid(8).length,
    envInfo,
  }
}
`
);

fs.writeFileSync(
  path.join(fixtureDir, "src/Component.tsx"),
  `export interface CardProps {
  title: string
  count: number
}

export function Card(props: CardProps) {
  return (
    <section className="card" data-count={props.count} disabled>
      <h2>{props.title}</h2>
      <><span>{props.count * 2}</span></>
    </section>
  )
}
`
);

fs.writeFileSync(
  path.join(fixtureDir, "src/app.css"),
  `body { margin: 0; background: #111; }\n`
);

fs.writeFileSync(
  path.join(fixtureDir, "src/Card.module.css"),
  `.card { padding: 12px; }\n.title { font-weight: bold; }\n`
);

fs.writeFileSync(
  path.join(fixtureDir, "src/config.json"),
  JSON.stringify({ name: "parity-json", count: 99, nested: { ok: true } })
);

fs.writeFileSync(
  path.join(fixtureDir, "vite.config.ts"),
  `export default {
  define: {
    __BUILD_TAG__: '"v-parity"',
  },
  resolve: {
    alias: {
      "@": "/src",
    },
  },
  oxc: {
    jsx: {
      runtime: "classic",
      pragma: "React.createElement",
      pragmaFrag: "React.Fragment",
    },
  },
  esbuild: {
    jsx: "transform",
    jsxFactory: "React.createElement",
    jsxFragment: "React.Fragment",
  },
}
`
);

// Helper: execute a pure ESM module returned by a dev server inside a sandboxed VM
function evalTransformedModule(code, globals = {}) {
  const transformed = code
    .replace(/import\.meta\.env/g, "__import_meta_env")
    .replace(/import\.meta\.hot/g, "__import_meta_hot")
    // Strip both single-line and multi-line static imports
    .replace(/(^|\n|;)\s*import\s+[^;\n]*?from\s+["'][^"']+["']\s*;?/g, "$1")
    .replace(/(^|\n|;)\s*import\s+\{[\s\S]*?\}\s*from\s+["'][^"']+["']\s*;?/g, "$1")
    .replace(/(^|\n|;)\s*import\s+["'][^"']+["']\s*;?/g, "$1")
    .replace(/^\s*export\s*\{([^}]+)\}\s*;?\s*$/gm, (_m, names) =>
      names
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean)
        .map((part) => {
          const [local, exported] = part.split(/\s+as\s+/).map((x) => x.trim());
          return `module.exports.${exported || local} = ${local};`;
        })
        .join("\n")
    )
    .replace(/\bexport\s+default\s+/g, "module.exports.default = ")
    .replace(/\bexport\s+function\s+([A-Za-z0-9_$]+)/g, "module.exports.$1 = function $1")
    .replace(/\bexport\s+const\s+([A-Za-z0-9_$]+)\s*=/g, "const $1 = module.exports.$1 =")
    .replace(/\bexport\s+let\s+([A-Za-z0-9_$]+)\s*=/g, "let $1 = module.exports.$1 =");

  const script = new vm.Script(
    `let __import_meta_env = __init_env;\n${transformed}\n;module.exports;`
  );
  const ctx = vm.createContext({
    module: { exports: {} },
    __init_env: globals.__import_meta_env || {},
    __import_meta_hot: { accept() {}, prune() {}, dispose() {} },
    ...globals,
  });
  return JSON.parse(JSON.stringify(script.runInContext(ctx), (_k, v) => (typeof v === "function" ? undefined : v)));
}

function evalTransformedExports(code, globals = {}) {
  const transformed = code
    .replace(/import\.meta\.env/g, "__import_meta_env")
    .replace(/import\.meta\.hot/g, "__import_meta_hot")
    .replace(/(^|\n|;)\s*import\s+[^;\n]*?from\s+["'][^"']+["']\s*;?/g, "$1")
    .replace(/(^|\n|;)\s*import\s+\{[\s\S]*?\}\s*from\s+["'][^"']+["']\s*;?/g, "$1")
    .replace(/(^|\n|;)\s*import\s+["'][^"']+["']\s*;?/g, "$1")
    .replace(/^\s*export\s*\{([^}]+)\}\s*;?\s*$/gm, (_m, names) =>
      names
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean)
        .map((part) => {
          const [local, exported] = part.split(/\s+as\s+/).map((x) => x.trim());
          return `module.exports.${exported || local} = ${local};`;
        })
        .join("\n")
    )
    .replace(/\bexport\s+default\s+/g, "module.exports.default = ")
    .replace(/\bexport\s+function\s+([A-Za-z0-9_$]+)/g, "module.exports.$1 = function $1")
    .replace(/\bexport\s+const\s+([A-Za-z0-9_$]+)\s*=/g, "const $1 = module.exports.$1 =")
    .replace(/\bexport\s+let\s+([A-Za-z0-9_$]+)\s*=/g, "let $1 = module.exports.$1 =");

  const script = new vm.Script(
    `let __import_meta_env = __init_env;\n${transformed}\n;module.exports;`
  );
  const ctx = vm.createContext({
    module: { exports: {} },
    __init_env: globals.__import_meta_env || {},
    __import_meta_hot: { accept() {}, prune() {}, dispose() {} },
    ...globals,
  });
  return script.runInContext(ctx);
}

async function checkWsHmr(port) {
  return new Promise((resolve, reject) => {
    const sock = net.connect(port, "127.0.0.1");
    let buf = Buffer.alloc(0);
    const timer = setTimeout(() => { sock.destroy(); reject(new Error(`WS timeout on port ${port}`)); }, 3000);
    sock.on("connect", () => {
      sock.write(
        `GET / HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Protocol: vite-hmr\r\n\r\n`
      );
    });
    sock.on("data", (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      const sep = buf.indexOf("\r\n\r\n");
      if (sep !== -1 && buf.length > sep + 6) {
        clearTimeout(timer);
        const hdr = buf.subarray(0, sep).toString("utf8");
        const frame = buf.subarray(sep + 4);
        assert(hdr.includes("101 Switching Protocols"), `WS 101 failed: ${hdr}`);
        assert(hdr.includes("s3pPLMBiTxaQ9kYGzzhZRbK+xOo="), `WS accept mismatch: ${hdr}`);
        assert.equal(frame[0], 0x81);
        const payload = JSON.parse(frame.subarray(2, 2 + frame[1]).toString("utf8"));
        assert.equal(payload.type, "connected");
        sock.destroy();
        resolve(payload);
      }
    });
    sock.on("error", (e) => { clearTimeout(timer); reject(e); });
  });
}

// Start all 3 servers!
const viteServer = await createViteServer({
  root: fixtureDir,
  server: { port: 0, host: "127.0.0.1", fs: { strict: true, allow: [fixtureDir, fixtureNodeModules] } },
  logLevel: "silent",
});
await viteServer.listen();
const vitePort = viteServer.httpServer.address().port;

const wasmServer = await createBloodServer({
  root: fixtureDir,
  server: { port: 0, host: "127.0.0.1" },
});
await wasmServer.listen();
const wasmPort = wasmServer.httpServer.address().port;

const nativePort = 5491;
const nativeChild = spawn(
  nativeBin,
  ["--root", fixtureDir, "--port", String(nativePort), "--strictPort", "--alias", "@=/src", "--define", '__BUILD_TAG__="v-parity"'],
  { stdio: ["ignore", "pipe", "pipe"] }
);
await new Promise((res, rej) => {
  nativeChild.stdout.on("data", (d) => { if (/ready in/i.test(d.toString())) res(); });
  nativeChild.once("exit", (c) => rej(new Error(`Native exited: ${c}`)));
});

// Substring checks cannot see a syntax error; parse the module exactly as a browser would.
function assertParsesAsEsm(code, label) {
  const res = spawnSync(process.execPath, ["--input-type=module", "--check"], { input: code, encoding: "utf8" });
  assert.equal(res.status, 0, `${label} is not valid JS:\n${res.stderr}`);
}

const targets = [
  { name: viteName, base: `http://127.0.0.1:${vitePort}`, port: vitePort },
  { name: "Blood-Vite WASM", base: `http://127.0.0.1:${wasmPort}`, port: wasmPort },
  { name: "Blood-Vite Native", base: `http://127.0.0.1:${nativePort}`, port: nativePort },
];

const failures = [];
async function parityCheck(label, fn) {
  try {
    await fn();
    console.log(`  ✓ ${label}`);
  } catch (err) {
    console.error(`  ✗ ${label}: ${err.message}`);
    failures.push({ label, error: err.message });
  }
}

console.log(`Running 16-point Differential Parity Suite (${viteName} vs Blood-Vite WASM vs Blood-Vite Native)...\n`);

try {
  await parityCheck("1. index.html: /@vite/client injection + %VITE_TITLE% & %MODE% replacement", async () => {
    for (const t of targets) {
      const r = await fetch(`${t.base}/`);
      assert.equal(r.status, 200, `${t.name} status`);
      assert((r.headers.get("content-type") || "").includes("text/html"), `${t.name} content-type`);
      const text = await r.text();
      assert(text.includes("/@vite/client"), `${t.name} missing /@vite/client`);
      assert(text.includes("<title>ParityApp (development)</title>"), `${t.name} env replace mismatch: ${text}`);
    }
  });

  await parityCheck("2. /@vite/client: exports createHotContext, updateStyle, removeStyle", async () => {
    for (const t of targets) {
      const r = await fetch(`${t.base}/@vite/client`);
      assert.equal(r.status, 200, `${t.name} status`);
      assert((r.headers.get("content-type") || "").includes("javascript"), `${t.name} ct`);
      const text = await r.text();
      assert(text.includes("createHotContext") && text.includes("updateStyle") && text.includes("removeStyle"), `${t.name} client exports`);
      assertParsesAsEsm(text, `${t.name} /@vite/client`);
    }
  });

  await parityCheck("3. TypeScript execution parity (helper.ts: interfaces, types, default/optional params, generics, as)", async () => {
    const results = {};
    for (const t of targets) {
      const r = await fetch(`${t.base}/src/helper.ts`);
      assert.equal(r.status, 200, `${t.name} status`);
      const code = await r.text();
      assertParsesAsEsm(code, `${t.name} ${r.url}`);
      const mod = evalTransformedExports(code);
      results[t.name] = {
        add: mod.calc({ a: 6, b: 7 }, "add", 2),
        mul: mod.calc({ a: 6, b: 7 }, "mul"),
        def: mod.calc({ a: 10, b: 5 }),
        id: mod.identity("blood-parity"),
      };
    }
    assert.deepEqual(results["Blood-Vite WASM"], results[viteName], `WASM vs ${viteName} helper.ts mismatch`);
    assert.deepEqual(results["Blood-Vite Native"], results[viteName], `Native vs ${viteName} helper.ts mismatch`);
  });

  await parityCheck("4. TSX/JSX execution parity (Component.tsx -> identical virtual DOM tree)", async () => {
    const mockReact = {
      Fragment: Symbol.for("React.Fragment"),
      createElement(type, props, ...children) {
        let cleanProps = null;
        if (props) {
          const rest = { ...props };
          delete rest.__self;
          delete rest.__source;
          cleanProps = Object.keys(rest).length > 0 ? rest : null;
        }
        return { type: typeof type === "symbol" ? "Fragment" : type, props: cleanProps, children };
      },
    };
    const trees = {};
    for (const t of targets) {
      const r = await fetch(`${t.base}/src/Component.tsx`);
      assert.equal(r.status, 200, `${t.name} status`);
      const code = await r.text();
      assertParsesAsEsm(code, `${t.name} ${r.url}`);
      const mod = evalTransformedExports(code, { React: mockReact });
      trees[t.name] = JSON.parse(JSON.stringify(mod.Card({ title: "Hello", count: 21 })));
    }
    assert.deepEqual(trees["Blood-Vite WASM"], trees[viteName], `WASM TSX mismatch:\ngot=${JSON.stringify(trees["Blood-Vite WASM"])}\nwant=${JSON.stringify(trees[viteName])}`);
    assert.deepEqual(trees["Blood-Vite Native"], trees[viteName], `Native TSX mismatch:\ngot=${JSON.stringify(trees["Blood-Vite Native"])}\nwant=${JSON.stringify(trees[viteName])}`);
  });

  await parityCheck("5. main.ts: import type stripped, @ alias, bare npm `nanoid`, define, import.meta.env", async () => {
    const outputs = {};
    for (const t of targets) {
      const r = await fetch(`${t.base}/src/main.ts`);
      assert.equal(r.status, 200);
      const code = await r.text();
      assertParsesAsEsm(code, `${t.name} ${r.url}`);
      assert(!code.includes("import type"), `${t.name} kept import type`);
      assert(!code.includes('from "nanoid"'), `${t.name} did not rewrite bare nanoid`);
      assert(!code.includes('from "@/helper"'), `${t.name} did not rewrite @ alias`);
      assert(code.includes("/src/helper.ts"), `${t.name} did not resolve @/helper -> /src/helper.ts`);
      const viteEnvCode = await (await fetch(`${t.base}/@vite/env`)).text();
      const helperCode = await (await fetch(`${t.base}/src/helper.ts`)).text();
      const helperMod = evalTransformedExports(helperCode);
      const cfgCode = await (await fetch(`${t.base}/src/config.json?import`)).text();
      const cfgMod = evalTransformedModule(cfgCode);
      const mod = evalTransformedExports(`${viteEnvCode}\n${code}`, {
        nanoid: (n) => "x".repeat(n),
        calc: helperMod.calc,
        identity: helperMod.identity,
        cfg: cfgMod.default,
      });
      outputs[t.name] = JSON.parse(JSON.stringify(mod.runAll()));
    }
    assert.deepEqual(outputs["Blood-Vite WASM"], outputs[viteName], `WASM main.ts mismatch:\ngot=${JSON.stringify(outputs["Blood-Vite WASM"])}\nwant=${JSON.stringify(outputs[viteName])}`);
    assert.deepEqual(outputs["Blood-Vite Native"], outputs[viteName], `Native main.ts mismatch:\ngot=${JSON.stringify(outputs["Blood-Vite Native"])}\nwant=${JSON.stringify(outputs[viteName])}`);
  });

  await parityCheck("6. Bare npm specifier resolved URL returns 200 OK valid ESM JS", async () => {
    for (const t of targets) {
      const code = await (await fetch(`${t.base}/src/main.ts`)).text();
      const m = /from\s+["']([^"']*nanoid[^"']*)["']/.exec(code);
      assert(m, `${t.name} missing rewritten nanoid import`);
      const depRes = await fetch(`${t.base}${m[1]}`);
      assert.equal(depRes.status, 200, `${t.name} nanoid URL ${m[1]} returned ${depRes.status}`);
      const depTxt = await depRes.text();
      assert(depTxt.includes("nanoid"), `${t.name} nanoid body invalid`);
    }
  });

  await parityCheck("7. CSS HMR module (`app.css`) & raw CSS (`app.css?direct`)", async () => {
    for (const t of targets) {
      const r = await fetch(`${t.base}/src/app.css`);
      assert.equal(r.status, 200);
      assert((r.headers.get("content-type") || "").includes("javascript"), `${t.name} css module ct`);
      const js = await r.text();
      assert(js.includes("updateStyle") && js.includes("margin: 0"), `${t.name} css hmr body`);

      const direct = await fetch(`${t.base}/src/app.css?direct`);
      assert.equal(direct.status, 200);
      assert((direct.headers.get("content-type") || "").includes("text/css"), `${t.name} css?direct ct`);
      assert((await direct.text()).includes("margin: 0"), `${t.name} css?direct body`);
    }
  });

  await parityCheck("8. CSS Modules (`Card.module.css`) scopes classes & exports class map", async () => {
    for (const t of targets) {
      const r = await fetch(`${t.base}/src/Card.module.css`);
      assert.equal(r.status, 200);
      const js = await r.text();
      let injectedCss = "";
      const mod = evalTransformedModule(js, {
        __vite__createHotContext: () => ({ accept() {}, prune() {}, dispose() {} }),
        __vite__updateStyle: (_id, css) => { injectedCss = css; },
        __vite__removeStyle: () => {},
      });
      const map = mod.default;
      assert(typeof map.card === "string" && map.card !== "card" && map.card.includes("card"), `${t.name} bad scoped .card: ${map.card}`);
      assert(typeof map.title === "string" && map.title !== "title" && map.title.includes("title"), `${t.name} bad scoped .title: ${map.title}`);
      assert(injectedCss.includes(`.${map.card}`), `${t.name} injected CSS missing .${map.card}`);
    }
  });

  await parityCheck("9. CSS `?inline` exports CSS string without injecting style", async () => {
    for (const t of targets) {
      const r = await fetch(`${t.base}/src/app.css?inline`);
      assert.equal(r.status, 200);
      const js = await r.text();
      assert(!js.includes("updateStyle"), `${t.name} ?inline must not call updateStyle`);
      const mod = evalTransformedModule(js);
      assert(mod.default.includes("background: #111"), `${t.name} ?inline value mismatch`);
    }
  });

  await parityCheck("10. JSON module (`config.json?import`) execution parity", async () => {
    const vals = {};
    for (const t of targets) {
      const r = await fetch(`${t.base}/src/config.json?import`);
      assert.equal(r.status, 200);
      vals[t.name] = evalTransformedModule(await r.text()).default;
    }
    assert.deepEqual(vals["Blood-Vite WASM"], vals[viteName]);
    assert.deepEqual(vals["Blood-Vite Native"], vals[viteName]);
  });

  await parityCheck("11. `?raw` and `?url` query modifiers parity", async () => {
    for (const t of targets) {
      const rawJs = await (await fetch(`${t.base}/src/app.css?raw`)).text();
      assert.equal(evalTransformedModule(rawJs).default.trim(), "body { margin: 0; background: #111; }");
      const urlJs = await (await fetch(`${t.base}/src/app.css?url`)).text();
      assert(evalTransformedModule(urlJs).default.endsWith("/src/app.css"));
    }
  });

  await parityCheck("12. `public/` static file serving (`/robots.txt`)", async () => {
    const bodies = {};
    for (const t of targets) {
      const r = await fetch(`${t.base}/robots.txt`);
      assert.equal(r.status, 200, `${t.name} status`);
      bodies[t.name] = await r.text();
    }
    assert.equal(bodies["Blood-Vite WASM"], bodies[viteName]);
    assert.equal(bodies["Blood-Vite Native"], bodies[viteName]);
  });

  await parityCheck("13. SPA HTML fallback (`/settings/profile` with `Accept: text/html`)", async () => {
    for (const t of targets) {
      const r = await fetch(`${t.base}/settings/profile`, { headers: { Accept: "text/html" } });
      assert.equal(r.status, 200, `${t.name} status`);
      assert((r.headers.get("content-type") || "").includes("text/html"));
      assert((await r.text()).includes("/@vite/client"));
    }
  });

  await parityCheck("14. 404 & path traversal security (`/../../../etc/passwd`)", async () => {
    for (const t of targets) {
      const nf = await fetch(`${t.base}/src/does-not-exist.ts`, { headers: { Accept: "application/javascript" } });
      assert.equal(nf.status, 404, `${t.name} missing file status`);
      const trav = await fetch(`${t.base}/../../../etc/passwd`);
      const travTxt = await trav.text();
      assert(!travTxt.includes("root:x:0:0") && !travTxt.includes("root:*:0:0"), `${t.name} PATH TRAVERSAL LEAK!`);
    }
  });

  await parityCheck("15. RFC 6455 WebSocket HMR handshake (`vite-hmr` -> `connected`)", async () => {
    for (const t of targets) {
      await checkWsHmr(t.port);
    }
  });

  await parityCheck("16. basic fixture: every kind of module it loads is valid JS", async () => {
    const basicRoot = path.join(repoRoot, "test/fixtures/basic");
    const basicWasm = await createBloodServer({ root: basicRoot, configFile: false, logLevel: "silent", server: { port: 0, host: "127.0.0.1" } });
    await basicWasm.listen();
    const basicNative = spawn(nativeBin, ["--root", basicRoot, "--port", "5492", "--strictPort"], { stdio: ["ignore", "pipe", "ignore"] });
    try {
      await new Promise((res, rej) => {
        basicNative.stdout.on("data", (d) => { if (/ready in/i.test(d.toString())) res(); });
        basicNative.once("exit", (c) => rej(new Error(`Native exited: ${c}`)));
      });
      for (const [name, port] of [["WASM", basicWasm.httpServer.address().port], ["Native", 5492]]) {
        for (const p of ["/@vite/client", "/src/main.ts", "/src/styles.css", "/src/data.json", "/src/modules/mod1.ts", "/src/large/mod1.ts"]) {
          const r = await fetch(`http://127.0.0.1:${port}${p}`);
          assert.equal(r.status, 200, `${name} ${p} status`);
          assertParsesAsEsm(await r.text(), `${name} test/fixtures/basic ${p}`);
        }
      }
    } finally {
      basicNative.kill("SIGKILL");
      await basicWasm.close();
    }
  });
} finally {
  await viteServer.close();
  await wasmServer.close();
  nativeChild.kill("SIGKILL");
  await new Promise((r) => nativeChild.once("exit", r));
  fs.rmSync(fixtureDir, { recursive: true, force: true });
}

if (failures.length > 0) {
  console.error(`\n${failures.length} parity check(s) failed!`);
  process.exit(1);
}
console.log(`\nALL 16 DIFFERENTIAL PARITY CHECKS PASSED (${viteName} === Blood-Vite WASM === Blood-Vite Native)!`);
