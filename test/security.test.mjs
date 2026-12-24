#!/usr/bin/env node
// Sends hostile requests over a raw socket (fetch() would clean them up first) to a dev server
// of real Vite 8.4.5, to the Node engine of the packed blood-vite, and to what its command `vite`
// starts, which is the native program. Every check runs against all, and they must also give the same
// answer, so blood-vite is neither weaker nor stricter. The native program gives the project to Node when
// a check asks for something that it does not have. Then the check ran on Node, which is said, and the
// next one gets a new server. A check has to be on the side that `native` says.
//
//   node test/security.test.mjs
//
// This file used to test the old hand-written server, which refused more than Vite does. Where
// a check says less than it did, the comment "Vite:" beside it tells what Vite does.
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { setup } from "./conformance/setup.mjs";
import { startCommand } from "./native.mjs";
import { bloodEvidence, hasNative, installAsVite, NATIVE_PACKAGE } from "./package.mjs";

const evidence = bloodEvidence();
process.env.BLOOD_EVIDENCE = evidence.file;
const PACKAGES = { Vite: path.join(setup(), "packages/vite"), "blood-vite": installAsVite() };

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "bv-security-")));
const secret = path.join(tmp, "outside-secret.txt");
fs.writeFileSync(secret, "TOP_SECRET outside the root\n");
const FILES = {
  ".env": "VITE_PUB=hello\nDB=TOP_SECRET\n",
  ".env.local": "PRIVATE=TOP_SECRET\n",
  ".git/config": "[core]\n\turl = TOP_SECRET\n",
  ".npmrc": "//registry.npmjs.org/:_authToken=TOP_SECRET\n",
  "server.pem": "-----BEGIN PRIVATE KEY-----\nTOP_SECRET\n",
  "server.crt": "TOP_SECRET\n",
  "tls.key": "-----BEGIN PRIVATE KEY-----\nTOP_SECRET\n",
  "secret-1.txt": "TOP_SECRET\n",
  "public/hello.txt": "public-ok",
  "index.html": '<!doctype html><html><head></head><body><script type="module" src="/src/main.ts"></script></body></html>',
  "src/main.ts": "export const x: number = 42;\n",
  "src/bad.json": '{"ok":1}; globalThis.__pwned = true;\n',
  "src/good.json": '{"ok":1}\n',
  "src/m.js": "export {};\n",
  // Sources that broke hand-written scanners before.
  "src/eof-lt.jsx": "export const A = () => <div><",
  "src/deep.jsx": `export const D = () => ${"<a>".repeat(300)}hi${"</a>".repeat(300)};\n`,
  "src/generic-eof.ts": "export function f<T>   ",
  "src/quad-colon.ts": `${"(a:".repeat(4000)}\nexport const ok = 1;\n`,
  "src/quad-angle.ts": `${"a<".repeat(4000)}\nexport const ok = 2;\n`,
  "src/many-imports.ts": `${Array.from({ length: 1400 }, (_, i) => `import "./m.js?${i}";`).join("\n")}\nexport const ok = true;\n`,
  "src/lone-surrogate.js": "import './m.js'; export const s = '\ud800';\n",
  // The last, because the native program gives it to Node.
  "src/deep-imports.js": `${"import(".repeat(500)}"./m.js"${")".repeat(500)};\n`,
};

const backend = http.createServer((req, res) => {
  const chunks = [];
  req.on("data", (c) => chunks.push(c));
  req.on("end", () => res.end(`backend:${req.method}:${req.url}:${Buffer.concat(chunks)}`));
});
await new Promise((ok) => backend.listen(0, "127.0.0.1", ok));
const backendPort = backend.address().port;

