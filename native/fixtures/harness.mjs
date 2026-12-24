// Starts a dev server on a copy of an app, talks to it like a browser does, and turns what it
// answers into plain data in which everything that differs from run to run has a name:
//   <root> the project, <port>, <token>, <v> the version of a pre-bundled dependency,
//   <t1> <t2> ... timestamps in the order they were first seen,
//   <client> the folder the client is served from: under /node_modules/vite when Vite is in the project,
//   under /@fs/ when it is somewhere else.
// Values that follow from others are checked and replaced by what they are: `etag: "of the code"`.
// Used by contract.mjs.
import { execFileSync, spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { stripVTControlCharacters } from "node:util";

export const here = path.dirname(fileURLToPath(import.meta.url));
const installs = path.resolve(here, "../../.conformance/contract");
const sha1 = (data) => createHash("sha1").update(data).digest("base64");
// Vite puts `const useState = __vite__cjsImport0_react["useState"];` in front of the code when it is
// done with that import, and it works on all imports at once: their order is a race. Here it is by number.
const inOrder = (code) => code.replace(/(?:const [\w$]+ = !?__vite__cjsImport\d+_[^;]*;(?: (?=const ))?)+/g, (run) => {
  const number = (part) => Number(part.match(/__vite__cjsImport(\d+)_/)[1]);
  return run.split(/(?<=;)(?=const )/).sort((a, b) => number(a) - number(b)).join("");
});
export const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));
const INLINE_LIMIT = 16_000; // longer bodies are recorded as size and hash
const MAP_LIMIT = 4_000; // and longer source maps too
const long = (text) => ({ bytes: Buffer.byteLength(text), sha1: sha1(text) });
const decode = (url) => { try { return decodeURI(url.split("?")[0]); } catch { return "/"; } };

// What Chromium sends for each kind of request.
export const DOCUMENT = { accept: "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,image/apng,*/*;q=0.8,application/signed-exchange;v=b3;q=0.7", "sec-fetch-dest": "document", "sec-fetch-mode": "navigate", "sec-fetch-site": "none" };
export const SCRIPT = { accept: "*/*", "sec-fetch-dest": "script", "sec-fetch-mode": "cors", "sec-fetch-site": "same-origin" };
export const STYLE = { accept: "text/css,*/*;q=0.1", "sec-fetch-dest": "style", "sec-fetch-mode": "no-cors", "sec-fetch-site": "same-origin" };
export const IMAGE = { accept: "image/avif,image/webp,image/apng,image/svg+xml,image/*,*/*;q=0.8", "sec-fetch-dest": "image", "sec-fetch-mode": "no-cors", "sec-fetch-site": "same-origin" };
export const FETCH = { accept: "*/*", "sec-fetch-dest": "empty", "sec-fetch-mode": "cors", "sec-fetch-site": "same-origin" };

/** The dependencies of an app, installed once from its lockfile. */
export function installed(app) {
  const from = path.join(here, "apps", app);
  const lock = fs.readFileSync(path.join(from, "package-lock.json"));
  const dir = path.join(installs, `${app}-${sha1(lock).replace(/\W/g, "").slice(0, 8)}`);
  if (!fs.existsSync(path.join(dir, "ready"))) {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.mkdirSync(dir, { recursive: true });
    for (const f of ["package.json", "package-lock.json"]) fs.copyFileSync(path.join(from, f), path.join(dir, f));
    execFileSync("npm", ["ci", "--no-audit", "--no-fund", "--loglevel=error"], { cwd: dir, stdio: ["ignore", "ignore", "inherit"] });
    fs.writeFileSync(path.join(dir, "ready"), "");
  }
  return path.join(dir, "node_modules");
}

const cleanUps = new Set();
process.on("exit", () => { for (const cleanUp of [...cleanUps].reverse()) try { cleanUp(); } catch {} });
for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(sig, () => process.exit(130));

const freePort = () => new Promise((ok, fail) => {
  const server = net.createServer().once("error", fail);
  server.listen(0, () => { const { port } = server.address(); server.close(() => ok(port)); });
});

