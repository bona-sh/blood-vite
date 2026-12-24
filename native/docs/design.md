# How the native server is built

One program, `native/server` (package `blood_vite`), written in Blood. It owns the dev server. The Rust library in [`native/rust`](../rust/README.md) is called for what oxc, rolldown and lightningcss do and decides nothing. What the answers have to be is in [contract.md](contract.md), what goes wrong when one builds this is in [oj-lessons.md](oj-lessons.md).

## Native or Node

Decided **once for the whole server**: either everything is answered here, or the Node engine (`packages/blood-vite`, Vite's own source) has the port. Never both.

1. **At the start** (`conf`). `vite.config.*` is read as a syntax tree, never run. Only what is proven is taken: literals, `defineConfig(...)`, a function of `{ command, mode }` that returns an object, `plugins: [react()]` without options. An option that is not in the list of the ones that are built, a plugin, a spread, a PostCSS or Tailwind configuration: the answer is a reason with the file and the line.
2. **While running.** A module that needs what is not built (`.vue`, `.scss`, `@import` in CSS before that is done, ...) fails with `Unsupported { why }`. The worker answers that request with 503 and tells the I/O loop to stop. What is only built ahead of time (`warm`) stops nothing: the page has to ask for it.

**The handover** (`handover`): wait until a page that was just sent has opened its WebSocket (3 seconds at most), until a page that was just told to load again has asked (half a second at most) and until answers on their way are sent, 6 seconds in all; then remove the lock file, close the listener and the sockets, restore the signals, and `execv` Node with the CLI of the Node engine and the same arguments, plus `--port <the port> --strictPort`. The process id, the terminal and the parent stay. The page has Vite's client, which waits for the server to be back and then reloads: that is the page reload. Without the wait a page could be left without its client, empty and never reloaded. When the page itself is what cannot be built, or is asked for while the server is about to end, the 503 is a small page that asks again until Node answers. `fixtures/handover.mjs` tests this in a browser. The reason is printed as `[blood-vite] ...`.

`BLOOD_VITE_ENGINE=node` goes to Node at once. `BLOOD_VITE_ENGINE=native` stops with the reason where it would go to Node. With `BLOOD_VITE_ENGINE_LOG=<file>` the program writes one line of JSON per decision: `{"event":"listen","engine":"native","pid":1,"port":5173}`, `{"event":"fallback","reason":"...","pid":1}`. The Node engine is `bin/vite.js` of `BLOOD_VITE_PACKAGE`, of the folder above the program, or of `blood-vite` or `vite` in the project.

**The rule for a builder:** when a case is not built, fail with `Unsupported`. A wrong answer is a bug, a refusal is not.

## Threads and memory

```
main thread                        workers (one per core, 2 to 8, 8 MB of stack)
poll loop, non-blocking sockets    take a Job, run the middlewares, give a Done
parses requests, writes answers    call the Rust library
owns every connection              share State
        │  jobs (channel)  ▲ done list + waker
        └──────────────────┴────────
```

- The I/O thread never compiles and reads no file for an answer. A slow reader has its answer in the connection's buffer and costs nothing else.
- One exception: a file over 1 MB is opened by the I/O thread and read 256 KB at a time as the reader takes it, so that a slow reader of a large file does not hold it in memory.
- Everything the workers share is in one service, `State`, whose operations are short critical sections on one mutex. No lock is held during I/O, a compile or a call to Rust, and no operation of `State` calls another service.
- `Config` is made at the start, never changes and is borrowed by every worker. A restart ends the workers and makes a new `Config` and `State` on the same listener.
- **Compile once.** The first request for a module builds it. A request for a module that is being built puts its job in the list of that module and leaves the worker free; the job runs again from the start when the module is ready. Building a module never waits for another module, so there is no deadlock. The imports of a module are compiled ahead of the browser (`warm`), after the requests that are waiting.
- The main thread watches the files and one more thread (`deps.keep`) scans and bundles. A request for a dependency that is being bundled is parked like one for a module that is being built.
- A failure in one request is an answer to that request. Requests, headers and frames have limits.

## Modules

One namespace per file or folder, so that one builder owns it. Arrows are what it may call; there are no cycles.

| Namespace | File in `src/` | Does | Uses |
|---|---|---|---|
| `text` | `text.blood`, `url.blood`, `mime.blood` | queries, `encodeURI`, hashes, JSON quoting, UTF-16 columns, code frames, MIME types | |
| `maps` | `maps.blood` | VLQ, maps of a part of a file, the order of the fields, the map Vite makes when no step made one (magic-string `hires: 'boundary'`) | `text` |
| `http` | `http/` | parser, answers, connections, the poll loop | `text`, `ws` |
| `ws` | `ws.blood` | frames and the handshake | |
| `term` | `term.blood` | Vite's terminal output, log levels, colours | |
| `conf` | `conf/` | CLI options, the static reader, defaults, `.env`, define, workspace root, lock file | `text`, `term`, `tools` |
| `graph` | `graph.blood` | modules by URL, by id and by file, importers, accepted modules, timestamps; what a change sends | `text` |
| `state` | `state.blood` | the service `State`: graph, compiled modules, etags, allowed files, inline scripts, jobs, sockets | `graph` |
| `js` | `js/` | import analysis: the exact URLs, `import.meta.env`, hot context, assets of `new URL`, JSON | `state`, `maps`, `tools` |
| `css` | `css.blood` | what PostCSS does for Vite: `url()`, `@import`, CSS modules; and the JavaScript around CSS | `state`, `text` |
| `watch` | `watch.blood` | which files changed: FSEvents or inotify say where to look, a comparison of stamps says what happened | |
| `deps` | `deps/` | pre-bundling: `scan` (what the pages import), `hashes`, `bundle` (rolldown and the hook it asks), `book` (`_metadata.json` and what changes with a new bundle), `optimize` (when) | `resolve`, `state`, `tools` |
| `react` | `react.blood` | what `@vitejs/plugin-react` does: the runtime, the preamble, the code around a component | `conf` |
| `html` | `html.blood` | the scanner of tags, `%VAR%`, the client, inline scripts and styles | `state`, `css` |
| `resolve` | `resolve.blood` | aliases, `public/`, the resolver of Rust, the URL of an id | `conf`, `tools` |
| `serve` | `serve/` | `requests` (the middlewares in Vite's order, the worker), `build` (`load` and `transform` of one module), `files` (static files, `server.fs`), `errors`, `socket` (handshake, messages of the page), `changes` (what a changed file means for the server and the pages) | all above |
| `server` | `main.blood`, `listen.blood`, `handover.blood` | start, ports and the printed URLs, signals, exit | all |

Tests are beside a file as `<file>_tests.blood`. What a page gets is tested by the contract, `native/fixtures`.

## Caches

| What | Key | Valid while |
|---|---|---|
| compiled module: code, map, etag, imports | the URL without `?t=` and `?import`, and `direct` for the CSS of a `<link>` | no change was seen for its file and what it took in (`@import`, tsconfig), the stamp (size, mtime, inode) of the file is the same when it is asked for, and it was not invalidated |
| etag → 304 | the URL as asked and the etag | the module is still that compile |
| the resolver of Rust | its own | cleared when a file appears or is deleted |
| the names in `public/` | | read at the start, then kept by the watcher |
| `.vite/deps` on disk | what Vite uses, so that both can use one folder | |

Nothing else is kept on disk. Reading 1000 files costs less than finding out whether a cache of them is right.

## What is there and what is not

Built: a project without plugins or with `react()`, with HTML, TypeScript, JSX, plain CSS, assets, `public/`, `?raw`, `?url`, `?inline`, aliases, `define`, `.env`, packages from `node_modules`, hot updates, the restart when `vite.config.*` or `.env` changes, and every error and refusal of these as Vite gives it.

**React** is only built in for a copy of `@vitejs/plugin-react` whose files are known by their SHA-256 (`conf.known_react`; now 6.4.0), used without options. Any other copy or option is a plugin, so Node has the project. A new release needs its hashes there, after `react.blood` was compared with it.

**Dependencies** are bundled into `node_modules/.vite` with Vite's names, hashes and `_metadata.json`: Vite takes the folder as its own and the other way round. A bundle that fails gives the server to Node.

Refused, so Node has the project: every other plugin, PostCSS, a `base`, CSS preprocessors, CSS modules, `@import` and `url()` in CSS, JSON modules, workers, WebAssembly, `import.meta.glob`, `import()` with variables, `new URL(..., import.meta.url)`, sources that name a source map, `srcset` and import maps in a page, `.vue` and other languages, opening a file in the editor, and `build` and `preview`.

Known differences:

- es-module-lexer accepts some code that oxc does not, as `let a = ;`. A `.js` file with such an error is sent by Vite (200) and the browser reports it in its console; here it is a 500 and the overlay. Where both find an error, the frame can show another place.
- The keys in the terminal (`h`, `r`, ...) and the lines "scanning dependencies..." and "bundling dependencies..." of a slow start are missing.
- The watcher for Linux is written and was never run.
- A bundle that is being made cannot be stopped: Ctrl-C waits for it.

`node test/templates/run.mjs --native <the program>` runs the unmodified projects of create-vite in a browser and fails when any process but the program was part of the dev server.

## The page's side

`dist/client/client.mjs` and `env.mjs` of the Vite package, read from disk, with Vite's replacements. The package is the one beside the program (`bin/..`), or `BLOOD_VITE_PACKAGE`, or the one installed in the project when it is this version.

## Packaging

`@blood-vite/<os>-<cpu>` holds the binary, as an optional dependency of `blood-vite`. `bin/vite.js` starts it with Node; an install script puts the binary in its place, as esbuild does, so that no Node starts at all. The binary finds the package by its own path. Without a binary for the platform `bin/vite.js` is the Node engine.