const servers = {};
for (const [name, dir] of Object.entries(PACKAGES)) {
  const root = path.join(tmp, name, "app"); // each its own, for the caches in it
  for (const [file, text] of Object.entries(FILES)) {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), text);
  }
  fs.symlinkSync(secret, path.join(root, "leak.txt"));
  const vite = await import(pathToFileURL(path.join(dir, "dist/node/index.js")).href);
  const start = async (server = {}) => {
    const s = await vite.createServer({
      root, configFile: false, logLevel: "silent", clearScreen: false, optimizeDeps: { noDiscovery: true },
      server: { host: "127.0.0.1", port: 0, watch: null, ...server },
    });
    await s.listen();
    return Object.assign(s, { port: s.httpServer.address().port });
  };
  servers[name] = {
    vite, root, plain: await start(),
    custom: await start({
      fs: { deny: [".env", ".env.*", "secret-?.txt", "secret-[0-9].txt"] },
      proxy: { "/api": { target: `http://127.0.0.1:${backendPort}`, rewrite: (p) => p.replace(/^\/api/, "") } },
    }),
  };
}

// The same as a user has it: a file with the options, and the command.
class Command {
  constructor(files, config) {
    this.root = path.join(tmp, `command-${Object.keys(config).length}`, "app");
    for (const [file, text] of Object.entries({ ...files, "vite.config.js": `export default ${JSON.stringify({ server: { host: "127.0.0.1", ...config } })}\n` })) {
      fs.mkdirSync(path.dirname(path.join(this.root, file)), { recursive: true });
      fs.writeFileSync(path.join(this.root, file), text);
    }
    fs.symlinkSync(secret, path.join(this.root, "leak.txt"));
  }
  async start() {
    const modules = path.dirname(PACKAGES["blood-vite"]);
    this.server = await startCommand(path.join(modules, ".bin/vite"), this.root, { native: path.join(modules, NATIVE_PACKAGE, "bin/blood-vite") });
    this.port = this.server.port;
  }
  /** Who was it until now, after every answer that a check waited for? A new server when it is not the native program any more. */
  async served() {
    const { node, wrong } = this.server.who();
    if (wrong) failed.push(`who served is not clear: ${wrong}`);
    if (node) {
      await this.server.stop();
      await this.start();
    }
    return node;
  }
}
if (hasNative) {
  const plain = new Command(FILES, {});
  await plain.start();
  const custom = new Command(FILES, { fs: { deny: [".env", ".env.*", "secret-?.txt", "secret-[0-9].txt"] } });
  await custom.start();
  servers["the command"] = { root: plain.root, plain, custom };
}

/** Sends `parts` as they are, `gap` ms apart. Answers what came back until the server hangs up. */
function raw(port, parts, gap = 0) {
  return new Promise((ok, fail) => {
    const socket = net.connect(port, "127.0.0.1");
    let data = "";
    socket.setEncoding("latin1");
    const done = () => {
      socket.destroy();
      const [head, ...body] = data.split("\r\n\r\n");
      ok({ status: Number(head.split(" ")[1]) || 0, head, body: body.join("\r\n\r\n"), all: data });
    };
    socket.on("connect", async () => {
      for (const part of [parts].flat()) {
        socket.write(part);
        if (gap) await new Promise((r) => setTimeout(r, gap));
      }
    });
    socket.on("data", (d) => {
      data += d;
      if (/^HTTP\/1.1 101 /.test(data)) setTimeout(done, 100);
    });
    socket.on("end", done);
    socket.on("error", (e) => (data ? done() : fail(e)));
    socket.setTimeout(3000, () => (data ? done() : (socket.destroy(), fail(new Error("no answer in 3 s")))));
  });
}
// 503 is the answer while the project goes to Node. A page asks again.
const request = async (...args) => {
  for (const until = Date.now() + 15_000; ; await new Promise((ok) => setTimeout(ok, 50))) {
    try {
      const r = await requestOnce(...args);
      if (r.status !== 503 || Date.now() > until) return r;
    } catch (e) {
      if (!/ECONNREFUSED|ECONNRESET/.test(e.code) || Date.now() > until) throw e;
    }
  }
};
const requestOnce = (port, target, { method = "GET", host = `localhost:${port}`, headers = [] } = {}) =>
  raw(port, `${[`${method} ${target} HTTP/1.1`, `Host: ${host}`, "Connection: close", ...headers].join("\r\n")}\r\n\r\n`);

