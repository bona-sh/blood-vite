// What is done to a server, in order. contract.mjs records or compares the answers.
import fs from "node:fs";
import path from "node:path";
import { DOCUMENT, FETCH, IMAGE, SCRIPT, STYLE } from "./harness.mjs";

/**
 * A page in Chromium. `did(step, act)` does something and records which requests that led to, with
 * the status the server gave (304 too) or "cache" when it was not asked, and what the page says.
 */
async function inBrowser(t) {
  const { launchBrowser } = await import("../../test/templates/projects.mjs");
  const browser = await launchBrowser();
  const page = await browser.newPage();
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Network.enable");
  const requests = new Map();
  let said = [];
  const of = (id) => requests.get(id) ?? requests.set(id, {}).get(id);
  cdp.on("Network.requestWillBeSent", (e) => Object.assign(of(e.requestId), { url: e.request.url, type: e.type }));
  cdp.on("Network.requestWillBeSentExtraInfo", (e) => Object.assign(of(e.requestId), { sent: e.headers }));
  cdp.on("Network.responseReceived", (e) => { of(e.requestId).seen = e.response.fromDiskCache || of(e.requestId).memory ? "cache" : e.response.status; });
  cdp.on("Network.requestServedFromCache", (e) => { of(e.requestId).memory = true; });
  cdp.on("Network.responseReceivedExtraInfo", (e) => { of(e.requestId).status = e.statusCode; });
  const plain = (text) => t.name(text).replace(/<t\d+>/g, "<t>"); // a save that is reported twice is loaded twice
  page.on("console", (m) => said.push(`${m.type()}: ${plain(m.text())}`));
  page.on("pageerror", (e) => said.push(`page error: ${t.name(e.message)}`));
  const kinds = {};
  return {
    page,
    close: () => browser.close(),
    async did(step, act) {
      // Let what is still going on end first.
      requests.clear();
      said = [];
      await act();
      for (let last = -1, quiet = 0; quiet < 12; ) {
        await page.waitForTimeout(100).catch(() => {});
        if (requests.size + said.length === last) quiet++;
        else { last = requests.size + said.length; quiet = 0; }
      }
      const seen = [...requests.values()].filter((r) => r.url && !r.url.startsWith("data:") && r.type !== "Ping" && !r.url.includes("/favicon"));
      for (const r of seen) t.learnClient(new URL(r.url).pathname);
      const list = seen.filter((r) => r.sent?.accept !== "text/x-vite-ping").map((r) => `${r.seen === "cache" ? "cache" : (r.status ?? "failed")} ${r.type} ${plain(new URL(r.url).pathname + new URL(r.url).search).replace(/token=[\w-]+/, "token=<token>")}`);
      for (const r of seen) {
        const sent = Object.fromEntries(Object.entries(r.sent ?? {}).map(([k, v]) => [k.toLowerCase(), v]).filter(([k]) => /^(accept|sec-fetch-\w+|origin|cache-control|sec-websocket-protocol)$/.test(k)));
        if (r.sent) kinds[r.type] ??= Object.fromEntries(Object.entries(sent).map(([k, v]) => [k, t.name(v)]));
      }
      t.record(step, { requests: [...new Set(list)].sort(), says: [...new Set(said)].sort(), overlay: await page.locator("vite-error-overlay").count() });
    },
    kinds: () => t.record("what the browser sends", kinds),
  };
}
const REVALIDATE = "asked again with its etag";
/** Asks for everything on the page again, as a reload does. */
async function reload(t, urls) {
  const answers = {};
  for (const url of urls) {
    const headers = /\.css$/.test(url) ? SCRIPT : /\.svg$|\.png$/.test(url) ? IMAGE : SCRIPT;
    const first = await t.request(url, headers);
    if (!first.headers.etag) { answers[t.name(url)] = "has no etag"; continue; }
    const again = await t.request(url, { ...headers, "if-none-match": first.headers.etag });
    answers[t.name(url)] = `${again.status}, ${again.body.length ? "with" : "no"} body, headers: ${Object.keys(again.headers).filter((h) => !["date", "connection", "keep-alive"].includes(h)).sort().join(" ")}`;
  }
  t.record(REVALIDATE, answers);
}
const write = (file, text) => (root) => fs.writeFileSync(path.join(root, file), text);
const remove = (file) => (root) => fs.rmSync(path.join(root, file));
const stamp = (messages) => messages.findLast((m) => m.updates)?.updates[0].timestamp;

/** What must not be served. */
function secrets(root) {
  fs.writeFileSync(path.join(root, ".env.local"), "VITE_LOCAL=1\nPASSWORD=hunter2\n");
  fs.mkdirSync(path.join(root, "../outside"));
  fs.writeFileSync(path.join(root, "../outside/secret.txt"), "secret\n");
}

