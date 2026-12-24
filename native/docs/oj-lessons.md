# What OJ teaches us

Read from OJ's source at `08cfbe9` (0.5.20, 21 Dec 2026), MIT, copyright 2026 Raphael Amorim and Lovable Labs Incorporated. Code copied or closely translated from it must carry that notice.

`S/` is `crates/oj_server/src/`, `C:n` is line n of `CHANGELOG.md`. "Run" means I saw it on this machine with the 0.5.20 binary, once each, on a 5-module React app. Everything else is read from the source, not tried.

## The five things to know first

1. **OJ is not engineless on our fixtures.** Its static reader accepts only Vite 8.3.5 and 8.3.8 (`S/plugins/static_config.rs:56`). With Vite 8.4.5 it prints `static declined: vite 8.4.5 installed` and evaluates the config in V8 (run).
2. **OJ has no Tailwind compiler.** Both v3 and v4 run the app's own JS. "Without an engine" means a compiled sheet is reused from disk.
3. **A React app does start without JS**, because React Refresh, the dep scan, the dep bundle and React's export names are all done in Rust.
4. **It does not cache compiled modules on disk.** It tried, got two copies of a module in one page, and removed the feature (C:712, C:690).
5. **Its biggest cost is mixing.** Native code and hosted plugins run in one pipeline: 238 of the 697 "Fixed" entries mention plugins. We have the real Vite as fallback, so we can choose one or the other for the whole server.

| Run, 5 modules | Config read | RSS after boot |
|---|---:|---:|
| Vite 8.3.8, read in Rust | 9 ms | 56 MB |
| Vite 8.4.5, first boot, engine | 709 ms | 141 MB |
| Vite 8.4.5, another `--port`, engine again | 173 and 273 ms | 111 MB |
| Vite 8.4.5, same `--port`, cached values | 2 ms | 30 MB |

**For our benchmark:**
- Measure from process start to the first 200. OJ's `ready in` starts after the config was read (`S/lib.rs:2692`): it said 4.9 ms on the boot that took 709 ms.
- Use the same port for warm runs. The command line's port is part of the config cache key (`S/plugins/extract.rs:726`), so a random port makes every "warm" run cold.
- Report OJ twice: with 8.4.5, and with 8.3.8 where its fast path works.

## 1. The static config reader

`S/plugins/static_config.rs`. It parses with oxc and walks the AST. One unknown thing anywhere means: decline the whole file.

**Accepted**
- Only `import` declarations and one `export default`. No other statement (`:459`).
- Imports with exactly one specifier, from this list (`:495`): `defineConfig` from `vite`; default of `@vitejs/plugin-react`, `@stylexjs/unplugin`, `@tailwindcss/vite`, `vite-tsconfig-paths`, `path`/`node:path` (also `* as`); `tanstackStart`; `componentTagger` from `lovable-tagger`. Type-only imports are skipped.
- The value: an object, `defineConfig(object)`, or an arrow function with no parameter or `({ mode, command })`, whose body is the object or one `return` of it (`:567`, `:589`).
- `plugins`: an array of direct calls, optionally `.filter(Boolean)`; an entry may be `mode === "x" && call()` (`:657`, `:805`). `react()` must be there and take no options.
- `server`: `port` (integer literal), `host` (non-empty string), `hmr: { overlay: bool }`.
- `resolve`: `alias` as an object of strings or `path.resolve(__dirname | import.meta.dirname, "...")`; `dedupe` as an array of strings.
- `logLevel`, `clearScreen`.

**Declined, though common**: `host: true`, `server.proxy`, `server.open`, `base`, `define`, `build`, `css`, `envPrefix`, `optimizeDeps`, `react({ ... })`, `fileURLToPath(new URL("./src", import.meta.url))`, `satisfies UserConfig`, any `const`, any `process.env`. And **`tailwindcss()` in a plain React app** (`:255`; run: declined, then 2.4 s for config evaluation on the first boot).