let passed = 0;
const failed = [];
const sides = { native: 0, Node: 0 };
/**
 * Runs `body` on all servers. What it returns must be the same for all. `native`: true when the native
 * program has to answer, a pattern when Node has to and why, null when there is nothing to ask a command.
 */
async function check(name, body, native = true) {
  const answers = {};
  let by = "";
  for (const [target, server] of Object.entries(servers)) {
    if (target === "the command" && native === null) continue;
    try {
      answers[target] = await body(server);
      if (target === "the command") {
        const node = (await server.plain.served()) ?? (await server.custom.served());
        sides[node ? "Node" : "native"]++;
        by = node ? `   (the command: Node, because of ${node})` : "   (the command: native)";
        assert.ok(node ? native instanceof RegExp && native.test(node) : native === true, `was answered by ${node ? `Node because of ${node}` : "the native program"}, expected ${native}`);
      }
    } catch (e) {
      failed.push(`${name} [${target}]: ${e.message}`);
      console.log(`  FAIL ${name} [${target}]: ${e.message}`);
      return;
    }
  }
  try {
    for (const [target, answer] of Object.entries(answers)) assert.deepEqual(answer, answers.Vite, target);
    passed++;
    console.log(`  ok   ${name}${by}`);
  } catch (e) {
    failed.push(`${name}: blood-vite answers other than Vite`);
    console.log(`  FAIL ${name}: blood-vite answers other than Vite\n${e.message}\n${JSON.stringify(answers, null, 1).slice(0, 3000)}`);
  }
}
const noLeak = (r, target) => assert.ok(!r.all.includes("TOP_SECRET"), `${target} leaked a secret`);

await check("files outside the root are refused through /@fs/ (CVE-2025-30208 and its bypasses)", async ({ plain: { port } }) => {
  const statuses = {};
  for (const query of ["", "#x", "?raw", "?raw??", "?import&raw??", "?url", "?inline", "?import&url&inline", "?.svg?.wasm?init", "?raw?/../../src/main.ts", "%00"]) {
    const r = await request(port, `/@fs${secret}${query}`);
    noLeak(r, query);
    // Vite: %00 makes it a file that is not there, which answers with index.html.
    assert.ok(r.status >= 400 || query === "%00", `${query} answered ${r.status}`);
    statuses[query] = r.status;
  }
  assert.equal(statuses[""], 403);
  return statuses;
});

await check("../ in the target never leaves the root, encoded or not", async ({ plain: { port } }) => {
  const statuses = {};
  for (const target of [`/../../../../../../../..${secret}`, `../../../../../../../..${secret}`, "/%2e%2e/%2e%2e/outside-secret.txt", "/..%2f..%2foutside-secret.txt", "/src/..%5c..%5c..%5coutside-secret.txt", "/@fs/../../../../etc/passwd", "/src\\..\\..\\..\\outside-secret.txt"]) {
    const r = await request(port, target);
    noLeak(r, target);
    assert.ok(!/root:[x*]:0:0/.test(r.all), `${target} leaked /etc/passwd`);
    statuses[target.replaceAll(secret, "SECRET")] = r.status;
  }
  return statuses;
});

await check("server.fs.deny refuses .env, .env.*, .git, .npmrc, *.pem, *.crt and *.key with any query", async ({ plain: { port }, root }) => {
  const statuses = {};
  for (const target of ["/.env", "/.env?raw", "/.env?import&raw", "/.env?url", "/.env?inline", "/.env.local", "/.git/config", "/server.pem", "/server.crt?raw", "/tls.key", "/.npmrc", "/.env/", "/.env%00", "/.env.", "/@fs/ROOT/.env", "/@fs/ROOT/.env?raw", "/@fs/ROOT/./src/../.env"]) {
    const r = await request(port, target.replace("/ROOT", root));
    noLeak(r, target);
    statuses[target] = r.status;
  }
  for (const target of ["/.env?raw", "/.git/config", "/server.pem", "/tls.key", "/.npmrc"]) assert.equal(statuses[target], 403, target);
  return statuses;
});