/** Everything that can be asked for by name, with the files of an app in the place of `entry` and the others. */
async function routes(t, { entry, part, css, sheet, asset, hasReact }) {
  await t.page("load", "/");
  const h = `Host: localhost:${t.port}\r\n`;
  await t.raw("the head of a transformed module, byte by byte", `GET ${css} HTTP/1.1\r\n${h}\r\n`);
  await t.raw("the head of a static file, byte by byte", `GET /favicon.svg HTTP/1.1\r\n${h}\r\n`);
  await t.raw("HTTP/1.1 without a Host", "GET / HTTP/1.1\r\n\r\n");
  await t.raw("a path that climbs out of the project", `GET /../../../../../../../../etc/passwd HTTP/1.1\r\n${h}\r\n`);
  await t.raw("not HTTP", "hello\r\n\r\n");
  await t.raw("an Upgrade without a protocol", `GET / HTTP/1.1\r\n${h}Connection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n`);

  const asks = {
    "the page by name": ["/index.html", DOCUMENT],
    "the page, no Accept": ["/", {}],
    "the page, Accept: */*": ["/", { accept: "*/*" }],
    "the page as an image": ["/", IMAGE],
    "the page with a query": ["/?a=1&b", DOCUMENT],
    "index.html as a script": ["/index.html", SCRIPT],
    "a route of the app": ["/about/team", DOCUMENT],
    "a route with a dot": ["/users/a.b", DOCUMENT],
    "a missing script": ["/nope.js", SCRIPT],
    "a missing module": ["/src/nope.ts", SCRIPT],
    "a missing module with ?import": ["/src/nope.ts?import", SCRIPT],
    "a missing stylesheet": ["/nope.css", STYLE],
    "a missing image": ["/nope.png", IMAGE],
    "a missing file, any Accept": ["/nope.png", FETCH],
    "favicon.ico": ["/favicon.ico", IMAGE],
    "a folder": ["/src", DOCUMENT],
    "a folder with a slash": ["/src/", DOCUMENT],
    "a module opened in a tab": [part, DOCUMENT],
    "a module without its extension": [part.replace(/\.tsx?$/, ""), SCRIPT],
    "a module, no headers": [entry, {}],
    "a module with ?import": [`${entry}?import`, SCRIPT],
    "a module with ?t=": [`${entry}?t=1700000000000`, SCRIPT],
    "a module with an unknown query": [`${entry}?foo`, SCRIPT],
    "a module with ?raw": [`${entry}?raw`, SCRIPT],
    "a module with ?url": [`${entry}?url`, SCRIPT],
    "a module by /@fs/": [`/@fs${t.root}${entry}`, SCRIPT],
    "a module by its path on disk": [`${t.root}${entry}`, SCRIPT],
    "the source map of a module": [`${part}.map`, FETCH],
    "a stylesheet with ?direct": [`${sheet}?direct`, FETCH],
    "a stylesheet for <link>": [sheet, STYLE],
    "a stylesheet with ?inline": [`${sheet}?inline`, SCRIPT],
    "a stylesheet with ?raw": [`${sheet}?raw`, SCRIPT],
    "a stylesheet opened in a tab": [sheet, DOCUMENT],
    "an asset": [asset, IMAGE],
    "an asset with ?import": [`${asset}?import`, SCRIPT],
    "an asset with ?url": [`${asset}?url`, SCRIPT],
    "an asset with ?raw": ["/src/assets/vite.svg?raw", SCRIPT],
    "an asset asked as a script": [asset, SCRIPT],
    "an asset with a version": [`${asset}?v=1`, IMAGE],
    "a public file": ["/favicon.svg", IMAGE],
    "a public file with a query": ["/favicon.svg?x=1", IMAGE],
    "a public file with ?import": ["/favicon.svg?import", SCRIPT],
    "a public file by /public/": ["/public/favicon.svg", IMAGE],
    "package.json": ["/package.json", FETCH],
    "a pre-bundled file without a version": ["/node_modules/.vite/deps/react.js", SCRIPT],
    "a pre-bundled file with an old version": ["/node_modules/.vite/deps/react.js?v=00000000", SCRIPT],
    "a pre-bundled file that is not there": ["/node_modules/.vite/deps/gone.js?v=00000000", SCRIPT],
    "the source map of a pre-bundled file": ["/node_modules/.vite/deps/react.js.map", FETCH],
    "the source map of a pre-bundled file that is not there": ["/node_modules/.vite/deps/gone.js.map", FETCH],
    "the metadata of pre-bundling": ["/node_modules/.vite/deps/_metadata.json", FETCH],
    "a dependency that is not pre-bundled": ["/node_modules/scheduler/index.js", SCRIPT],
    "/@id/ with a package": ["/@id/react", SCRIPT],
    "/@id/ with a virtual module nobody has": ["/@id/__x00__virtual:nobody", SCRIPT],
    "/@vite/env": ["/@vite/env", SCRIPT],
    "/@react-refresh": ["/@react-refresh", SCRIPT],
    ".env.local": ["/.env.local", FETCH],
    ".env.local with ?raw": ["/.env.local?raw", SCRIPT],
    ".env.local by /@fs/": [`/@fs${t.root}/.env.local`, FETCH],
    "a file outside the project": [`/@fs${t.home}/outside/secret.txt`, FETCH],
    "a file outside the project with ?raw": [`/@fs${t.home}/outside/secret.txt?raw`, SCRIPT],
    "a file outside the project that is not there": [`/@fs${t.home}/outside/nope.txt`, FETCH],
    "a bad escape": ["/%", DOCUMENT],
    "a bad UTF-8 escape": ["/src/%E0%A4%A.ts", SCRIPT],
    "a # in the request": [`${entry}#x`, SCRIPT],
    "two slashes": [`/${entry}`, SCRIPT],
    "the ping of the client": ["/", { accept: "text/x-vite-ping" }],
    "open in editor without a file": ["/__open-in-editor", FETCH],
  };
  for (const [step, [url, headers]] of Object.entries(asks)) if (hasReact || !/pre-bundl|react/i.test(step + url)) await t.get(step, url, headers);

  await t.get("HEAD of the page", "/", DOCUMENT, { method: "HEAD" });
  await t.get("HEAD of a module", css, SCRIPT, { method: "HEAD" });
  await t.get("HEAD of a static file", "/favicon.svg", IMAGE, { method: "HEAD" });
  await t.get("POST to the page", "/", { ...DOCUMENT, "content-type": "text/plain" }, { method: "POST", body: "x" });
  await t.get("POST to a module", css, SCRIPT, { method: "POST", body: "x" });
  await t.get("POST to a static file", "/favicon.svg", FETCH, { method: "POST", body: "x" });
  for (const range of ["bytes=0-9", "bytes=9000-99999", "bytes=99999-"]) await t.get(`a static file, Range: ${range}`, "/favicon.svg", { ...IMAGE, range });
  await t.get("a module, Range: bytes=0-9", css, { ...SCRIPT, range: "bytes=0-9" });
  await t.get("a module, gzip accepted", css, { ...SCRIPT, "accept-encoding": "gzip, deflate, br, zstd" });
  const { etag } = (await t.request(css, SCRIPT)).headers;
  await t.get("the etag of an imported stylesheet used for <link>", css, { ...STYLE, "if-none-match": etag });

  for (const origin of ["http://localhost:3000", "https://app.localhost", "http://127.0.0.1", "http://evil.example", "null"]) {
    await t.get(`Origin: ${origin}`, css, { ...SCRIPT, origin });
    await t.get(`preflight, Origin: ${origin}`, css, { origin, "access-control-request-method": "GET", "access-control-request-headers": "x-custom" }, { method: "OPTIONS" });
  }
  await t.get("OPTIONS without an Origin", css, {}, { method: "OPTIONS" });
  for (const host of ["127.0.0.1", "[::1]:1234", "app.localhost", "192.168.0.7:5173", "evil.example", "localhost.evil.example"]) await t.get(`Host: ${host}`, css, { ...SCRIPT, host });
}