**How it protects itself**
- Duplicate keys, `__proto__`, spreads, computed keys, getters, shorthand and array holes decline (`:689`).
- A name bound twice, or anything named `Boolean`, declines, so a shadowed name is not misread (`:442`).
- Only `serve` in `development`, with no other `NODE_ENV` and no `__VITE_ADDITIONAL_SERVER_ALLOWED_HOSTS` (`:213-231`).
- Yarn PnP and **every pnpm install** decline, because they change `server.fs.allow` (`:1100`). We should compute that list instead; many projects use pnpm.
- It declines when Vite itself would fail to load the file because of a broken `package.json` (`:153`, C:602).
- The output is a JSON template recorded from the real extractor (`assets/vite8-react-serve.json`), with a few fields filled in. A test holds it equal to the engine's output, field by field (`crates/oj/tests/static_config_parity.rs`). That test exists because the two did drift (C:190, C:262).
- The declined shapes are a long table in a unit test (`:1432`). Copy the idea.

**Holes**
- It trusts the *version string* only. I changed `dist/index.js` of plugin-react without changing its version, as `patch-package` does: Vite ran the changed plugin, OJ ignored it and said nothing (run).
- Versions are looked up from the app root (`:1087`), but Vite resolves the imports from the config file. With `--config ../other/vite.config.ts` they can differ (read, not tried).
- The reason for a decline is only shown with `DEBUG=oj:boot`.
- With no config file at all, OJ still adds Fast Refresh (run). Vite does not.

**What we should do**
- We ship our own Vite 8.4.5, so the template is ours and needs no Vite version list.
- Hash the plugin's files (entry plus the ones it loads), not its version, and resolve them from the config file's real path.
- Read more keys natively: `host: true`, `base`, `define` with literals, plain `proxy`, `open`, `tailwindcss()`, the `fileURLToPath` alias, `satisfies`.
- Always print one line with the reason: `config needs Node: "define" uses process.env (vite.config.ts:12)`.
- Parity test: every accepted shape is also run through `resolveConfig` of the fork, and every resolved field is compared. Add a fuzzer that mutates accepted configs; each result must be equal or declined.

## 2. When OJ starts its JS engine

| Engine | Starts when | Where |
|---|---|---|
| Config evaluation | the reader declines and no cached values are fresh | `S/plugins/extract.rs:818` |
| Plugin host | a plugin is left after removing the native ones, or `proxy` / `assetsInlineLimit` hold functions | `S/lib.rs:2297-2356` |
| CSS | a Tailwind sheet is not in the disk cache, or **any** PostCSS config exists | `S/css_serve.rs:564`, `S/module_pipeline.rs:1111` |
| Less, Stylus, SugarSS, Svelte | first such file | `S/css_serve.rs:800` |
| Export names of a CJS dep | the static reading fails, or the dep is in `resolve.dedupe` | `S/prebundle/bundle.rs:589` |

Sass uses `grass`, native. "Native" plugins are recognised **by name** (`S/assets/native-plugins.mjs:12`), after the config was evaluated.

The config cache is keyed on the config's files, `.env` files, and every env variable the evaluation read, listed or probed (`crates/oj_cache/src/config_extract.rs:29`). Getting that right took many releases: C:806, 184, 185, 186, 58, 1604.

**For us:** do not cache evaluated configs. If the config needs JS, start the Node engine and let it own the server. That removes this whole class of bugs.

## 3. React without an engine

- **Refresh transform**: oxc's own `ReactRefreshOptions`. It applies when the path ends in `x`, or the text contains `react/jsx-runtime` or `react/jsx-dev-runtime` (`crates/oj_compiler/src/compile.rs:704`). A module is a boundary if the output calls `$RefreshReg$` (`:22`).
- **Glue** after the code: `S/hmr.rs:590`. It registers exports synchronously; the real plugin-react 6.1.2 does it in `queueMicrotask`. The real one also uses the absolute file path as id, OJ the URL (run, compared side by side). We should print the real text.
- **Preamble** and runtime are static assets. OJ's preamble also adds `window.process`, `global` and `setImmediate` (`S/assets/refresh-preamble.js`). Vite does not: do not copy, it hides errors that production will show.
- **JSX**: dev automatic runtime with file name and line.

### Dep pre-bundling

