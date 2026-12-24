# What a server has to answer to be Vite 8.4.5

Recorded on 24 December 2026 from real Vite 8.4.5 with `@vitejs/plugin-react` 6.4.0 and React 19.3.1, macOS arm64, Node 22, on the `vanilla-ts` and `react-ts` projects of `create-vite` 9.4.2 and one project with more features. Every sentence below was seen in a recording, except those marked *(source)*, which were only read in Vite's code.

- [The recordings and how to replay them](#1-the-recordings)
- [Easy to get wrong](#2-easy-to-get-wrong): read this first
- [Start and stop](#3-start-and-stop), [requests](#4-requests), [modules](#5-what-a-module-looks-like), [pre-bundled dependencies](#6-pre-bundled-dependencies), [React](#7-react)
- [WebSocket](#8-websocket), [what a change sends](#9-what-a-change-sends), [errors](#10-errors), [restart](#11-restart)
- [When to fall back](#12-what-this-says-about-falling-back)
- [Which playgrounds a native server can serve](#13-playgrounds-without-javascript), [how to run them against it](#14-running-the-playgrounds-against-a-native-program)
- [What to keep of the old server](#15-the-old-server-73479f11)
- [Not covered](#16-not-covered)

## 1. The recordings

```sh
cd native/fixtures
node contract.mjs -- ./my-server dev --port '{port}' --strictPort     # compare any server
node contract.mjs --engine native -- ...     # also fail when Node had a part in it, see 14
node contract.mjs --only "websocket" --all --skip log -- ...
node contract.mjs --vite                     # real Vite, has to be equal everywhere
node contract.mjs --record                   # write the recordings again
```

| File | Holds |
|---|---|
| `apps/` | the two projects as `create-vite` writes them with their lockfiles, and `features`, which is copied over `vanilla-ts` |
| `scenarios.mjs` | what is done: requests, edits, handshakes |
| `recordings/` | what Vite answered, one file per scenario |
| `harness.mjs` | starts a server on a fresh copy of the project and gives names to what differs from run to run |
| `playgrounds.mjs`, `playgrounds.json` | section 13 |

What follows from other values is checked and recorded as that: `etag: "of the code, without its source map"`. Timestamps become `<t1>`, `<t2>` in the order they were first seen, so a wrong `?t=` is found. `?v=` becomes `<v>`, and loading one dependency in two versions is an error of its own. Bodies over 16 KB are kept as size and hash; `--save <dir>` keeps them all, to compare by hand.

The harness starts the server with a clean environment. Vite looks for the variables of coding agents, and when it finds one it turns `server.forwardConsole` on, which changes `/@vite/client` *(source)*.

There are 12 scenarios with 580 steps. The last two load the apps in Chromium and show what is asked again, from the cache or not at all, and that state is kept.

It was checked three ways: real Vite replayed against its own recording is equal, three times in a row, the `blood-vite` fork, installed outside the project, is equal except for the terminal in two steps, where it says that the project has a real Vite, and a server that answers 404 to everything has 2 equal steps. OJ 0.5.20 had 3 equal steps: it has its own client (`/@oj/client.js`), its own dependency URLs (`/@oj-deps/`) and no `/@vite/client` in the page. **Following OJ's code does not lead to Vite's protocol.**

## 2. Easy to get wrong

1. **`Sec-Fetch-Dest` changes the answer.** With `document` (or `iframe`, `frame`, `fencedframe`) a module is not transformed: `/src/App.tsx` opened in a tab is the raw file. With `script` everything is transformed, `/src/assets/react.svg` too, and a missing file is a 404. Without it a missing `/nope.png` is the page, status 200.
2. **`Accept: text/css` changes the answer** for the same URL: CSS for `<link>`, a JavaScript module otherwise. The two have different etags, and an etag of one sent for the other must not give 304.
3. **Etags are of the code before the source map is added**: `W/"<length in hex>-<27 characters of base64 SHA-1>"`. For static files `W/"<size>-<mtime in ms>"`.
4. **Reloading asks for the same URLs again**, so 304 must work for every one of them. Only pre-bundled dependencies are not asked again.
5. **SVGs below 4096 bytes become `data:` URLs in development too**, in JavaScript, in CSS and in `style=""`, but not in `<img src>`. Other images never do.
6. **CSS that needs nothing is not parsed.** `.broken {` in a plain file is served as it is, without an error. The same in a CSS module or beside an `@import` or `url()` is a PostCSS error.
7. **An edited CSS module is a full reload** unless its importer accepts it, because its exports may have changed. In React it is an update of the component.
8. **After an import could not be resolved, the importer no longer accepts itself**, so the edit that fixes it reloads the page.
9. **Saving without a change sends an update.** Nothing compares contents.
10. **Edits to files under `public/` send nothing**, and neither does `package.json`, a lockfile, or a `tsconfig.app.json`. `tsconfig.json` sends a full reload.
11. **An upgrade that is not for Vite gets no answer at all**, the socket stays open. A bad token gets 400.
12. **The first page to connect after an error gets the error**, later ones do not.
13. **There is a lock file.** A second `vite` in the same project stops with an error.
14. `localhost` is one address, the first that the system gives. Here that is `::1`, and nothing listens on `127.0.0.1`.
15. A save can be reported twice by the system, and Vite then sends two updates with two timestamps. The replay counts that once.

## 3. Start and stop

`vite [root]`, options `--host [host] --port <n> --strictPort --open [path] --cors --force -c/--config --base -l/--logLevel --clearScreen -d/--debug -f/--filter -m/--mode --bypass-lock` and the ones in `cli.ts`. An option can also be written `--strict-port`. An unknown option is an error.

```
(empty line)
  VITE v8.4.5  ready in 209 ms
(empty line)
  ➜  Local:   http://localhost:5173/
  ➜  Network: use --host to expose
```

With `--host` there is one `Network` line per address, followed by the name of the interface.

| Case | What happens |
|---|---|
| port in use | `Port 5173 is in use, trying another one...`, then the next |
| SIGTERM | exit 143 |
| second server in the project | `Found another Vite dev process for this project at <url> (PID <pid>). Pass --bypass-lock to bypass this check.`, exit 1 |

The lock is `node_modules/.vite/lock/<hash>.json` with `command root configFile mode pid startTime urls`, removed at exit. A native server has to write and read it: otherwise it and a real Vite serve the same project and write the same `node_modules/.vite/deps`. The file name is `getHash()` of the text, the start time comes from `processStartTime.ts` *(source)*.

## 4. Requests

In this order, the first that answers wins *(source: `applyMiddlewares` in `server/index.ts`; each row was recorded)*:

| # | When | Answer |
|---|---|---|
| 1 | `#` in the target | 400 |
| 2 | always | CORS: `Vary: Origin`; `Access-Control-Allow-Origin` with the origin when it is `http(s)://` + `localhost`, `*.localhost`, `127.0.0.1` or `[::1]`, any port. Every `OPTIONS` ends here with 204, `Access-Control-Allow-Methods: GET,HEAD,PUT,PATCH,POST,DELETE`, the requested headers, and `Vary: Origin, Access-Control-Request-Headers`; for a foreign origin the same without `Allow-Origin` |
| 3 | `Host` is no IP address, no `localhost` and no `*.localhost` | 403, `text/plain`: ``Blocked request. This host ("evil.example") is not allowed.`` and how to allow it |
| 4 | `Sec-Fetch-Dest` is a document | adds `Vary: Sec-Fetch-Dest` and goes on |
| 5 | `If-None-Match` is the etag of the module at exactly this URL, not CSS | 304 |
| 6 | `server.proxy` | *(source)* |
| 7 | `base` is not `/` | outside it: `/` and `/index.html` are 302 to it, others 404 with `did you mean to visit /app/about instead?`, as HTML with a link for `Accept: text/html`, else as text. `/app` without the slash is 404 too |
| 8 | `/__open-in-editor?file=` | opens it; without `file` 500 |
| 9 | `Accept: text/x-vite-ping` | 204 |
| 10 | a file in `public/`, without `?import` or `?url` | the file |
| 11 | GET or HEAD, no document, and script, JS, CSS, `?import` or `html-proxy` | the module, section 5 |
| 12 | `/@fs/<path>` | the file, if allowed |
| 13 | a file in the project, not `.html`, not ending in `/` | the file |
| 14 | GET or HEAD with `Accept` empty, `text/html` or `*/*` | `/a` → `/a.html`, `/a/` → `/a/index.html` if there, else `/index.html`. Not for `/favicon.ico` |
| 15 | `.html`, `Sec-Fetch-Dest` is not `script` | the page |
| 16 | the rest | 404, empty |

What came out of it for the React project:

| Request | Answer |
|---|---|
| `/about/team`, `/src/`, `/users/a.b`, `/nope.css` for `<link>` | the page, 200 |
| `/nope.js`, `/src/nope.ts?import` for a script | 404, empty |
| `/index.html` for a script | 500, the page is parsed as JavaScript |
| `/src/App`, `//src/main.tsx`, `/src/main.tsx?t=1700000000000`, `?import` | like `/src/App.tsx`, `/src/main.tsx` |
| `/Users/me/app/src/main.tsx`, a path on disk | like `/@fs/Users/me/app/src/main.tsx` |
| `/src/App.tsx.map` | its source map as JSON, once the module was loaded |
| `/public/favicon.svg` | the file (Vite warns only for transformed requests) |
| `/favicon.svg?import` for a public file nobody imported | 404 |
| `POST /` | 404 |
| `POST /src/App.css` | the raw file, 200 |
| `/%`, a bad UTF-8 escape | 404 |
| `/../../etc/passwd`, sent as it is | the page: `..` is not followed |
| `/.env.local`, with `?raw`, or by `/@fs/` | 403, `403 Restricted` as HTML with the allowed folders |
| `/@fs/` outside the workspace | 403 when the file is there, the page when not |
| the same file once a module imports it | 200 |

`server.fs.deny` is `.env .env.* *.{crt,pem,key,p12,pfx,cer,der} .npmrc .yarnrc.yml **/.git/**`, in any folder, upper or lower case *(source)*. `server.fs.allow` is the workspace root, and the folder of the client when Vite is installed outside it. Node answers by itself: 400 without `Host` or for what is no HTTP, 431 for more than 16 KB of headers.

### Headers

As sent, in this order. `Etag` and `ETag` are what they are.

| Module, CSS, page, map | Static file |
|---|---|
| `Vary: Origin` | `Vary: Origin` |
| `Content-Type: text/javascript` | `Content-Length` |
| `Cache-Control: no-cache` | `Content-Type: image/svg+xml` |
| `Etag: W/"e00-..."` | `Last-Modified` |
| `Date` | `ETag: W/"9522-1798112400150"` |
| `Connection: keep-alive` | `Cache-Control: no-cache` |
| `Keep-Alive: timeout=5` | `Date`, `Connection`, `Keep-Alive` |
| `Content-Length` | |

- No `charset` in any `Content-Type`. `.ts`, `.tsx`, `.jsx`, `.mjs` as static files are `text/javascript`.
- Pre-bundled files, and any module with `?v=`, are `max-age=31536000,immutable`.
- 304 has `Vary` and nothing else of these, not even the etag. 404, 500 and 504 have no `Content-Type`.
- `Range` works for static files (206, 416 with `Content-Range: bytes */9522`), and is ignored for modules. Nothing is compressed.
- `HEAD` of a module has the headers without `Content-Length`; of a file with it.

## 5. What a module looks like

Specifiers become paths from the root of the server: `./App.tsx` → `/src/App.tsx`, `./dir` → `/src/feat/dir/index.ts`, outside the project `/@fs/...`, a virtual module `/@id/__x00__vite/dynamic-import-helper.js`. After `base`, if there is one.

| Import | Becomes |
|---|---|
| neither JS nor CSS | `?import`: `/src/assets/hero.png?import`, `/src/feat/data.json?import`; with a query in front of it: `small.svg?import&raw` |
| changed since the start | `?t=<timestamp>`: `/src/App.tsx?t=1`, `/src/data.json?import&t=1`, `small.svg?import&t=1&raw` |
| a pre-bundled dependency | `/node_modules/.vite/deps/react.js?v=<8 characters>` |
| `/@vite/client` | stays |

The module graph knows a module without `?t=` and `?import`. `?v=` belongs to it.

What is put in front of the first line, on that same line so that the lines of the source map stay right:

```js
import.meta.env = {"BASE_URL": "/", "DEV": true, "MODE": "development", "PROD": false, "SSR": false, "VITE_TITLE": "Features"};
import { createHotContext as __vite__createHotContext } from "/@vite/client";import.meta.hot = __vite__createHotContext("/src/App.tsx");
```

The first only when the code has `import.meta.env`, with the keys in order of the alphabet, the second only for `import.meta.hot`. `%VITE_TITLE%` in the page is replaced when there is such a variable and left when not.

**CSS** for JavaScript, without a source map:

```js
import { createHotContext as __vite__createHotContext } from "/@vite/client";import.meta.hot = __vite__createHotContext("/src/index.css");import { updateStyle as __vite__updateStyle, removeStyle as __vite__removeStyle } from "/@vite/client"
const __vite__id = "<path on disk>"
const __vite__css = "..."
__vite__updateStyle(__vite__id, __vite__css)
import.meta.hot.accept()
import.meta.hot.prune(() => __vite__removeStyle(__vite__id))
```

A CSS module has its exports in the place of `accept()`: `export const title = "_title_1dhl6_1 _base_t5ny5_1";` and a default object. The names are PostCSS's `_<name>_<hash>_<line>`, and the hash depends on the path and the text, so another CSS-modules library gives other names. `url(./small.svg)` becomes a `data:` URL or a path from the root, `@import` is put in its place.

| Module | Code |
|---|---|
| `hero.png?import`, `?url` | `export default "/src/assets/hero.png"` |
| `?raw` | `export default "<text>"` |
| `?inline` of CSS | `export default "<CSS>"` |
| `?url` of CSS | `export default "/src/feat/linked.css"` |
| JSON | `export const name = "data";` for every key that can be a name, and a default object |
| `./worker?worker` | a function that returns `new Worker("/src/feat/worker.ts?worker_file&type=module", ...)` |
| `new Worker(new URL("./worker.ts", import.meta.url))` | `new URL(/* @vite-ignore */ "/src/feat/worker.ts?worker_file&type=module", '' + import.meta.url)` |
| the worker itself | gets `import "<client>/env.mjs"` in front |
| `import.meta.glob` | an object of `() => import("/src/feat/pages/one.ts")`; eager ones become imports `__vite_glob_1_0`. The lines it had are kept |
| `` import(`./pages/${x}.ts`) `` | `__variableDynamicImportRuntimeHelper(<glob object>, ..., 4)` |

**The page.** The client is the first thing in `<head>`, plugins' tags before it. Inline module scripts become `<script type="module" src="/index.html?html-proxy&amp;index=1.js">`; the number also counts `style=""` attributes. Inline `<style>` and `style=""` go through CSS. After a change the entry gets `?t=`. Relative URLs stay relative, unless the page is served for another route.

**The client** is Vite's own `dist/client/client.mjs` with 14 values filled in: mode, base, host, protocol, port, overlay, token and so on (`createClientConfigValueReplacer`). Its first line imports `env.mjs` from where Vite is installed: `/node_modules/vite/dist/client/env.mjs` or `/@fs/...`. `/@vite/env` is the same module.

**Source maps** are inline, `//# sourceMappingURL=data:application/json;base64,`. `sources` has the file name alone (`App.tsx`), `sourcesContent` the whole file. There are three kinds:

| Module | Map |
|---|---|
| transformed | the real one, all steps joined |
| nothing changed it, or no step made a map (assets, `env.mjs`, the client) | made from the code itself, one mapping per word |
| CSS, JSON, `?raw`, `?worker` | none |

Files of `node_modules` are listed in both `ignoreList` and `x_google_ignoreList`.

## 6. Pre-bundled dependencies

`node_modules/.vite/deps/`: a file per dependency (`react-dom/client` → `react-dom_client.js`), shared chunks with a hash in the name (`react-DgVJeC5g.js`), maps, `package.json` and `_metadata.json`. The first page waits for them; no reload follows. React's plugin adds `react`, `react-dom`, `react/jsx-dev-runtime` and `react/jsx-runtime` to what the scan finds.

- CommonJS is imported as a default export and taken apart: `import __vite__cjsImport0_react from "..."` stays in its line, and `const useState = __vite__cjsImport0_react["useState"];` goes in front of everything. Between imports the order of these is a race in Vite (`Promise.all` in `importAnalysis.ts`); it was seen once here, with the fork. The replay sorts them by the number of the import, so any order is equal.
- `?v=` is not one value. In a first start every dependency found by the scan has its own, made of what was known at that moment and the time of the start. After a second start all have the `browserHash` of the metadata. What counts: one file, one version, and a new one when the file changed.
- An old version, or a file that is not there, is `504 Outdated Optimize Dep`. Without any `?v=` it is served.
- A `.map` that is not there is an empty map with status 200.
- **A dependency found later**: the module that imports it is answered at once, the request for the dependency waits until it is bundled. When shared chunks changed, a `full-reload` with `path: "*"` follows, and the terminal says `dependency optimized: scheduler` and `optimized dependencies changed. reloading`.

## 7. React

`transformIndexHtml` puts this before the client:

```html
<script type="module">import { injectIntoGlobalHook } from "/@react-refresh";
injectIntoGlobalHook(window);
window.$RefreshReg$ = () => {};
window.$RefreshSig$ = () => (type) => type;</script>
```

`/@react-refresh` is `dist/refresh-runtime.js` of the plugin, which goes through the import analysis like any module (it gets `__vite__injectQuery` in front). JSX is compiled by oxc with the development runtime and refresh on: `_jsxDEV(..., {fileName, lineNumber, columnNumber}, this)`, `var _jsxFileName = "<path on disk>"`, `var _s = $RefreshSig$()`, `$RefreshReg$(_c, "App")`.

The end of a component file, 22 lines from `import * as RefreshRuntime from "/@react-refresh";` on, is in `recordings/react-ts-load.json`. The plugin does not write it itself: it asks rolldown's `reactRefreshWrapperPlugin`, which is Rust. The file imports itself, `import * as __vite_react_currentExports from "/src/App.tsx"`, and accepts itself. A file without components, like `main.tsx`, has no such end and does not accept.

When a component file also exports something else, the update is sent as always, and the *page* finds out and answers `vite:invalidate`, see section 9.

## 8. WebSocket

`ws://<host>/<base>?token=<token>`, protocol `vite-hmr`. The token is in the client, 12 characters, new with every start and restart.

| Handshake | Answer |
|---|---|
| as the client does it | 101, then `{"type":"connected"}` |
| no token, no `Origin` (no browser) | the same |
| right token from another `Origin` | the same |
| no token or a wrong one, with an `Origin` | 400 |
| a `Host` that is not allowed, `Sec-WebSocket-Version: 7` | 400 |
| another path, no protocol, another one, or two | nothing, the socket stays open |
| protocol `vite-ping`, from anywhere | 101, closed with 1000 |

The server answers nothing to text that is no JSON, unknown types or events, and `{"type":"ping"}`, which the client sends every 30 seconds. 60 KB messages are fine. All pages get every message.

## 9. What a change sends

`U(path)` is `{"type":"update","updates":[{"type":"js-update","timestamp":...,"path":path,"acceptedPath":path,"explicitImportRequired":false,"isWithinCircularImport":false}]}`. `R(file)` is `{"type":"full-reload","triggeredBy":"<path on disk>","path":"*"}`. The terminal says `[vite] (client) hmr update /src/App.tsx` or `[vite] (client) page reload src/main.ts`.

| Change | vanilla-ts | react-ts |
|---|---|---|
| the entry | `R` | `R` |
| a module it imports, a component | `R` | `U(/src/App.tsx)` |
| CSS imported by JavaScript | `U(/src/style.css)` | `U(/src/App.css)` |
| CSS module, JSON, an image, a module behind `import()` | `R` | the component that imports it: `U` |
| CSS that only a `<link>` uses | `css-update`, `path` and `acceptedPath` are `/src/x.css?direct` | |
| CSS brought in by `@import`, or composed from | like the file that has it | |
| `index.html` | `{"type":"full-reload","path":"/index.html"}`, no `triggeredBy` | the same |
| another `.html`, open or not | the same with its path; the client decides | |
| a file nothing imports, or not loaded yet | nothing | nothing |
| a new file a loaded `import.meta.glob` matches, or one deleted | `R(new file)` | |
| an imported file deleted | `R` | `U` of the file itself |
| a file made that an import was missing | `R(new file)` | `R(new file)` |
| a file saved by writing another and renaming it | like an edit | |
| an import of CSS removed | `R`; then, when the entry is asked for, `{"type":"prune","paths":["/src/style.css"]}` | |
| `public/` | nothing | nothing |

The timestamp of the message is the `?t=` in all that is served from then on: in the importers, in the page, and it goes up at every change. Importers up to the one that accepts are changed too, so `main.tsx` then imports `/src/App.tsx?t=<t1>`.

`{"type":"custom","event":"vite:invalidate","data":{"path","message","firstInvalidatedBy"}}` from the page: the terminal says `hmr invalidate /src/Card.tsx Could not Fast Refresh (export "size" added)`, and the importers are updated with the *same* timestamp and `firstInvalidatedBy` in the update.

In the browser, a component edit is one request, and the counter keeps its value. An edit of the entry asks for everything: 200 for the page and the entry, 304 for the rest, nothing for pre-bundled files.

## 10. Errors

An edit with an error first sends the normal update. The error comes when the page asks for the module: 500, and the same as a message:

```json
{"type":"error","err":{"message":"...","stack":"...","id":"<path on disk>","frame":"","plugin":"vite:oxc","pluginCode":"<the source>"}}
```

| | syntax | import not found | CSS |
|---|---|---|---|
| `plugin` | `vite:oxc` | `vite:import-analysis` | `vite:css` |
| `message` | `Transform failed with 1 error:` and oxc's own drawing with `src/App.tsx:4:17`, relative to the root | `Failed to resolve import "./Card" from "src/App.tsx". Does the file exist?` | `[postcss] <path>:4:1: Unclosed block` |
| `frame` | empty | three lines, of the *compiled* code | of the source |
| `pluginCode` | the source | the compiled code | the source |
| `loc` | no | no | `file`, `line`, `column` |

The body is a page that shows the overlay by itself, with `<` as `\u003c`. The page itself stays 200. The error is sent again at every request. The next good update closes the overlay, state kept. When nobody is connected, the last error or reload is kept for the first who is.

The harness records whether there is a `stack`, not what is in it.

## 11. Restart

Making, changing or deleting `.env`, `.env.local`, `.env.development` or `.env.development.local`, `vite.config.ts` or a file it imports *(source)*: the terminal says `.env changed, restarting server...` and `server restarted.`, with the URLs again when `base` changed them. Nothing is sent. The sockets are closed without a close frame, the client asks with `vite-ping` until it gets an answer and reloads the page. Port the same, token new. `.env.production` does nothing.

A config that cannot be read: `failed to load config from ...`, the error, `server restart failed`. The old server goes on, with its token and sockets.

## 12. What this says about falling back

- The decision belongs before the first answer, because a page keeps modules of both. The config, `package.json` (PostCSS, Tailwind, `browserslist`), and `.postcssrc`, `postcss.config.*` in the project or above it can all be looked at first.
- What only shows later (`.scss`, `.vue`, an import that a plugin should have answered) can still be handled: **stop answering, start the Node engine on the same port, and close the sockets.** To the page that is a restart, and section 11 is what Vite's client does then. It must happen instead of the answer, not after it.
- `define`, `resolve.alias` and all other options that are plain values are known at the start. An option that is not known has to be a reason to fall back, not something to ignore.
- The reason goes to the terminal in a line that starts with `[blood-vite]`. The replay skips those lines.

## 13. Playgrounds without JavaScript

`node native/fixtures/playgrounds.mjs` ran all of Vite's playgrounds with real Vite, but took plugins and functions out of every config first. What still passes needs none of them. `playgrounds.json` has every spec with its plugins, functions, tools and failing tests, and in `engine` what has to serve it: `native` or `fallback`, with the reason in `why`.

| | specs | counted tests | pass without the JavaScript |
|---|---:|---:|---:|
| **need no plugin, function, tool or Node program** | **29** | **122** | 122 |
| have plugins or functions in the config | 46 | 869 | 480 |
| need Sass, Less, Stylus, PostCSS, Vue or Svelte | 9 | 196 | 63 |
| run in a Node program, or run modules in Node (SSR) | 12 | 94 | 32 |

**So at most 122 of 1281 tests can count for a native server.** The suite tests plugins and config far more than serving. A native engine that is complete will show about a tenth here, and the rest is served by the fallback. That number must not be read as how finished it is; the contract, `test/transform` and the reduced run in section 14 tell that.

How hard the 122 are to get, by what is in the config:

| Config | Specs (tests) | Together |
|---|---|---:|
| none, or literals only | wasm (15), json (11), chunk-importmap (10), forward-console (5), assets-sanitize (2), build-old (3), cli (3), client-reload (3), env-nested (3), tsconfig-json-load-error (3), css-dynamic-import (2), extensions (2), import-attribute (2), preload (2 specs, 2), preserve-symlinks (2), css-lightningcss-root (1), proxy-hmr (1), tsconfig-json (1) | 71 |
| `path.resolve(import.meta.dirname, ...)` or `join`, a constant, a function of `command`, a spread or import of another config | base (4), css-codesplit (4), chunk-importmap partial (3), css-no-codesplit (1), hmr-root (1), nested-deps (1) | 14 |
| `process.env.X = "..."` before the config; env has `JSON.stringify` of literals too | env (17), optimize-deps-no-discovery (3) | 20 |
| real code: `globalThis.x = URL`, a function that makes a plugin for the build | css-lightningcss (9), cli-module (8) | 17 |

The last row has to fall back, although it would pass. **105 tests in 27 specs is the honest goal**, and the other 69 specs fall back. "Literals" are also regular expressions (chunk-importmap) and comments.

Some of these need more than the config: forward-console maps stack traces from the browser, proxy-hmr needs `server.proxy` with WebSockets, client-reload a second port for the WebSocket, wasm and nested-deps their own features, tsconfig-json-load-error the messages for a broken `tsconfig.json`.

Passing without its plugins is no reason to serve natively: 10 specs with plugins or functions pass (dynamic-import with 35 tests, hmr-full-bundle-mode, fs-serve/deny, external, legacy, lib, ...), and the server cannot know that.

## 14. Running the playgrounds against a native program

Specs call `createServer(config)` from `vite`. `hooks.mjs` already gives them a shim for `vite`, and `runPlaygrounds()` takes a module with another `createServer` (`target.server`, as the null server does). The native one goes there, `test/conformance/native-server.mjs`:

1. **It starts the program users start**, in the folder of the config, with `--config <file>`. Not a special entry: how the config is read is what has to be tested. What the suite adds itself (root, `fs.strict: "extended"`, polling, port) goes in a file named by an environment variable that only test builds read.
2. **It checks the config.** The program prints the config it read (`--print-config`), and the shim compares it with what `loadConfigFromFile` gave the spec. A difference is a failure of its own, even when all tests pass: that is the silent wrong result.
3. **It returns a server object that can do what a program can do**: `listen close restart resolvedUrls`, `config.base`, `config.server.port`, and `config.webSocketToken` read from the client. Anything else (`moduleGraph`, `middlewares`, `ssrLoadModule`, `environments`) throws, and the message names it. Of the 122 tests none needs more; that was recorded too.
4. It gives the program's output to `customLogger`, because specs read `serverLogs`. The program writes it as JSON lines when asked, with the level.

The suite's own plugin (`vite-plugin-throw-html-parse-error`) makes an HTML warning an error; the shim does that from the output.

**Who served it.** Three answers that have to agree, for every server that a spec starts:

| From | What |
|---|---|
| the program | a line in the file `BLOOD_VITE_ENGINE_LOG`: `{"event":"listen","engine":"native","pid":1,"port":5173}`, `{"event":"fallback","reason":"plugin \"foo\" in vite.config.ts:4","pid":1}` |
| the system | the process that has the port (`lsof`), and whether a `node` is among its children (`ps`) |
| the run | a second mode, `BLOOD_VITE_ENGINE=native`, in which the program stops with the reason in the place of falling back |

`contract.mjs --engine native|fallback` does the first two already. On real Vite it says `Node was running (pid 45680); the server did not report that the native engine listens`.

A spec is **native** when every server it started was native until it was closed, **fallback** when every one fell back with a reason. A restart can go from one to the other (a spec that edits the config): that is **mixed** and counts as fallback. Anything else stops the run with exit 2, as `run.mjs` does now for a second copy of Vite.

```
1281 of 1281 counted tests pass.
  native     105 of  105   27 specs, must be exactly the ones in native.json
  fallback  1176 of 1176   69 specs, with these reasons: ...
```

- `test/conformance/native.json` lists the engine and the reason for every spec, and is only written by `--update`. `engine` in `native/fixtures/playgrounds.json` is what to start it from. A spec that goes from native to fallback fails the run although all its tests pass, and so does the other way round until somebody has looked at it.
- **A test that fails natively and passes with the fallback** is listed on its own and is the worst kind: the server took a project it could not serve.
- A spec with `createServer` in middleware mode runs the Node engine in the spec's process, as it would for a user. It is neither: it counts as "Node program".

**The reduced run** is a third number, never added to the two: the suite with the configs from which JavaScript was taken, as in `json-config-server.mjs`, on real Vite and on the native program. Real Vite passes 602 counted tests that way, leaving out specs that need other tools, a Node program or the server object. A native engine should pass the same 602. That says how complete it is; the native line says what users get.

## 15. The old server, `73479f1~1`

`git show 73479f1~1:<file>`. It spoke a protocol of its own in many places, so the contract decides, not the code. Nothing was run again; this is from reading.

| File | Verdict |
|---|---|
| `server/src/main.blood`: `bind_with_fallback`, the poll loop, accept, close, register | **Keep**, with changes: it listens on `127.0.0.1` only and polls files every 150 ms |
| `server/src/http_server.blood`: `parse_req_line`, `parse_headers`, `is_valid_http_header_name`, `find_header_end`, partial and pipelined requests, idle limit | **Keep.** It refuses two `Host` or `Content-Length`, and `Transfer-Encoding` with a length. Missing: reading a body (it answers 405, Vite reads on), more headers (`If-None-Match`, `Range`, `Sec-Fetch-Dest`, `Accept` as text) |
| the same file: `send_all` | **Rewrite.** Nothing waits for a slow reader; `react-dom_client.js` is over 2 MB with its map |
| the same file: `query_has_token`, `handle_ws_readable` | **Rewrite.** The token is not compared in constant time, incoming frames are not unmasked or read, so `vite:invalidate` cannot work |
| the same file: `resolve_or_build_wire`, `resolve_specifier_fast`, `poll_hmr_changes`, `build_*`, the cache | **Drop.** Other order, other headers, no 304, guesses extensions instead of resolving |
| `server/src/http_verify_tests.blood` | **Keep**, with the parser |
| `core/src/ws.blood`: SHA-1, base64, accept key, frame out | **Keep.** SHA-1 and base64 are what etags need too. Add frames in, ping, pong, close |
| `core/src/resolve.blood`: `is_allowed_origin`, `is_allowed_host`, `is_path_within`, `is_path_denied`, `is_safe_pkg_relpath` | **Keep**, and compare with sections 4 and 8. `is_path_denied` has the default list built in; `server.fs.deny` needs globs |
| `core/src/resolve.blood`: `validate_request_target` | **Do not use as it is.** It refuses `%2e`, `%2f`, `%5c` and `\` with 400, where Vite goes on. Only `#` is a 400 |
| `core/src/resolve.blood`: `resolve_pkg_entry`, `candidate_urls`, `resolve_relative_url` | **Drop.** Not Node's rules for `exports`, conditions and `browser` |
| `core/src/env.blood`: `parse_dotenv_into`, `build_import_meta_env_json`, `replace_html_env_into` | **Rewrite**, the tests are a start. Vite uses Node's `parseEnv` and `dotenv-expand` (`${VITE_TITLE}!`), and another key order |
| `core/src/env.blood`: `apply_defines_into` | **Drop**, it is a scanner. oxc does `define` |
| `core/src/fast_js.blood`: `escape_js_bytes_into`, `rewrite_byte_spans_into`, `is_valid_json_bytes` | **Keep** these three |
| the rest of `core/src/fast_js.blood`, `ts_strip.blood`, `jsx.blood`, `import_rewrite.blood` | **Drop.** The scanners that must not come back |
| `core/src/css_modules.blood`, `css.blood`, `html.blood` | **Drop.** Names that are not Vite's, text search in place of a parser |
| `core/src/client.blood` | **Drop.** A client of its own; Vite's is served now |
| `core/src/graph.blood` | **Drop.** It has no importers. `engine/blood/src/hmr.blood` in this tree is Vite's `propagateUpdate` in Blood, compared with the original on generated graphs: **use that** |
| `core/src/mime.blood` | **Rewrite.** Few types, and `; charset=utf-8` that Vite does not send |
| `core/src/verify_tests.blood` | **Keep** the properties for paths, origins, hosts, WebSocket frames, JSON and escaping; drop those of the scanners |
| `packages/blood-vite/bin/blood-vite.mjs`, `scripts/build-npm.mjs`, `packages/darwin-arm64/package.json` | **Look at**, for how a binary per system is packed and started |

Also here and useful: `engine/blood/src/imports.blood` (which parts of `import.meta.hot.accept(...)` name modules, comparing offsets in UTF-16 and UTF-8) and `edits.blood` (many replacements in one text). Both were written for text that JavaScript holds.

## 16. Not covered

- HTTPS and HTTP/2, `server.proxy`, `--open`, the keyboard shortcuts, `server.warmup`, middleware mode, `experimental.bundledDev`.
- Linux and Windows. The order of answers and the payloads do not depend on the system, but watching files, `localhost` and the lock's start time do.
- pnpm, Yarn and Bun projects: which file the hash of the dependencies is made from, and what `server.fs.allow` gets.
- `server.fs.strict: "extended"`, which all playgrounds use. The recordings are with the default.
- The text of a `stack`, `Pre-transform error` lines in the terminal (whether they come is a race) and colours.
- Whether the content of pre-bundled files has to be equal byte for byte. The recordings hold their hash: with the same rolldown it should be, but nobody has tried.
- Safari and Firefox. The browser recordings are Chromium's.