/** Every process started by `pid`, with its command. */
export function descendants(pid) {
  const rows = execFileSync("ps", ["-axo", "pid=,ppid=,comm="], { encoding: "utf8" }).trim().split("\n").map((l) => l.trim().match(/^(\d+)\s+(\d+)\s+(.*)$/).slice(1));
  const found = [];
  const walk = (parent) => { for (const [p, pp, comm] of rows) if (Number(pp) === parent) { found.push({ pid: Number(p), comm }); walk(Number(p)); } };
  for (const [p, , comm] of rows) if (Number(p) === pid) found.push({ pid, comm });
  walk(pid);
  return found;
}

/**
 * `command` is run in the project, `{port}` in it is replaced. `overlay` is a folder of apps/
 * copied over the app. `expected` is the recording when replaying, to know what to wait for.
 */
export async function open({ app, overlay, command, prepare, expected, save }) {
  const home = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), "bv-contract-"));
  const root = path.join(home, "project");
  const remove = () => fs.rmSync(home, { recursive: true, force: true, maxRetries: 5 });
  cleanUps.add(remove);
  const copy = (from, to) => fs.cpSync(from, to, { recursive: true, verbatimSymlinks: true, mode: fs.constants.COPYFILE_FICLONE });
  copy(path.join(here, "apps", app), root);
  if (overlay) copy(path.join(here, "apps", overlay), root);
  copy(installed(app), path.join(root, "node_modules"));
  prepare?.(root);

  const port = await freePort();
  const evidence = path.join(home, "engine.jsonl");
  // A clean environment: Vite looks for the variables of coding agents and forwards the console when it finds one.
  const env = { PATH: process.env.PATH, HOME: process.env.HOME, TMPDIR: process.env.TMPDIR, LANG: "en_US.UTF-8", NO_COLOR: "1", BLOOD_VITE_ENGINE_LOG: evidence };
  const [bin, ...args] = command.map((a) => a.replaceAll("{port}", String(port)));
  const child = spawn(bin, args, { cwd: root, env, detached: true, stdio: ["ignore", "pipe", "pipe"] });
  const kill = () => { try { process.kill(-child.pid, "SIGKILL"); } catch {} };
  cleanUps.add(kill);
  let output = "";
  let exited;
  for (const stream of [child.stdout, child.stderr]) stream.on("data", (d) => (output += stripVTControlCharacters(String(d))));
  child.once("error", (e) => (exited = e.message));
  child.once("exit", (code, signal) => (exited ??= `exited with ${code ?? signal}`));
  const listening = () => new Promise((ok) => {
    const socket = net.connect({ port, host: "localhost" }).once("connect", () => { socket.destroy(); ok(true); }).once("error", () => ok(false));
  });
  const deadline = Date.now() + 20_000;
  while (!(await listening())) {
    if (exited || Date.now() > deadline) throw new Error(`the server did not start (${exited || "20 s"}):\n${output}`);
    await sleep(20);
  }
  await sleep(300); // its watcher has to be ready too

  const steps = {};
  const times = new Map();
  const agent = new http.Agent({ keepAlive: true });
  const etags = new Set(); // of answers whose etag was right
  const problems = []; // rules that hold for any correct server
  let token = "";
  let base = "/";
  let client = "/node_modules/vite/dist/client";
  const learn = (url, res) => {
    const found = res.body.toString("latin1").match(/wsToken = "([\w-]+)"/);
    if (found) [token, base] = [found[1], url.split("@vite/client")[0]];
    const env = res.body.toString("latin1").match(/^import "([^"]+)\/env\.mjs"/);
    if (found && env) client = env[1];
  };
  /** For a browser, whose answers do not come by here: only the client imports a file with this name. */
  const learnClient = (pathname) => { if (pathname.endsWith("/env.mjs")) client = pathname.slice(0, -"/env.mjs".length); };

  const name = (text) => String(text)
    // Outside the project the client is on the list of what may be served.
    .replaceAll(`- ${client.replace(/^.*?\/@fs/, "")}<br/>`, "").replaceAll(client, `${base}<client>`)
    .replaceAll(root, "<root>").replaceAll(home, "<home>").replaceAll(`localhost:${port}`, "localhost:<port>")
    .replace(/\b(v=)[\w-]{8}\b/g, "$1<v>")
    .replace(/((?:[?&]|\\u0026)t=|"timestamp":)(1\d{12})\b/g, (_, key, t) => {
      if (!times.has(t)) times.set(t, `<t${times.size + 1}>`);
      return key + (key.startsWith('"') ? JSON.stringify(times.get(t)) : times.get(t));
    });

  const record = (step, value) => {
    if (step in steps) throw new Error(`two steps are called "${step}"`);
    steps[step] = value;
    return value;
  };

  const request = (url, headers = {}, { method = "GET", body } = {}) => new Promise((ok, fail) => {
    const req = http.request({ host: "localhost", port, path: url, method, agent, headers: { host: `localhost:${port}`, ...headers } }, (res) => {
      const chunks = [];
      res.on("data", (d) => chunks.push(d)).on("end", () => ok({ status: res.statusCode, message: res.statusMessage, headers: res.headers, body: Buffer.concat(chunks) }));
    }).once("error", fail);
    req.setTimeout(10_000, () => req.destroy(new Error(`no answer to ${method} ${url}`)));
    req.end(body);
  });

  // Sources that are the text of a file, or of the module itself, are recorded as that.
  const describeMap = (map, code, url) => {
    const dir = path.dirname(path.join(root, decode(url)));
    const { mappings, names } = map;
    return {
      ...map,
      // The map of the client has a mapping for every word of the token, so only its lines are the same.
      ...(mappings?.length > MAP_LIMIT && { mappings: /@vite\/client/.test(url) ? { lines: mappings.split(";").length } : long(mappings) }),
      ...(JSON.stringify(names ?? "").length > MAP_LIMIT && { names: long(JSON.stringify(names)) }),
      sourcesContent: map.sourcesContent?.map((text, i) => {
        if (text === null) return null;
        if (text === code) return "= the code";
        for (const file of [map.sources[i] && path.resolve(dir, map.sources[i]), path.resolve(dir, path.basename(url.split("?")[0]))]) {
          try { if (file && fs.readFileSync(file, "utf8") === text) return `= ${name(file)}`; } catch {}
        }
        return text.length > INLINE_LIMIT ? long(name(text)) : name(text);
      }),
    };
  };

  const describe = (res, url, method) => {
    const seen = { status: res.message === http.STATUS_CODES[res.status] ? res.status : `${res.status} ${res.message}` };
    const headers = {};
    let { body } = res;
    const type = String(res.headers["content-type"] || "");
    const isText = /text|javascript|json|svg|xml/.test(type) || !type;
    let code = isText ? body.toString() : body;
    let map;
    if (isText) {
      const found = code.match(/\n(?:\/\/|\/\*)# sourceMappingURL=data:application\/json;base64,([\w+/=]+)(?: \*\/)?$/);
      if (found) {
        code = code.slice(0, found.index);
        map = describeMap(JSON.parse(Buffer.from(found[1], "base64")), code, url);
      }
    }
    const at = base !== "/" && url.startsWith(base) ? url.slice(base.length - 1) : url;
    const sources = [path.join(root, decode(at)), path.join(root, "public", decode(at))].filter((f) => fs.existsSync(f) && fs.statSync(f).isFile());
    for (const [key, value] of Object.entries(res.headers).sort(([a], [b]) => (a < b ? -1 : 1))) {
      let is = name(value);
      if (["date", "connection", "keep-alive"].includes(key)) continue; // recorded once, by raw()
      if (key === "content-length" && method !== "HEAD" && Number(value) === body.length) is = "of the body";
      if (key === "etag") {
        if (value === `W/"${Buffer.byteLength(code).toString(16)}-${sha1(code).slice(0, 27)}"`) is = map ? "of the code, without its source map" : "of the body";
        if (method !== "HEAD" && is !== name(value)) etags.add(value);
        if (method === "HEAD" && etags.has(value)) is = "of GET";
        for (const f of sources) if (value === `W/"${fs.statSync(f).size}-${fs.statSync(f).mtime.getTime()}"`) is = "of the file's size and mtime";
      }
      if (key === "last-modified") for (const f of sources) if (value === fs.statSync(f).mtime.toUTCString()) is = "of the file";
      headers[key] = is;
    }
    seen.headers = headers;
    if (save) {
      const to = path.join(save, `${app}${name(url).replace(/[^\w.@-]/g, "_")}`);
      fs.mkdirSync(path.dirname(to), { recursive: true });
      fs.writeFileSync(to, isText ? name(code) : body);
    }
    const text = isText ? inOrder(name(cleanStacks(code))).replace(/(wsToken = )"[\w-]+"/, '$1"<token>"') : "";
    if (!body.length) {}
    else if (!isText) seen.body = { bytes: body.length, sha1: sha1(body) };
    else if (sources.length && fs.readFileSync(sources[0], "utf8") === code) seen.body = `= ${name(sources[0])}`;
    else if (text.length > INLINE_LIMIT) seen.body = { ...long(text), starts: text.slice(0, 300) };
    else seen.body = text;
    if (map) seen.map = JSON.parse(name(JSON.stringify(map)));
    return seen;
  };

  /** One request. */
  const get = async (step, url, headers, options = {}) => {
    const res = await request(url, headers, options);
    if (/@vite\/client$/.test(url)) learn(url, res);
    record(step, { request: `${options.method || "GET"} ${name(url)}`, ...describe(res, url, options.method) });
    return res;
  };

  /** Bytes in, the head of the answer out, or null when nothing came within a second. */
  const raw = (step, text) => new Promise((ok) => {
    const socket = net.connect({ port, host: "localhost" });
    let got = "";
    let over = false;
    const done = () => { if (over) return; over = true; clearTimeout(timer); socket.destroy(); ok(record(step, { sent: name(text).split("\r\n"), got: got ? name(got.split("\r\n\r\n")[0]).replace(/(Date|Last-Modified|Etag): .*/gi, "$1: <$1>").split("\r\n") : null })); };
    const timer = setTimeout(done, 1000);
    socket.on("data", (d) => { got += d; if (got.includes("\r\n\r\n")) done(); });
    socket.on("close", done);
    socket.on("error", () => {});
    socket.write(text.replaceAll("{port}", String(port)));
  });

  /** Loads a page with everything it imports, as a browser would. Pre-bundled files last. */
  const page = async (step, url) => {
    const versions = new Map();
    const seen = new Set();
    const main = await get(`${step}: document`, url, DOCUMENT);
    let queue = [];
    const add = (from, link, headers) => {
      const { pathname, search, origin } = new URL(link, new URL(from, "http://localhost"));
      if (origin !== "http://localhost") return;
      const full = pathname + search;
      const version = search.match(/[?&]v=([\w-]+)/)?.[1];
      if (version && (versions.get(pathname) ?? version) !== version) problems.push(`${step}: ${pathname} is loaded in two versions`);
      if (version) versions.set(pathname, version);
      if (!seen.has(full)) { seen.add(full); queue.push([full, headers]); }
    };
    const scan = (from, code) => {
      for (const [, a, b] of code.matchAll(/(?:^|[;\n}])\s*(?:import|export)\s*(?:[\w$*{][^;"'\n]*?\sfrom\s*)?["']([^"'\n]+)["']|\bimport\(\s*"([^"]+)"\s*\)/g)) add(from, a ?? b, SCRIPT);
      for (const [, asset] of code.matchAll(/^export default "(\/[^"]+\.(?:svg|png)[^"]*)"/gm)) add(from, asset, IMAGE);
    };
    const html = main.body.toString();
    for (const [, src] of html.matchAll(/<script[^>]* src="([^"]+)"/g)) add(url, src.replaceAll("&amp;", "&"), SCRIPT);
    for (const [, code] of html.matchAll(/<script type="module">([\s\S]*?)<\/script>/g)) scan(url, code);
    for (const [tag, href] of html.matchAll(/<link[^>]* href="([^"]+)"/g)) add(url, href, /stylesheet/.test(tag) ? STYLE : IMAGE);
    while (queue.length) {
      const now = queue.sort(([a], [b]) => (a < b ? -1 : 1));
      queue = [];
      for (const [link, headers] of now) {
        const res = await get(`${step}: ${name(link)}`, link, headers);
        if (/javascript/.test(res.headers["content-type"])) scan(link, res.body.toString());
      }
    }
    return { urls: [...seen], html };
  };

  // A WebSocket client that can send any header, which the ones in Node cannot.
  const sockets = [];
  const connect = (headers = {}, url = `${base}?token=${token}`) => new Promise((ok) => {
    const client = { messages: [], closed: null, status: null };
    const socket = net.connect({ port, host: "localhost" });
    let head = "";
    let buffer = Buffer.alloc(0);
    const all = { host: `localhost:${port}`, connection: "Upgrade", upgrade: "websocket", "sec-websocket-version": "13", "sec-websocket-key": randomBytes(16).toString("base64"), "sec-websocket-protocol": "vite-hmr", origin: `http://localhost:${port}`, ...headers };
    const lines = Object.entries(all).filter(([, v]) => v !== null).map(([k, v]) => `${k}: ${v}\r\n`).join("");
    const timer = setTimeout(() => { socket.destroy(); client.status ??= "no answer"; ok(client); }, 1000);
    socket.on("error", () => {});
    socket.on("close", () => { client.closed ??= "without a close frame"; clearTimeout(timer); ok(client); });
    socket.on("data", (data) => {
      if (client.status === null) {
        head += data.toString("latin1");
        const end = head.indexOf("\r\n\r\n");
        if (end < 0) return;
        clearTimeout(timer);
        client.status = Number(head.split(" ")[1]);
        client.protocol = head.match(/sec-websocket-protocol: (.*)\r/i)?.[1];
        client.head = head.slice(0, end).split("\r\n");
        data = Buffer.from(head.slice(end + 4), "latin1");
        if (client.status !== 101) return socket.end();
        const accept = createHash("sha1").update(all["sec-websocket-key"] + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").digest("base64");
        if (!head.includes(accept)) problems.push("wrong Sec-WebSocket-Accept");
        setTimeout(ok, 100, client);
      }
      buffer = Buffer.concat([buffer, data]);
      while (buffer.length >= 2) {
        let size = buffer[1] & 127;
        let at = 2;
        if (size === 126) { if (buffer.length < 4) return; size = buffer.readUInt16BE(2); at = 4; }
        else if (size === 127) { if (buffer.length < 10) return; size = Number(buffer.readBigUInt64BE(2)); at = 10; }
        if (buffer.length < at + size) return;
        const content = buffer.subarray(at, at + size);
        const opcode = buffer[0] & 15;
        buffer = buffer.subarray(at + size);
        if (opcode === 1) client.messages.push(content.toString());
        if (opcode === 8) client.closed = content.length >= 2 ? content.readUInt16BE(0) : 1005;
      }
    });
    const frame = (opcode, text) => {
      const data = Buffer.from(text);
      const mask = randomBytes(4);
      const start = data.length < 126 ? Buffer.from([128 | opcode, 128 | data.length]) : Buffer.from([128 | opcode, 254, data.length >> 8, data.length & 255]);
      socket.write(Buffer.concat([start, mask, data.map((b, i) => b ^ mask[i % 4])]));
    };
    client.send = (text) => frame(1, text);
    client.close = () => socket.destroy();
    sockets.push(client);
    socket.write(`GET ${url} HTTP/1.1\r\n${lines}\r\n`);
  });
  const handshake = async (step, headers, url) => {
    const client = await connect(headers, url);
    await sleep(100);
    record(step, { status: client.status, protocol: client.protocol, messages: client.messages.map((m) => describeMessage(m)), closed: client.closed });
    client.close();
  };

  // The frames of a stack are those of the program that made it, not of the protocol.
  function cleanStacks(text) {
    return text.replace(/("stack":")((?:[^"\\]|\\.)*)"/g, (_, key, stack) => `${key}${stack ? "<stack>" : ""}"`);
  }
  const describeMessage = (text) => JSON.parse(name(cleanStacks(text)));

  let taken = output.length;
  const log = () => {
    const lines = name(output.slice(taken)).split("\n").map((l) => l.replace(/^\d{1,2}:\d\d:\d\d [AP]M /, "<time> ").trimEnd());
    taken = output.length;
    // Whether a request or the warm-up before it fails first is a race, so what the warm-up says is left out.
    let warmUp = false;
    return lines.filter((l) => {
      if (/^<time>/.test(l)) warmUp = l.includes("Pre-transform error");
      return l && !warmUp && !/^\s+at |^\[blood-vite\]/.test(l); // what is ours alone, like why it fell back, has that name in front
    });
  };

  // The system may report one save twice, and Vite then answers twice. Which saves is not predictable,
  // so what is repeated right after itself counts once. More than that would be a fault.
  const once = (list, key, step) => list.filter((item, i) => {
    if (i > 2 && [1, 2, 3].every((n) => key(list[i - n]) === key(item))) problems.push(`${step}: the same is said more than three times`);
    return i + 1 === list.length || key(list[i + 1]) !== key(item);
  });

  /** Does something to the project and records what the page is told, and what the terminal says. */
  let hot;
  const listen = async () => {
    // Asking for the page would load its modules, so that is only done when the client is not at the root.
    if (!token) learn("/@vite/client", await request("/@vite/client", SCRIPT));
    if (!token) {
      const html = await request("/", DOCUMENT).then((r) => (r.headers.location ? request(r.headers.location, DOCUMENT) : r));
      const client = html.body.toString().match(/src="([^"]*\/@vite\/client)"/);
      if (!client) throw new Error("the page does not load the client");
      learn(client[1], await request(client[1], SCRIPT));
    }
    hot = await connect();
    if (hot.status !== 101) throw new Error(`the WebSocket was answered with ${hot.status}`);
    hot.taken = hot.messages.length;
    return hot;
  };
  const change = async (step, act) => {
    if (!hot || hot.closed) await listen();
    await sleep(150);
    log();
    hot.taken = hot.messages.length;
    await act(root);
    const want = expected?.[step]?.messages.length;
    const started = Date.now();
    let last = started;
    let count = hot.messages.length;
    // Recording waits long enough for anything to come. A replay goes on when it has as many.
    for (;;) {
      await sleep(25);
      if (hot.messages.length !== count) { count = hot.messages.length; last = Date.now(); }
      const quiet = Date.now() - last;
      const got = count - hot.taken;
      if (want === undefined ? quiet > (got ? 700 : 1500) : got >= want ? quiet > (want ? 350 : 1200) : Date.now() - started > 5000) break;
      if (hot.closed && quiet > 300) break;
    }
    const messages = once(hot.messages.slice(hot.taken), (m) => m.replace(/"timestamp":\d+/g, ""), step).map(describeMessage);
    const seen = { messages };
    if (hot.closed) seen.socket = "closed by the server";
    const heads = new Set();
    let again = false;
    seen.log = log().filter((l) => { // the same for the terminal, by what starts with a time and the lines under it
      if (l.startsWith("<time>")) { again = heads.has(l); heads.add(l); }
      return !again;
    });
    record(step, seen);
    if (hot.closed) token = "";
    return hot.messages.slice(hot.taken).map((m) => JSON.parse(m));
  };
  const edit = (file, change) => (dir) => {
    const full = path.join(dir, file);
    const before = fs.readFileSync(full, "utf8");
    const after = change(before);
    if (after === before) throw new Error(`the edit to ${file} changes nothing`);
    // One write where possible: emptying the file first is a change of its own.
    const fd = fs.openSync(full, "r+");
    fs.writeSync(fd, after, 0);
    if (Buffer.byteLength(after) < Buffer.byteLength(before)) fs.ftruncateSync(fd, Buffer.byteLength(after));
    fs.closeSync(fd);
  };
  const waitForServer = async () => {
    const until = Date.now() + 10_000;
    while (!(await listening())) { if (Date.now() > until) throw new Error("the server did not come back"); await sleep(50); }
  };

  const close = async () => {
    const processes = descendants(child.pid);
    const engine = fs.existsSync(evidence) ? fs.readFileSync(evidence, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : [];
    for (const s of sockets) s.close();
    agent.destroy();
    kill();
    remove();
    cleanUps.delete(kill);
    cleanUps.delete(remove);
    return { steps, problems, processes, engine, output };
  };
  return { root, home, port, get token() { return token; }, name, learnClient, request, get, raw, page, handshake, connect, listen, change, edit, waitForServer, record, close, log, describeMessage, get output() { return output; }, get hot() { return hot; } };
}