`S/optimize.rs`, `S/prebundle/`. A port of Vite 8's optimizer on the rolldown crate.

1. Scan from the HTML entries, collect bare imports that land in `node_modules`.
2. Publish a **plan** at once: file names are predictable, CJS or not is read from the source (`S/prebundle/mod.rs:343`). App modules compile against the plan while the bundle is still running. Requests for deps wait.
3. Bundle, one ESM entry per dep plus shared chunks.
4. Hold the commit until the crawl ends, and bundle again if the crawl found missed deps (`S/optimize.rs:950`).
5. If the result differs from the plan, move every URL to a new version and reload (`:886`).
6. A dep found later is rewritten to its future URL, debounced 100 ms, and bundled. Reload only if the entry's chunk *imports* changed (`:1007`).

Cache key: lockfiles in the nearest parent that has one, patch folder mtimes, `package.json`, mode, `NODE_ENV`, all optimizer and resolve settings, plugin names, and a format number (`:1274-1400`).

### CommonJS

- The rewrite follows Vite's `transformCjsImport` (`crates/oj_compiler/src/interop.rs`): named imports are read from the default export; `import * as ns` is `{ ...module.exports, default: module.exports }`; `isNodeMode` depends on the importer's extension and package type.
- A cheap text scan for specifiers decides if a parse is needed at all (`:22`).
- React's packages get a second file that re-exports the names (`__oj_named.mjs`, `S/prebundle/mod.rs:102`). The names come from static analysis of `module.exports = require(...)` with `NODE_ENV` branches folded (`crates/oj_compiler/src/cjs.rs:452`).
- **Do not copy that second file.** Vite has no such thing, and it caused two React copies (C:847). It exists so that modules importing React skip the CJS rewrite. Vite's rewrite needs no export names; do it on the AST we already have.

## 4. Tailwind and CSS

- **v4** without a PostCSS config: OJ loads the app's `@tailwindcss/node` and `@tailwindcss/oxide` and does what `@tailwindcss/postcss` does. The compiler and scanner stay alive between compiles (`S/assets/css-tailwind.mjs:230`).
- **v3**, and v4 with a config: runs the PostCSS config on Vite's `postcss` (`:161`).
- **Detection** is by text: `@import "tailwindcss"` or a Tailwind directive (`S/sidecar.rs:55`). Under Vite, the plugins decide.
- **Disk cache** (`crates/oj_cache/src/css_sheet.rs`), worth copying. An entry holds the CSS, a stamp of each file read, and the file list of each glob:
  - stamps are size and mtime first, then content if those moved;
  - inputs nobody declares are stamped too: lockfiles, `package.json` of each toolchain package, all possible Tailwind config names, browserslist files, `.gitignore` (`S/css_serve.rs:422`);
  - missing files are recorded as missing, so creating one is a change;
  - an entry is not written if any input was modified at or after the compile started, using the *file system's* clock, not the system's (`:159`, `:199`).
- **In memory**: one generation number for all Tailwind sheets. Any watched change makes them stale (`S/css_serve.rs:331`).
- Plain sheets with a PostCSS config are not in the disk cache, so they start the engine at every boot.
- **Bug, do not copy**: if PostCSS throws, OJ logs it and serves the *untransformed* CSS with 200 (`S/module_pipeline.rs:1127`). Run: Vite answers with the error page and overlay, OJ served `color: red`.
- OJ prints every sheet through lightningcss: `h1{color:red}` came back reformatted, `blue` as `#00f` (run). Vite sends the text as it is. Only parse when there is something to change.

**For us:** Tailwind needs JS. Run it in Node as a *CSS worker* behind this cache, so a warm boot stays at zero Node processes, and say when it starts. Match on the plugin in the config, not on the text of the sheet.

## 5. Module graph and HMR

`crates/oj_graph`: about 690 lines without tests, no I/O, tested against a simple reference model with random operations. Good shape for Blood.