await check("server.fs.deny takes glob patterns", async ({ custom: { port } }) => {
  const r = await request(port, "/secret-1.txt");
  noLeak(r, "/secret-1.txt");
  assert.equal(r.status, 403);
});

await check("only local pages may read answers (CORS, CVE-2025-24010)", async ({ plain: { port } }) => {
  const allowed = {};
  for (const [origin, ok] of [["https://evil.example", false], ["http://localhost.evil.example", false], ["null", false], ["http://localhost:3000", true], ["http://127.0.0.1", true], ["http://[::1]:8080", true]]) {
    const r = await request(port, "/src/main.ts", { headers: [`Origin: ${origin}`] });
    const granted = /^access-control-allow-origin: (.*)$/im.exec(r.head)?.[1] ?? null;
    assert.equal(granted, ok ? origin : null, `Origin ${origin}`);
    assert.match(r.head, /^vary: origin/im);
    allowed[origin] = r.status;
  }
  const preflight = await request(port, "/src/main.ts", { method: "OPTIONS", headers: ["Origin: http://localhost:3000", "Access-Control-Request-Method: GET"] });
  assert.equal(preflight.status, 204);
  assert.equal(preflight.body, "");
  return allowed;
});

await check("a foreign Host is refused (DNS rebinding)", async ({ plain: { port } }) => {
  const statuses = {};
  for (const host of ["evil.example", `evil.example:${port}`, "localhost.evil.example", "127.0.0.1.evil.example", "a.localhost", `127.0.0.1:${port}`, "[::1]"]) {
    const r = await request(port, "/src/main.ts", { host });
    assert.equal(r.status === 403, host.includes("evil"), `Host ${host} answered ${r.status}`);
    statuses[host.replace(port, "PORT")] = r.status;
  }
  // Node keeps the first of two Host headers. The old server answered 400, Vite: 200.
  const twice = await request(port, "/src/main.ts", { headers: ["Host: evil.example"] });
  return { ...statuses, twice: twice.status };
});

await check("a WebSocket needs the page's token or no browser (CVE-2025-24010)", async ({ plain: { port } }) => {
  const upgrade = (query, headers = [], host) =>
    raw(port, `${[`GET /${query} HTTP/1.1`, `Host: ${host ?? `localhost:${port}`}`, "Upgrade: websocket", "Connection: Upgrade", "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==", "Sec-WebSocket-Version: 13", "Sec-WebSocket-Protocol: vite-hmr", ...headers].join("\r\n")}\r\n\r\n`);
  const client = await request(port, "/@vite/client");
  const token = /wsToken\s*=\s*"([^"]+)"/.exec(client.body)?.[1];
  assert.ok(token, "/@vite/client has no token");
  const evil = "Origin: https://evil.example";
  const statuses = {
    "evil page, no token": (await upgrade("", [evil])).status,
    "evil page, wrong token": (await upgrade("?token=x", [evil])).status,
    "own page, no token": (await upgrade("", [`Origin: http://localhost:${port}`])).status,
    "foreign host, right token": (await upgrade(`?token=${token}`, [evil], "evil.example")).status,
    "own page, right token": (await upgrade(`?token=${token}`, [`Origin: http://localhost:${port}`])).status,
  };
  for (const [who, status] of Object.entries(statuses)) assert.equal(status === 101, who === "own page, right token", `${who} answered ${status}`);
  return statuses;
});

await check("a request hidden in the body of another is not answered", async ({ plain: { port } }) => {
  const hidden = "GET /hello.txt HTTP/1.1\r\nHost: localhost\r\n\r\n";
  const both = await raw(port, `POST /src/main.ts HTTP/1.1\r\nHost: localhost:${port}\r\nConnection: close\r\nContent-Length: ${hidden.length}\r\n\r\n${hidden}`);
  assert.ok(!both.all.includes("public-ok"), "the hidden request was answered");
  const statuses = { body: both.status };
  for (const [what, headers] of Object.entries({
    "length and chunked": ["Content-Length: 4", "Transfer-Encoding: chunked"],
    "space before colon": ["Content-Length : 0"],
    "two lengths": ["Content-Length: 0", "Content-Length: 5"],
  })) statuses[what] = (await request(port, "/src/main.ts", { method: "POST", headers })).status;
  assert.deepEqual(Object.values(statuses).slice(1), [400, 400, 400]);
  return statuses;
});

