<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/hero-dark.png">
  <img src="assets/hero-light.png" width="1280" alt="blood-vite: Vite, moving to Blood one module at a time. Experimental, work in progress.">
</picture>

<p>
  <a href="https://www.npmjs.com/package/blood-vite"><img src="https://img.shields.io/npm/v/blood-vite?color=c8102e&label=npm" alt="npm version"></a>
  <a href="https://github.com/julionav/blood-vite/actions/workflows/ci.yml"><img src="https://github.com/julionav/blood-vite/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-59636e" alt="MIT License"></a>
</p>

> [!CAUTION]
> **Experimental and a work in progress. Do not use this for real projects yet.**
> It is an unofficial fork, not made or supported by the Vite team.

**blood-vite** is a drop-in fork of [Vite](https://github.com/vitejs/vite) 8.4.5 built with [Blood](https://github.com/anomalyco/blood). It ships two layers behind the `vite` / `blood-vite` command:

1. **A native Blood dev server** (`blood-vite-<platform>-<arch>`, ~23,800 lines of Blood linking Rolldown, Oxc, `oxc_resolver`, and Lightning CSS via a static C ABI library) that handles supported dev projects directly without starting Node.
2. **A transparent Node handover** (in-process `execv` on the same port) to Vite 8.4.5 with Blood WebAssembly modules (`engine.wasm`) for HMR propagation and import analysis whenever a project or command needs Node.

## Install

Put it in the place of `vite` in `package.json`, so that plugins that import `vite` get the same copy:

```json
{
  "devDependencies": {
    "vite": "npm:blood-vite@8.4.501"
  }
}
```

A package that depends on Vite itself, as Astro and Nuxt do, may still get the real Vite beside it, and then runs that one. So that everything gets blood-vite, also say:

| | |
|---|---|
| npm, Bun | `"overrides": { "vite": "npm:blood-vite@8.4.501" }` in `package.json` |
| Yarn | `"resolutions": { "vite": "npm:blood-vite@8.4.501" }` in `package.json` |
| pnpm | `overrides:` with `vite: npm:blood-vite@8.4.501` below it, in `pnpm-workspace.yaml` |

blood-vite looks for a real Vite a second after it is loaded, and names the packages that get one. When nothing loads blood-vite it cannot tell you: `npm ls vite`, `pnpm why vite` or `yarn why vite` do.

pnpm names the folder `blood-vite` and not `vite`, which a few tools look for: Vitest then shows two frames of Vite in some traces, and Angular's `--live-reload=false` still opens a WebSocket. `nodeLinker: hoisted` in `pnpm-workspace.yaml` gives it the usual name.

Config, plugins and all commands (`vite`, `vite build`, `vite preview`, `vite optimize`) stay the same. Set `BLOOD_VITE_ENGINE=node` to bypass the native dev server. To try it on a folder without installing it: `npx blood-vite@8.4.501`.

> Version 8.4.501 is **not on npm yet**. What is there (0.1.x) is an older, much more limited engine. Until then, [build it](#work-on-it), run `npm pack ./packages/blood-vite` (and `npm pack ./packages/blood-vite-darwin-arm64` for the native binary) and point to the `.tgz` files instead of `npm:blood-vite@8.4.501`.

It needs the Node versions Vite 8.4.5 needs (20.19+ or 22.12+) for Node handover and production builds. The version number is Vite's with two digits added, so 8.4.501 is the first build of 8.4.5, and it fits the peer range of plugins made for Vite 8. The `version` that plugins see is `8.4.5`.

## What runs natively vs on Node

### Runs natively in Blood (`vite` / `vite dev`)

- **Static config & env loading**: `vite.config.{ts,js,mts,mjs}`, `defineConfig`, `loadEnv`, `.env*` files, `base` (root and non-root), `root`, `publicDir`, `envDir`, `envPrefix`, `define`, `resolve.alias`, `server.{host,port,strictPort,cors,headers,fs,proxy,hmr,open,origin}`, `optimizeDeps`, `css`, `json`, `assetsInclude`, plus live config & `.env` restart/reload.
- **TypeScript, JSX & React Fast Refresh**: native Oxc transpilation, ES module resolution (`oxc_resolver`), npm/pnpm workspace resolution, Rolldown dependency pre-bundling, and `@vitejs/plugin-react` (verified across 13 builds, 6.0.0–6.4.0).
- **CSS & CSS Modules**: plain CSS, recursive `@import` inlining, `url()` / `image-set()` asset rewriting, and `.module.css` via Lightning CSS (`:global`/`:local`, `composes`, `@value`, `@keyframes`, HMR, unclosed-block syntax errors).
- **Tailwind CSS v4 (`@tailwindcss/vite`)**: served by the native dev server using a persistent disk-cached Node CSS worker (`packages/blood-vite/blood/css-worker.mjs`). Cold boot runs one worker for compilation and live HMR; warm restarts serve compiled CSS directly from disk cache with **zero Node processes**; worker teardown is guaranteed on graceful exit and parent `SIGKILL`.
- **JSON & import attributes**: `.json` modules (named + default exports) and `with { type: 'json' }`.
- **Modern module features**: `new URL(..., import.meta.url)`, Web Workers (`?worker`, `?sharedworker`, `new Worker(new URL(..., import.meta.url))`), `import.meta.glob` (lazy and eager), and variable dynamic `import(...)`.
- **Proxy, HTML, HMR & security**: native `server.proxy` (HTTP + WebSocket forwarding), HTML transforms (`%VITE_*%`, `/@vite/client`, `base` rewriting), WebSocket HMR + error overlay + terminal error frames, and Vite 8 security parity (`server.fs.strict`/`allow`/`deny`, CORS, DNS rebinding, WebSocket token).

### Falls back transparently to Node

When any unsupported feature or command is encountered, the native binary hands over cleanly to Node (same process via `execv`, same port) so projects still work:

- **Other CLI commands**: `vite build`, `vite preview`, and `vite optimize` run on Node (not implemented natively yet).
- **Other plugins & dynamic configs**: framework plugins other than `@vitejs/plugin-react` and `@tailwindcss/vite` (Vue, Svelte, Preact, Solid, custom plugins) or arbitrary JS execution / Node imports in `vite.config.*`.
- **Other stylesheets & assets**: PostCSS configs (`postcss.config.*`), preprocessors (`.scss`, `.sass`, `.less`, `.styl`), `.wasm` modules, `server.proxy.bypass`, custom `css.modules` options, and `optimizeDeps.include` overrides.
- **Legacy decorators & Oxc helpers**: TypeScript legacy decorators / metadata helpers (`decorate`, `decorateMetadata`, `decorateParam`, e.g. `lit-ts`).
- **Programmatic API & SSR**: `createServer()` / SSR module runner / Yarn PnP / platforms without a native binary.

In the Node engine itself, HMR propagation (`server/hmr.ts`, 277 lines) and import analysis scanning/editing (`plugins/importAnalysis.ts`, 76 lines) run in Blood WASM (`engine.wasm`); the remaining ~45,200 lines of Vite's `src/node` remain JavaScript.

### Caveats

- **Platform coverage**: All suites and benchmarks below were verified on **macOS arm64** (Apple M4 Max, Node v22.22.0). Linux arm64 and Linux x86-64 native binaries are configured in CI, not locally verified end-to-end across browser suites. **Windows is untested** and has no native binary (Node serves every project there).
- **CSS Modules hashing/formatting**: Native `.module.css` uses Lightning CSS (`_[local]_[hash]`) rather than PostCSS (`_[local]_[hash]_[line]`), so generated class hash suffixes and CSS whitespace formatting differ from Vite's PostCSS output while preserving CSS module semantics and HMR.

## Benchmarks

Measured on **Apple M4 Max, 16 cores, Darwin 25.6.0, Node v22.22.0** (values are **median (min)** across rounds, alternating server order each round; `cold` removes `node_modules/.vite`).

### Single-app startup & memory (`node scripts/bench.mjs --rounds 7`, load avg 53.3)

| Server | first 200, warm | first 200, cold | page, warm | page, cold | memory, warm |
|---|---:|---:|---:|---:|---:|
| **blood-vite (native)** | **20 (10) ms** | **17 (12) ms** | **71 (50) ms** | **212 (190) ms** | **51 (51) MB** |
| blood-vite on Node | 321 (185) ms | 320 (262) ms | 555 (308) ms | 540 (522) ms | 148 (145) MB |
| Vite 8.4.5 | 276 (190) ms | 347 (222) ms | 417 (324) ms | 583 (414) ms | 142 (141) MB |

### Multi-size React + TS scale (`node scripts/bench-scale.mjs --rounds 5 --sizes 5,250,1000`, 3 HMR edits/round, load avg 52.1)

| Modules | Server | first 200, warm | first 200, cold | page, warm | page, cold | HMR edit, warm | peak RSS, warm |
|---:|---|---:|---:|---:|---:|---:|---:|
| 5 | **blood-vite** | **16 (15) ms** | **13 (11) ms** | **65 (60) ms** | **201 (171) ms** | **49 (47) ms** | **54 (53) MB** |
| 5 | Vite 8.4.5 | 283 (219) ms | 303 (253) ms | 429 (320) ms | 625 (492) ms | 105 (101) ms | 149 (148) MB |
| 250 | **blood-vite** | **28 (11) ms** | **14 (10) ms** | **117 (79) ms** | **237 (198) ms** | **63 (44) ms** | **59 (59) MB** |
| 250 | Vite 8.4.5 | 407 (262) ms | 514 (395) ms | 1195 (809) ms | 1943 (928) ms | 76 (33) ms | 185 (182) MB |
| 1000 | **blood-vite** | **19 (13) ms** | **15 (11) ms** | **274 (216) ms** | **364 (322) ms** | **65 (53) ms** | **75 (73) MB** |
| 1000 | Vite 8.4.5 | 600 (273) ms | 776 (293) ms | 3833 (2200) ms | 3989 (2648) ms | 80 (50) ms | 267 (253) MB |

## Verification

Verified on macOS arm64 with Node v22.22.0 against real Vite 8.4.5:

| Suite | Result |
|---|---|
| Blood compiler checks & unit tests (`cd native && blood check && blood lint && blood test`) | `check` ok, 0 lint findings, **126 / 126** passed |
| Vite's playground suite via `vite` CLI ([`test/conformance/run.mjs --native`](test/conformance/run.mjs)) | **1,280 / 1,281** counted tests pass (18 specs native: 57/58*; 56 Node: 1,055/1,055; 22 embedded-server: 168/168) |
| Differential module transform parity ([`test/transform/run.mjs --native`](test/transform/run.mjs)) | **703 / 703** native + **9 / 9** Node handover = **712 / 712** identical to Vite (25 Node-only config/API cases not asked) |
| Native HTTP/WS/HMR contract ([`native/fixtures/contract.mjs`](native/fixtures/contract.mjs)) | **467 / 467** steps byte-identical across 8 core scenarios; `features` **53 / 59** byte-identical (6 diffs are PostCSS vs Lightning CSS formatting/hash/error prefix) |
| Multi-folder & real-world browser projects ([`test/projects.test.mjs`](test/projects.test.mjs)) | **8 / 8** projects in **36** states (6 native: npm/pnpm workspaces, Tailwind `@tailwindcss/vite`, workspace CSS modules, live JS config & `.env`; 2 Node for PostCSS) |
| New `create-vite` browser templates ([`test/templates/run.mjs`](test/templates/run.mjs)) | **66 / 66** checks across 7 templates (`vanilla-ts`, `react-ts` native; 5 others cleanly hand over to Node) |
| Tailwind CSS v4 E2E & worker lifecycle ([`test/tailwind.test.mjs`](test/tailwind.test.mjs)) | **5 / 5** checks (cold boot + live HMR, error overlay & recovery, graceful exit 0 orphans, warm disk-cache 0 Node processes, SIGKILL 0 orphans) |
| Static config decision & fuzzing ([`test/decision.test.mjs`](test/decision.test.mjs)) | **163 / 163** shapes (74 native, 89 Node) + **400** generated configs (371 matched Vite, 29 refused) |
| `@vitejs/plugin-react` build matrix ([`test/react.test.mjs`](test/react.test.mjs)) | **15 / 15** checks (13 builds 6.0.0–6.4.0 native + 2 modified-runtime fallbacks) |
| Security parity ([`test/security.test.mjs`](test/security.test.mjs)) | **14 / 14** checks match Vite (10 native, 1 Node handover, 3 Node API) |
| Vite's Node unit tests + Blood WASM specs ([`test/unit.mjs`](test/unit.mjs)) | **89 / 89** files, **1,408** passed (7 skipped) |
| Package install, overrides, exports, types & CLI ([`test/package.test.mjs`](test/package.test.mjs)) | **28 / 28** checks passed |
| Scripts & release integrity ([`test/scripts.test.mjs`](test/scripts.test.mjs)) | **7 / 7** checks passed |
| Cloudflare Workers `workerd` suite ([`test/worker.test.mjs`](test/worker.test.mjs)) | **6 / 6** checks passed |

\* The single failure in `conformance --native` is `assets-sanitize`, which fails identically with real Vite's CLI because the suite sets `fs.strict` on `.env`.

## Work on it

You need Node 22.15 or newer, git, [Blood](https://github.com/anomalyco/blood) 0.0.19, clang, and (for rebuilding the native Rust tools library) Rust/cmake. The WASM build downloads its compiler and linker once (550 MB unpacked) so the same source produces identical bytes on every machine.

```sh
node scripts/build.mjs                # builds native binary + packages/blood-vite
node scripts/build.mjs --native       # rebuilds only the native binary for this system

cd native && blood check && blood lint && blood test
node test/decision.test.mjs
node test/security.test.mjs
node test/tailwind.test.mjs
node test/projects.test.mjs
node test/templates/run.mjs
node test/transform/run.mjs --native
node test/conformance/run.mjs --native
node test/react.test.mjs
node test/unit.mjs
node test/package.test.mjs
node test/scripts.test.mjs
node test/worker.test.mjs
```

Benchmarks:

```sh
node scripts/bench.mjs --rounds 7
node scripts/bench-scale.mjs --rounds 5 --sizes 5,250,1000
```

Repository layout:

```
native/server/          the native Blood dev server
native/rust/            static C-ABI library wrapping Rolldown, Oxc, oxc_resolver, Lightning CSS
native/package/         launcher, native probe, and Tailwind CSS worker (css-worker.mjs)
native/fixtures/        recorded Vite 8.4.5 HTTP/WS/HMR contract suite
engine/upstream.json    the Vite release this is built from
engine/patches/         patches to Vite's files for the Node/WASM fallback engine
engine/src/             TypeScript glue calling engine.wasm
engine/blood/           Blood WASM modules (HMR propagation, import analysis)
packages/blood-vite/    the main npm package (built outputs are not tracked)
packages/blood-vite-*/  per-platform native binary packages
packages/blood-vite-worker/   Cloudflare Workers engine
```

### Release

`node scripts/release.mjs stage` builds the package and stages it. Commit, merge to `main` and tag that commit with `v` and the version. The release workflow builds the source again, on Linux and on macOS, checks that the commit holds the same files byte for byte, `engine.wasm` included, runs all suites on it and asks the npm broker to publish. Then `node scripts/release.mjs unstage` and commit.

## License

[MIT](LICENSE). Vite is MIT licensed too, copyright VoidZero Inc. and Vite contributors: see [`engine/LICENSE-vite`](engine/LICENSE-vite) and [`NOTICE.md`](packages/blood-vite/NOTICE.md).