- `climb` is Vite's `propagateUpdate`, with an explicit stack instead of recursion (`src/propagate.rs:193`).
- Two different walks, do not merge them:
  - `invalidate_on_change` (`src/lib.rs:325`): what to compile again. JS importers are soft, stylesheets are hard.
  - `dirty_closure` (`src/propagate.rs:109`): who gets a new `?t=`. It must continue **above** a self-accepting module (C:700).
- `hmr_now` always grows, even within one millisecond (`S/hmr.rs:525`).
- The watcher waits for 10 ms of silence (`S/watch.rs:1655`), FSEvents latency is 0. A snapshot of all files tells "new" from "changed", and is compared again when the OS reports lost events (`:1326`).
- One batch: restart files, tsconfig, clear resolver misses, `watchChange`, invalidate, then HMR (`:1490`).
- A restart checks the new config first and keeps the old server if it fails, then replaces the process with `exec` (`:614`, `:662`). Simple, and nothing leaks into the new server.

**Do not copy**
- The graph key is a path, with special cases for queries (`?inline`, `?raw`, `/@oj-watch`). It broke preloads and `?inline` (C:594, C:1036). Use Vite's shape: a module per URL, plus an index from file to modules.
- HMR frames go through a queue of 64. A slow page that falls behind loses frames and only the editor's progress state is sent again (`S/lib.rs:2693`, `S/hmr.rs:265`; read, not tried). We must send a full reload instead.
- Only one frame is kept for a page that is not connected yet (`S/hmr.rs:646`), so an error can be overwritten.

## 6. Caches and keys

| Cache | Key | Lives |
|---|---|---|
| Compiled module | BLAKE3 of: source hash, URL with query, mode, newest `?t=` among its imports, invalidation number, tsconfig flags, importer's package type, dep version, plugin settings (`S/module_pipeline.rs:771`) | memory, LRU, 128 MB or 1/8 of the container's limit (`S/memory_cache.rs:210`) |
| Warm shortcut | URL to (mtime, size, key) (`S/module_pipeline.rs:584`) | memory; removed for a module when it is invalidated |
| ETag of the answer | hash of the *whole body served* (`S/serve.rs:761-830`) | beside the module |
| Deps, CSS sheets, preload list, config values | see above | disk |

A compile that finishes is stored under the stamps it really used, not the ones at its start (`S/module_pipeline.rs:436`).

Same size and same mtime: only the watcher's event makes the shortcut miss. If the event is late, an old module is served. Vite has the same window, so it is acceptable, but do not trust the stat alone for anything written to disk.

## 7. Why serving is fast

1. The socket is bound before the crawl ends, and nothing needs V8.
2. **Eager crawl** (`S/crawl.rs`): from the HTML entries, compile every static import in parallel. By the time the browser asks, modules are usually in memory. Vite only starts when the first module is requested, and prepares imports from there.
3. **Compile once**: one lock per URL, so the crawl and the browser do not do the same work twice (`S/module_pipeline.rs:164`).
4. Compiles run on a blocking pool, HTTP on async workers, with 16 MB stacks because parsers recurse. rolldown gets **its own** runtime with 4 blocking threads: on the shared one it grew to hundreds of threads (`S/rolldown_runtime.rs`, C:981).
5. **Reload is a stat and a 304**: the ETag is kept per (module, query), so no body is built or hashed (`S/serve.rs:761-830`).
6. Usually one parse per module: transform, defines and import rewriting on the same AST. A second parse happens only when an import needs the CJS rewrite. Source maps are kept as JSON and encoded when sent.
7. `modulepreload` links for the page's static graph, from the last session's list until the crawl ends (`S/html.rs:322`). Large gain with network latency. **It is not what Vite sends**: if we do it, make it an option that is off in conformance runs.
8. Graph updates that change nothing allocate nothing.

OJ's own table shows the limit: cold start is about 2 times faster than Vite, but reload is the same (`README.md`, Benchmarks). There the browser is the bottleneck.

For Blood: a fixed number of compile workers, a priority queue where browser requests pass the crawl, and one owner thread for the graph instead of several global mutexes.

## 8. Traps, with a test for each

**Two copies of a module in one page.** The worst class: "Invalid hook call", "must be used within a provider".