await check("invalid JSON is an error and never runs as code", async ({ plain: { port } }) => {
  const bad = await request(port, "/src/bad.json?import");
  assert.equal(bad.status, 500);
  assert.doesNotMatch(bad.head, /javascript/);
  const good = await request(port, "/src/good.json?import");
  assert.equal(good.status, 200);
  assert.match(good.body, /export default/);
});

await check("odd sources do not hang or stop the server", async ({ plain: { port } }) => {
  const statuses = {};
  for (const file of Object.keys(FILES).filter((f) => /^src\/(eof-lt|deep|generic-eof|quad|many-imports|lone)/.test(f))) {
    const started = performance.now();
    statuses[file] = (await request(port, `/${file}`)).status;
    assert.ok(performance.now() - started < 2000, `${file} took ${Math.round(performance.now() - started)} ms`);
  }
  assert.equal((await request(port, "/src/main.ts")).status, 200);
  return statuses;
}, /an import inside of another/);

await check("HEAD answers with headers only", async ({ plain: { port } }) => {
  const r = await request(port, "/src/main.ts", { method: "HEAD" });
  assert.equal(r.status, 200);
  assert.equal(r.body, "");
});

await check("envPrefix '' is refused, it would expose every variable", async ({ vite, root }) => {
  await assert.rejects(vite.resolveConfig({ root, configFile: false, envPrefix: "" }, "serve"), /unexpected exposure/);
}, null);

await check("server.proxy only talks to its target, also with a body in two parts", async ({ custom: { port } }) => {
  assert.equal((await request(port, "/api/ping")).body.includes("backend:GET:/ping:"), true);
  // The old server answered 400. Vite: passes the odd path on, to its own target.
  const odd = await request(port, "/api//127.0.0.1:1/evil");
  assert.ok(odd.all.includes("backend:GET://127.0.0.1:1/evil:"), odd.all);
  const post = await raw(port, [`POST /api/echo HTTP/1.1\r\nHost: localhost:${port}\r\nContent-Length: 11\r\nConnection: close\r\n\r\nhello`, " world"], 40);
  assert.ok(post.all.includes("backend:POST:/echo:hello world"), post.all);
}, null);

await check("what the old server refused and Vite allows", async ({ plain }) => {
  // Vite: only the path of a link is checked, not where it leads.
  assert.ok((await request(plain.port, "/leak.txt")).body.includes("TOP_SECRET"));
  // Vite: a backslash is a slash.
  assert.equal((await request(plain.port, "/src\\main.ts")).status, 200);
  // Vite: server.fs is about requests, code of the server itself may load any file.
  if (plain.ssrLoadModule) assert.match((await plain.ssrLoadModule(`/@fs${secret}?raw`)).default, /TOP_SECRET/);
});

for (const [name, { plain, custom }] of Object.entries(servers)) {
  if (name === "the command") await Promise.all([plain.server.stop(), custom.server.stop()]);
  else await Promise.all([plain.close(), custom.close()]);
}
backend.close();
fs.rmSync(tmp, { recursive: true, force: true });
const usedBlood = [...evidence.read().values()].flat().includes("scan");
evidence.remove();
if (!usedBlood) failed.push("blood-vite answered without using Blood");
console.log(failed.length ? `\n${failed.length} FAILED:\n  ${failed.join("\n  ")}` : `\nAll ${passed} checks pass on Vite and on blood-vite, with the same answers. The command was asked in ${sides.native + sides.Node}: the native program answered ${sides.native}, Node ${sides.Node}.`);
process.exit(failed.length ? 1 : 0);