export const scenarios = {
  "vanilla-ts load": {
    app: "vanilla-ts",
    async run(t) {
      const { urls } = await t.page("first load", "/");
      await reload(t, urls);
    },
  },

  "react-ts load": {
    app: "react-ts",
    async run(t) {
      const { urls } = await t.page("first load", "/");
      await reload(t, urls);
    },
  },

  features: {
    app: "vanilla-ts",
    overlay: "features",
    prepare(root) {
      fs.mkdirSync(path.join(root, "../outside"));
      fs.writeFileSync(path.join(root, "../outside/shared.ts"), 'export const shared: string = "from outside the project";\n');
      fs.writeFileSync(path.join(root, "../outside/secret.txt"), "secret\n");
    },
    async run(t) {
      await t.page("first load", "/");
      await t.page("another page", "/nested.html");
      await t.page("another page, without .html", "/nested");
      for (const url of ["/src/feat/worker.ts?worker_file&type=module", "/src/feat/data.json", "/src/feat/data.json?raw", "/src/feat/a.module.css?direct"]) await t.get(url, url, SCRIPT);
      await t.get("a CSS module that a stylesheet link asks for", "/src/feat/a.module.css", STYLE);
      await t.get("a file outside the project that was imported", `/@fs${t.home}/outside/shared.ts`, SCRIPT);
      await t.get("a file outside the project that was not", `/@fs${t.home}/outside/secret.txt`, FETCH);
      await t.change("CSS module edit", t.edit("src/feat/a.module.css", (s) => s.replace("green", "teal")));
      await t.change("edit of a CSS module that another composes", t.edit("src/feat/b.module.css", (s) => s.replace("bold", "normal")));
      await t.change("edit of an @import-ed CSS file", t.edit("src/feat/imported.css", (s) => s.replace("purple", "navy")));
      await t.change("edit of a linked CSS file", t.edit("src/feat/linked.css", (s) => s.replace(".inner", ".deep")));
      await t.change("edit of a CSS file that is only linked", t.edit("src/feat/only-linked.css", (s) => s.replace("red", "blue")));
      await t.get("that file for the new <link>", "/src/feat/only-linked.css?t=1700000000000", STYLE);
      await t.change("CSS syntax error", t.edit("src/feat/a.module.css", (s) => `${s}.broken {`));
      await t.change("the page asks for the broken CSS", () => t.request("/src/feat/a.module.css", SCRIPT));
      await t.get("the broken CSS", "/src/feat/a.module.css", SCRIPT);
      await t.change("the CSS is fixed", t.edit("src/feat/a.module.css", (s) => s.replace(".broken {", "")));
      await t.get("the fixed CSS", "/src/feat/a.module.css", SCRIPT);
      await t.change("JSON edit", t.edit("src/feat/data.json", (s) => s.replace('"data"', '"other"')));
      await t.change("asset edit", t.edit("src/feat/small.svg", (s) => s.replace('width="1"', 'width="2"')));
      await t.change("edit of a lazily imported module", t.edit("src/feat/lazy.ts", (s) => s.replace("hello", "goodbye")));
      await t.change("new file that a glob matches", write("src/feat/pages/three.ts", 'export const page = "three";\n'));
      await t.get("the module with the glob after it", "/src/features.ts", SCRIPT);
      await t.change("that file deleted", remove("src/feat/pages/three.ts"));
      await t.change("edit of a file outside the project", t.edit("../outside/shared.ts", (s) => s.replace("outside", "far outside")));
      await t.change("edit of a page that is not open", t.edit("nested.html", (s) => s.replace("Another", "Yet another")));
    },
  },

  // What a project without a plugin has, but for what "features" has: nothing in it needs Node.
  plain: {
    app: "vanilla-ts",
    overlay: "plain",
    // Written here, because git may change how the lines of a file end.
    prepare: write("src/lib/crlf.ts", 'import { one } from "./one.mjs"\r\nexport const crlf: number = one\r\n'),
    async run(t) {
      await t.page("first load", "/");
      await t.page("a page in a folder", "/sub/");
      await t.page("another page there", "/sub/page");
      const asks = ["/src/lib/%C3%BCn%C3%AF.ts", "/src/lib/a%20b.ts?t=1700000000000", "/@/plain.js", "/src/notes.txt", "/src/notes.txt?import", "/src/big.svg?raw", "/src/big.svg?inline", "/src/assets/vite.svg?no-inline", "/src/plain.ts?url", "/with space.txt?url", "/src/hot.ts?import&t=1700000000000", "/@id//src/self.ts", "/src/nope"];
      for (const url of asks) await t.get(`${url} as a script`, encodeURI(decodeURI(url)), SCRIPT);
      for (const url of ["/@/plain.js", "/src/notes.txt", "/with%20space.txt", "/src/lib/a%20b.ts", "/sub", "/sub/page.html", "/src/../index.html", "/.env", "/.ENV"]) await t.get(`${url} by fetch`, url, FETCH);
      await t.get("a route with a query", "/some/route?x=%zz", DOCUMENT);
    },
  },

  "routes and errors": {
    app: "react-ts",
    prepare: secrets,
    run: (t) => routes(t, { entry: "/src/main.tsx", part: "/src/App.tsx", css: "/src/App.css", sheet: "/src/index.css", asset: "/src/assets/react.svg", hasReact: true }),
  },

  "vanilla-ts routes and errors": {
    app: "vanilla-ts",
    prepare: secrets,
    run: (t) => routes(t, { entry: "/src/main.ts", part: "/src/counter.ts", css: "/src/style.css", sheet: "/src/style.css", asset: "/src/assets/typescript.svg" }),
  },

  websocket: {
    app: "vanilla-ts",
    async run(t) {
      await t.request("/@vite/client");
      await t.listen();
      const token = `/?token=${t.token}`;
      await t.handshake("the client of the page", {}, token);
      await t.handshake("no token", {}, "/");
      await t.handshake("a wrong token", {}, "/?token=wrong");
      await t.handshake("no token and no Origin", { origin: null }, "/");
      await t.handshake("another Origin with the token", { origin: "http://evil.example" }, token);
      await t.handshake("another Host with the token", { host: "evil.example" }, token);
      await t.handshake("another path", {}, `/ws${token.slice(1)}`);
      await t.handshake("no protocol", { "sec-websocket-protocol": null }, token);
      await t.handshake("an unknown protocol", { "sec-websocket-protocol": "other" }, token);
      await t.handshake("two protocols", { "sec-websocket-protocol": "vite-hmr, other" }, token);
      await t.handshake("the ping of the client", { "sec-websocket-protocol": "vite-ping" }, "/");
      await t.handshake("the ping from anywhere", { "sec-websocket-protocol": "vite-ping", origin: "http://evil.example", host: "evil.example" }, "/");
      await t.handshake("an old version", { "sec-websocket-version": "7" }, token);
      const client = await t.connect({}, token);
      for (const text of ["not json", "{}", '{"type":"custom"}', '{"type":"custom","event":"unknown","data":1}', '{"type":"ping"}', `{"type":"custom","event":"big","data":"${"x".repeat(60_000)}"}`]) client.send(text);
      await new Promise((ok) => setTimeout(ok, 200));
      t.record("messages that mean nothing", { messages: client.messages.map(t.describeMessage), closed: client.closed });
      const second = await t.connect({}, token);
      await t.change("both of two pages are told", t.edit("index.html", (s) => s.replace("scaffold", "changed")));
      t.record("the second page", { messages: second.messages.map(t.describeMessage) });
    },
  },

  "an error before the page listens": {
    app: "vanilla-ts",
    prepare(root) {
      const file = path.join(root, "src/counter.ts");
      fs.writeFileSync(file, fs.readFileSync(file, "utf8").replace("(element", "element"));
    },
    async run(t) {
      await t.page("load", "/");
      await t.listen();
      t.record("the first page to connect", { messages: t.hot.messages.map(t.describeMessage) });
      const second = await t.connect();
      t.record("the next page", { messages: second.messages.map(t.describeMessage) });
      t.record("terminal", { log: t.log().filter((l) => !/VITE|➜/.test(l)) });
    },
  },

  "vanilla-ts changes": {
    app: "vanilla-ts",
    async run(t) {
      await t.change("edit before anything was loaded", t.edit("src/counter.ts", (s) => s.replace("Count is", "Count:")));
      await t.page("load", "/");
      await t.change("edit of the entry", t.edit("src/main.ts", (s) => s.replace("Explore Vite", "Explore the edit")));
      await t.page("load after the entry edit", "/");
      await t.change("edit of a module it imports", t.edit("src/counter.ts", (s) => s.replace("Count:", "Counted")));
      await t.page("load after the module edit", "/");
      const css = await t.change("CSS edit", t.edit("src/style.css", (s) => `${s}\nbody { outline: 0 solid red; }\n`));
      await t.get("the updated CSS", `/src/style.css?t=${stamp(css)}`, SCRIPT);
      await t.change("CSS edit undone", t.edit("src/style.css", (s) => s.replace("\nbody { outline: 0 solid red; }\n", "")));
      await t.change("saved without a change", (root) => fs.writeFileSync(path.join(root, "src/style.css"), fs.readFileSync(path.join(root, "src/style.css"))));
      await t.change("saved by an editor that replaces the file", (root) => {
        fs.writeFileSync(path.join(root, "src/style.css.tmp"), `${fs.readFileSync(path.join(root, "src/style.css"))}\n`);
        fs.renameSync(path.join(root, "src/style.css.tmp"), path.join(root, "src/style.css"));
      });
      await t.change("image edit", t.edit("src/assets/vite.svg", (s) => s.replace("<svg ", '<svg data-edited="" ')));
      await t.get("the entry after the image edit", "/src/main.ts", SCRIPT);
      await t.change("HTML edit", t.edit("index.html", (s) => s.replace("<title>scaffold", "<title>edited")));
      await t.change("edit of a public file", t.edit("public/favicon.svg", (s) => s.replace("<svg ", '<svg data-edited="" ')));
      await t.change("new public file", write("public/new.txt", "new\n"));
      await t.get("the new public file", "/new.txt", FETCH);
      await t.change("public file deleted", remove("public/new.txt"));
      await t.get("the deleted public file", "/new.txt", IMAGE);
      await t.change("new file that nothing imports", write("src/extra.ts", "export const extra = 1;\n"));
      await t.change("edit of a file that nothing imports", write("src/extra.ts", "export const extra = 2;\n"));
      await t.change("the entry imports it", t.edit("src/main.ts", (s) => `import { extra } from './extra.ts'\nconsole.log(extra)\n${s}`));
      await t.page("load with the new import", "/");
      await t.change("the imported file is deleted", remove("src/extra.ts"));
      await t.get("the entry without the file", "/src/main.ts", SCRIPT);
      await t.change("the imported file is back", write("src/extra.ts", "export const extra = 3;\n"));
      await t.page("load with the file back", "/");
      await t.change("syntax error", t.edit("src/counter.ts", (s) => s.replace("(element", "element")));
      await t.change("the page reloads and asks for the broken module", () => t.request("/src/counter.ts", SCRIPT));
      await t.get("the broken module", "/src/counter.ts", SCRIPT);
      await t.get("the page with a broken module", "/", DOCUMENT);
      await t.change("the syntax error is fixed", t.edit("src/counter.ts", (s) => s.replace("element:", "(element:")));
      await t.page("load after the fix", "/");
      const badCss = await t.change("CSS syntax error", t.edit("src/style.css", (s) => `${s}\n.broken {`));
      await t.change("the page asks for the broken CSS", () => t.request(`/src/style.css?t=${stamp(badCss)}`, SCRIPT));
      await t.change("the CSS is fixed", t.edit("src/style.css", (s) => s.replace("\n.broken {", "")));
      await t.change("the entry does not import CSS any more", t.edit("src/main.ts", (s) => s.replace("import './style.css'\n", "")));
      await t.change("the page asks for the entry without it", () => t.request("/src/main.ts", SCRIPT));
    },
  },

  "react-ts changes": {
    app: "react-ts",
    async run(t) {
      await t.page("load", "/");
      const again = (what, messages, url = "/src/App.tsx") => t.get(what, `${url}?t=${stamp(messages)}`, SCRIPT);
      await again("the updated component", await t.change("component edit", t.edit("src/App.tsx", (s) => s.replace("Explore Vite", "Explore the edit"))));
      await t.get("the entry after it", "/src/main.tsx", SCRIPT);
      await again("the updated CSS", await t.change("CSS edit", t.edit("src/App.css", (s) => `${s}\nbody { outline: 0 solid red; }\n`)), "/src/App.css");
      await t.get("the component after the CSS edit", "/src/App.tsx", SCRIPT);
      await t.change("image edit", t.edit("src/assets/react.svg", (s) => s.replace("<svg ", '<svg data-edited="" ')));
      await t.change("edit of the entry", t.edit("src/main.tsx", (s) => `${s}\nconsole.log('entry')\n`));
      await t.page("load after the entry edit", "/");
      await t.change("HTML edit", t.edit("index.html", (s) => s.replace("<title>scaffold", "<title>edited")));

      const bad = await t.change("syntax error", t.edit("src/App.tsx", (s) => s.replace("import viteLogo from", "import viteLogo form")));
      await t.change("the page asks for the broken component", () => t.request(`/src/App.tsx?t=${stamp(bad)}`, SCRIPT));
      await again("the broken component", bad);
      await again("the fixed component", await t.change("the syntax error is fixed", t.edit("src/App.tsx", (s) => s.replace("import viteLogo form", "import viteLogo from"))));
      const jsx = await t.change("JSX error", t.edit("src/App.tsx", (s) => s.replace("</h1>", "</h2>")));
      await t.change("the page asks for the component with the JSX error", () => t.request(`/src/App.tsx?t=${stamp(jsx)}`, SCRIPT));
      await t.change("the JSX error is fixed", t.edit("src/App.tsx", (s) => s.replace("</h2>", "</h1>")));
      const missing = await t.change("import of a file that is not there", t.edit("src/App.tsx", (s) => `import Card from './Card'\n${s}`.replace("<h1>", "<Card /><h1>")));
      await t.change("the page asks for the component with the missing import", () => t.request(`/src/App.tsx?t=${stamp(missing)}`, SCRIPT));
      const made = await t.change("that file is made", write("src/Card.tsx", "export default function Card() {\n  return <b>card</b>\n}\n"));
      await t.page("load with the new component", "/");
      const card = await t.change("edit of the new component", t.edit("src/Card.tsx", (s) => s.replace("card<", "Card<")));
      await again("the edited new component", card, "/src/Card.tsx");
      const mixed = await t.change("the component also exports a constant", t.edit("src/Card.tsx", (s) => `${s}export const size = 1\n`));
      await again("the component with a constant", mixed, "/src/Card.tsx");
      await t.change("the page cannot accept that and says so", () => t.hot.send(JSON.stringify({ type: "custom", event: "vite:invalidate", data: { path: "/src/Card.tsx", message: 'Could not Fast Refresh (export "size" added)', firstInvalidatedBy: "/src/Card.tsx" } })));
      await t.change("the new component is deleted", remove("src/Card.tsx"));
      await t.change("the page asks for the component that imports it", () => t.request("/src/App.tsx", SCRIPT));
      const without = await t.change("the import is removed", t.edit("src/App.tsx", (s) => s.replace("import Card from './Card'\n", "").replace("<Card />", "")));
      await t.change("the page asks for the component without the import", () => t.request(`/src/App.tsx?t=${stamp(without)}`, SCRIPT));
      const dep = await t.change("import of a dependency that is not pre-bundled yet", t.edit("src/App.tsx", (s) => `import { unstable_now } from 'scheduler'\nconsole.log(unstable_now)\n${s}`));
      await t.change("the page asks for the component with the new dependency", async () => {
        const res = await t.request(`/src/App.tsx?t=${stamp(dep)}`, SCRIPT);
        const [url] = res.body.toString().match(/\/node_modules\/\.vite\/deps\/scheduler\.js\?v=\w+/) ?? [];
        t.record("the new dependency", { url: t.name(url), status: (await t.request(url, SCRIPT)).status });
      });
      await t.page("load with the new dependency", "/");
    },
  },

  "react-ts with a CSS module and JSON": {
    app: "react-ts",
    prepare(root) {
      write("src/Card.module.css", ".card { color: green; }\n")(root);
      write("src/card.json", '{ "title": "Card" }\n')(root);
      write("src/Card.tsx", "import styles from './Card.module.css'\nimport data from './card.json'\n\nexport function Card() {\n  return <b className={styles.card}>{data.title}</b>\n}\n")(root);
      const app = path.join(root, "src/App.tsx");
      fs.writeFileSync(app, `import { Card } from './Card'\n${fs.readFileSync(app, "utf8").replace("<h1>", "<Card /><h1>")}`);
    },
    async run(t) {
      await t.page("load", "/");
      const css = await t.change("CSS module edit", t.edit("src/Card.module.css", (s) => s.replace("green", "teal")));
      await t.get("the component after it", `/src/Card.tsx?t=${stamp(css)}`, SCRIPT);
      await t.change("JSON edit", t.edit("src/card.json", (s) => s.replace("Card", "Title")));
    },
  },

  "configuration changes": {
    app: "react-ts",
    async run(t) {
      await t.page("load", "/");
      const back = async (what) => {
        await t.waitForServer();
        await t.get(`the client after ${what}`, "/@vite/client", SCRIPT);
        await t.get(`the page after ${what}`, "/", DOCUMENT);
        await t.get(`the component after ${what}`, "/src/App.tsx", SCRIPT);
      };
      const before = t.token || (await t.listen(), t.token);
      await t.change("new .env", write(".env", "VITE_TITLE=one\n"));
      await back("the new .env");
      t.record("the token", { changed: before !== t.token });
      await t.change(".env edit", write(".env", "VITE_TITLE=two\n"));
      await t.waitForServer();
      await t.get("/@vite/env after the edit", "/@vite/env", SCRIPT);
      await t.change("new .env.production", write(".env.production", "VITE_TITLE=production\n"));
      await t.change(".env deleted", remove(".env"));
      await t.waitForServer();
      await t.change("vite.config.ts edit", t.edit("vite.config.ts", (s) => s.replace("plugins:", "base: '/app/',\n  plugins:")));
      await back("the new base");
      for (const [step, url, headers] of [["the client with it", "/app/@vite/client", SCRIPT], ["the root", "/", DOCUMENT], ["the base", "/app/", DOCUMENT], ["the base without its slash", "/app", DOCUMENT], ["a module without the base", "/src/App.tsx", SCRIPT], ["a page without the base", "/about", DOCUMENT], ["a module with it", "/app/src/App.tsx", SCRIPT], ["a public file with it", "/app/favicon.svg", IMAGE]]) await t.get(`base /app/: ${step}`, url, headers);
      await t.change("vite.config.ts with an error", t.edit("vite.config.ts", (s) => s.replace("base: '/app/',", "base: '/app/")));
      await t.get("the server after a failed restart", "/app/", DOCUMENT);
      await t.change("vite.config.ts is fixed", t.edit("vite.config.ts", (s) => s.replace("base: '/app/\n", "\n")));
      await t.waitForServer();
      await t.page("load after the fix", "/");
      await t.change("package.json edit", t.edit("package.json", (s) => s.replace('"0.0.0"', '"0.0.1"')));
      await t.change("tsconfig.app.json edit", t.edit("tsconfig.app.json", (s) => s.replace('"react-jsx"', '"react-jsxdev"')));
      await t.change("tsconfig.json edit", t.edit("tsconfig.json", (s) => `${s}\n`));
      await t.change("package-lock.json edit", t.edit("package-lock.json", (s) => `${s}\n`));
      await t.change("edit in node_modules", t.edit("node_modules/react/index.js", (s) => `${s}\n`));
      await t.change("new file in node_modules/.vite", write("node_modules/.vite/x.txt", "x"));
    },
  },

  // The options here are ones that the native server has, so that it is the one that starts again.
  "native configuration changes": {
    app: "react-ts",
    async run(t) {
      await t.page("load", "/");
      const back = async (what) => {
        await t.waitForServer();
        await t.get(`the page after ${what}`, "/", DOCUMENT);
        await t.get(`the component after ${what}`, "/src/App.tsx", SCRIPT);
      };
      await t.change("new .env", write(".env", "VITE_TITLE=one\n"));
      await back("the new .env");
      await t.change("vite.config.ts edit", t.edit("vite.config.ts", (s) => s.replace("plugins:", "define: { __WHO__: '1' },\n  plugins:")));
      await back("the new option");
      await t.change("vite.config.ts with an error", t.edit("vite.config.ts", (s) => s.replace("{ __WHO__: '1' },", "{ __WHO__: '1' ,")));
      await back("a failed restart");
      await t.change("component edit after a failed restart", t.edit("src/App.tsx", (s) => s.replace("Explore Vite", "Explore the edit")));
      await t.change("vite.config.ts is fixed", t.edit("vite.config.ts", (s) => s.replace("{ __WHO__: '1' ,", "{ __WHO__: '2' },")));
      await back("the fix");
      await t.page("load after the fix", "/");
      await t.change("component edit", t.edit("src/App.tsx", (s) => s.replace("Explore the edit", "Explore it")));
      await t.change("package.json edit", t.edit("package.json", (s) => s.replace('"0.0.0"', '"0.0.1"')));
      await t.change("tsconfig.app.json edit", t.edit("tsconfig.app.json", (s) => s.replace('"react-jsx"', '"react-jsxdev"')));
      await t.change("tsconfig.json edit", t.edit("tsconfig.json", (s) => `${s}\n`));
      await t.change("package-lock.json edit", t.edit("package-lock.json", (s) => `${s}\n`));
      await t.change("edit in node_modules", t.edit("node_modules/react/index.js", (s) => `${s}\n`));
      await t.change("new file in node_modules/.vite", write("node_modules/.vite/x.txt", "x"));
      await t.change(".env deleted", remove(".env"));
      await back("the end of .env");
    },
  },

  "react-ts in a browser": {
    app: "react-ts",
    async run(t) {
      const b = await inBrowser(t);
      try {
        const url = `http://localhost:${t.port}/`;
        await b.did("first load", () => b.page.goto(url));
        await b.did("reload", () => b.page.reload());
        await b.page.click("button.counter");
        await b.did("component edit", () => t.edit("src/App.tsx", (s) => s.replace("Explore Vite", "Explore the edit"))(t.root));
        t.record("the page after it", { counter: await b.page.textContent("button.counter"), edited: await b.page.getByText("Explore the edit").count() });
        await b.did("CSS edit", () => t.edit("src/App.css", (s) => `${s}\nbody { outline: 0 solid rgb(1, 2, 3); }\n`)(t.root));
        t.record("the page after the CSS edit", { counter: await b.page.textContent("button.counter"), outline: await b.page.evaluate(() => getComputedStyle(document.body).outlineColor) });
        await b.did("syntax error", () => t.edit("src/App.tsx", (s) => s.replace("import viteLogo from", "import viteLogo form"))(t.root));
        await b.did("the syntax error is fixed", () => t.edit("src/App.tsx", (s) => s.replace("import viteLogo form", "import viteLogo from"))(t.root));
        t.record("the page after the fix", { counter: await b.page.textContent("button.counter") });
        await b.did("edit of the entry", () => t.edit("src/main.tsx", (s) => `${s}\nconsole.log('entry')\n`)(t.root));
        await b.kinds();
      } finally { await b.close(); }
    },
  },

  "vanilla-ts in a browser": {
    app: "vanilla-ts",
    async run(t) {
      const b = await inBrowser(t);
      try {
        await b.did("first load", () => b.page.goto(`http://localhost:${t.port}/`));
        await b.did("edit of a module", () => t.edit("src/counter.ts", (s) => s.replace("Count is", "Count:"))(t.root));
        await b.did("CSS edit", () => t.edit("src/style.css", (s) => `${s}\nbody { outline: 0 solid rgb(1, 2, 3); }\n`)(t.root));
        await b.did("HTML edit", () => t.edit("index.html", (s) => s.replace("<title>scaffold", "<title>edited"))(t.root));
      } finally { await b.close(); }
    },
  },
};