| # | What went wrong in OJ | Test |
|---|---|---|
| 1 | Importers above the boundary kept the old URL without `?t=` (C:700) | Edit a context's dependency, then edit one consumer, reload: count URLs per module, must be 1 |
| 2 | Disk cache returned a module with old stamps (C:712) | Edit, restart, open a lazy route: same count |
| 3 | A dep imports another dep's entry without `?v=` (C:1312) | Fixture with two deps sharing a third; a counter in it must be 1 |
| 4 | New dep moved React to another chunk, no reload (C:847) | Add an import of a dep using React while running; hooks must work |
| 5 | Reload when only dep code changed, not chunk imports (C:849) | Same, with an unrelated dep: state must stay |
| 6 | Alias of a dep to its own folder (C:1124) | `alias: { react: path.resolve("node_modules/react") }` |
| 7 | A dep's URL under two names (C:646) | Import `/node_modules/.vite/deps/react.js` directly: same object |

**Old content served**

| # | What went wrong in OJ | Test |
|---|---|---|
| 8 | ETag from the inputs, 304 for changed output (C:460) | Change `exports` of a workspace package, restart, revalidate: must be 200 |
| 9 | Edit of a plain `.ts` reached the boundary but not the module (C:1780) | Edit a util used by a component |
| 10 | Resolver remembered misses (C:1098) | Import a missing file, create it: must work without another edit. Also delete it |
| 11 | `hmr: false` also stopped invalidation (C:1165) | `hmr: false`, edit an `@import`ed sheet, reload |
| 12 | A save during a build was cached as the new content (C:595) | Slow compile, write in the middle, restart |
| 13 | Save between cache check and start of watching (C:545) | Write a file at random moments of the boot, 200 times |
| 14 | `?inline` sheets stayed old (C:1036) | Edit a sheet imported only with `?inline` |
| 15 | A slow page misses updates (section 5) | Client that does not read its socket, 200 edits, then reads: must be current or reloaded |

**Watcher**

| # | What went wrong in OJ | Test |
|---|---|---|
| 16 | An ignored file written every few ms blocked all updates (C:1126) | Write into an ignored folder in a loop, edit a source |
| 17 | New folders: files inside not reported (C:1078) | `mv` a prepared tree into `src`; a glob must grow |
| 18 | First `touch` was dropped (C:1637) | Touch once, expect one event |
| 19 | Linked packages outside the root not watched (C:1387) | Edit a symlinked workspace package |
| 20 | Atomic save: temp file seen as a change (C:625) | Save as write-temp-then-rename; exactly one update |
| 21 | Lost OS events | Write 50,000 files, then edit one that is shown |

**HMR**

| # | What went wrong in OJ | Test |
|---|---|---|
| 22 | Circular imports forced a reload (C:1769) | Barrel cycle, edit a leaf |
| 23 | `acceptExports` (C:1410) | All exports accepted, namespace importer |
| 24 | Refresh glue in plain `.ts` and in workers (C:1136) | Worker importing a `.ts` with a capitalised function |
| 25 | Fast edits left extra `<link>` tags (C:467) | 20 CSS edits in 100 ms, count links |
| 26 | A file watched by a plugin reloaded the page (C:520) | Tailwind: edit a scanned file, state must stay |
| 27 | Socket dies silently (C:719) | Drop packets, bring them back, page must recover |
| 28 | Lost server: a request per second for ever (0.5.20) | Kill the server, hidden tab: count attempts. We use Vite's client, so compare with it |
| 29 | Only `tsconfig.json` reloads, not `tsconfig.app.json` (C:775) | Edit both |

**Serving**

| # | What went wrong in OJ | Test |
|---|---|---|
| 30 | Asset imported and used in `<img>` under one URL (C:205) | Import gets `?import`; no body may depend on a header alone |
| 31 | JSON import with `with { type: "json" }` (C:818) | Static and dynamic |
| 32 | Import of a public file (C:682) | `import x from "/logo.png"` |
| 33 | Range requests and headers for `public/` (C:726) | `Range`, `If-None-Match`, `.ts` in public |
| 34 | `base` not `/` (C:1018) | Whole suite again with `base: "/app/"` |
| 35 | Dep `browser` field on relative imports (C:1386) | Package that swaps `./node.js` for `./browser.js` |
| 36 | `import * as ns` of a CJS dep (C:570) | lodash, an `__esModule` package, a UMD bundle; compare with Vite value by value |
| 37 | Outdated dep answered 504 while the page waited (C:644) | Install a package while running, import it in a click handler |
| 38 | Preload links under other URLs than the imports (C:594, C:1111) | Every preload must be used by the page |
| 39 | Unresolved import sent to the browser (C:1182, C:802) | 500, overlay, and Vite's text |
| 40 | CSS: `@import` order, duplicates, comments (C:256, C:1372) | Compare rule order with Vite |
| 41 | CSS modules scoped too much (C:1035) | Grid names, `view-transition-name`, container names |

**Config, env, security**

| # | What went wrong in OJ | Test |
|---|---|---|
| 42 | A broken config started with defaults (C:1786) | Must stop with Vite's message |
| 43 | Symlinked path: extractor did nothing and returned success (C:1787) | Run everything from `/var/...` as well as `/private/var/...` |
| 44 | Linked file refused with 403: allow list had one form of the path (C:1341) | Linked package, both path forms |
| 45 | Proxy ran before the host check (C:1547) | Bad `Host` on a proxied path must not reach the target |
| 46 | Raw reads outside the allowed folders (C:940) | `?raw`, `?url`, `?inline` with `..`, encoded and plain |
| 47 | `.env` expansion bomb (C:1294) | `B=$A$A` 40 times |
| 48 | Invalid export names from JSON (C:1295) | Keys `arguments`, `eval`, `default`, `__proto__` |
| 49 | Dep imports used the app's `paths` (C:789) | A `paths` key named `events` |
| 50 | Alias before `paths`, in the user's order (C:803, C:791) | Overlapping aliases in both orders |

**Process**

| # | What went wrong in OJ | Test |
|---|---|---|
| 51 | Children survive a killed server | `kill -9` during boot and while running; no Node process may stay |
| 52 | A crash in one compile | Panic inside the Rust library must be a 500, not the end of the server. Never `panic = "abort"` |
| 53 | Deep nesting overflows the stack; endless Sass mixin recursion kills OJ (`docs/development/testing.md`) | 10,000 nested parentheses; recursive mixin |

## 9. What not to copy

- **Mixing native code and hosted plugins in one server.** It is an emulation of Vite's plugin container, with a copy of each hook rule. We have the real container. Decide once at boot: native, or the Node engine for everything. If a sidecar is ever needed, only for a pure function such as text to CSS.
- **An embedded V8.** 178 MB binary here, crashes of native addons on re-registration, one more Node to be compatible with (`docs/embedded-js-runtime.md`). A Node process on demand is enough.
- **Its own URLs.** `/@oj/client.js`, `/@oj-deps/`, `__oj_named.mjs`. Vite's URLs had to be added later as aliases (C:551, C:646). Use Vite's from the first day.
- **Quiet degradation.** PostCSS errors served as plain CSS; unknown optimizer options "ignored" (`S/prebundle/options.rs:63`); `vite-plugin-checker` skipped (`S/assets/native-plugins.mjs:56`); a failed dep bundle falls back to single files. For us each of these is an overlay, or a start with the Node engine.
- **Recognising plugins by name.** Any plugin may call itself `vite:react-babel`.
- **Framework ports** (TanStack Start, StyleX, editor gates). 283 of the 697 "Fixed" entries name TanStack Start.
- **Default port 5199** without a config, and Fast Refresh without the plugin.
- **A disk cache of compiled modules**, until traps 1 to 15 are green.

## Not checked

- I read the titles of the changelog's "Fixed" entries, up to about 260 characters each, and the full text of about 50. Entries that are only about StyleX, `oj build`, the type checker and Cloudflare were skipped.
- I read the TanStack Start, SSR, StyleX and build code only where the dev server uses it.
- No browser was used. The slow client (trap 15) and the `--config` case are conclusions from the code.
- The timings are single runs while other work used this machine. Use them for direction, not as results.
