<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/hero-dark.png">
  <img src="assets/hero-light.png" width="1280" alt="blood-vite: the Vite dev server, rewritten in Blood. Cold start 2.0 ms against 112 ms for Vite 8.4.5.">
</picture>

<p>
  <a href="https://www.npmjs.com/package/blood-vite"><img src="https://img.shields.io/npm/v/blood-vite?color=c8102e&label=npm" alt="npm version"></a>
  <a href="https://github.com/julionav/blood-vite/actions/workflows/ci.yml"><img src="https://github.com/julionav/blood-vite/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-59636e" alt="MIT License"></a>
</p>

**blood-vite** is a drop-in replacement for the **Vite dev server** (the JavaScript layer), rewritten in [Blood](https://github.com/anomalyco/blood). It serves TypeScript, JSX/TSX, CSS, CSS Modules, JSON, `.env`, and WebSocket HMR from a **731 KB native binary** (Apple Silicon) or a **90 KB WebAssembly module** (everywhere else), with **zero third-party npm dependencies**.

```sh
npm i -D blood-vite
npx blood-vite
```

It replaces `vite dev` only — keep Vite installed for `vite build` and `vite preview` (running `blood-vite build` exits cleanly with code `1`).

---

## Where it runs

| Runtime | Artifact | Cold start | Vite 8.4.5 |
|---|---|---:|---:|
| **Native** (Apple Silicon) | 731 KB binary | **2.0 ms** *(23.6 ms via npm CLI)* | 112 ms |
| **WebContainer** (in-browser) | 90 KB WASM, 0 deps | **109 ms** | 1,101 ms |
| **Cloudflare Workers** (`workerd`) | 40.8 KB gz (`blood-vite/worker`) | **15.8 ms** | *Doesn't run* |
| **Unkernel** (Linux 7.3.8 on WASM) | 707 KB Linux ELF | **3.2 ms** *(2.8 ms `--lazy`)* | 2,844 ms |

Native runs automatically on macOS arm64 via the optional `blood-vite-darwin-arm64` package when no custom JS plugins, proxy, or WASM-only security options are configured; other platforms and configs with JS plugins/proxy use the bundled 90 KB WASM engine automatically (`--wasm` forces WASM).

---

## Usage

### CLI

```sh
npx blood-vite                  # dev server on :5173
npx blood-vite --port 3000 --host
npx blood-vite --lazy           # disable background module pre-warming
npx blood-vite --wasm           # force WebAssembly engine (automatic in WebContainer)
```

### Programmatic JS API (Vite-compatible)

```ts
import { createServer, defineConfig } from "blood-vite";

const server = await createServer({ root: process.cwd() });
await server.listen();
server.printUrls();
```

### Cloudflare Workers / Durable Objects

Zero `node:*` imports — plug in a `Map` or async `{ read, exists }` VFS (Durable Object SQLite, R2, or KV) for instant zero-VM edge live previews:

```ts
import wasm from "blood-vite/wasm";
import { createWorkerDevServer } from "blood-vite/worker";

const devServer = createWorkerDevServer({
  wasm,
  files: vfsMapOrAdapter,
  cdnUrl: "https://esm.sh/",
});

export default {
  fetch: (request: Request) => devServer.fetch(request),
};
```

---

## Compatibility & limits

**Works today**
- `vite.config.ts` / `.js` / `.mjs`, `defineConfig`, `mergeConfig`, `resolveConfig`, `loadEnv`, `createServer`, `PluginContainer`
- TypeScript type stripping, JSX/TSX (auto-injects `React` import when missing), CSS HMR, CSS Modules (`*.module.css`), `?inline`, `?raw`, `?url`, `?direct`, `?import`, strict RFC 8259 JSON modules
- `.env` / `.env.local` / `.env.<mode>`, `import.meta.env`, HTML `%ENV%`, `define`, `resolve.alias`, `import.meta.glob`, CJS-to-ESM interop, `public/`, `/@fs/`, SPA fallback, `server.proxy`, Connect `middlewares.use`, `ssrLoadModule`, and RFC 6455 WebSocket HMR (`/@vite/client` + error overlay)
- Tested differentially against **Vite 8.4.5** across 15 execution-parity checks (`test/vite-parity.test.mjs`)

**Current limits**
- **Dev server only:** does not replace `vite build` or `vite preview` (use Vite for production bundling).
- **No React Fast Refresh yet:** React component edits trigger a full page reload rather than preserving local hook state.
- **Native binary platform:** `blood-vite-darwin-arm64` is published on npm today; Linux and Windows use the bundled 90 KB WASM engine (the Linux aarch64 ELF binary used in the Unkernel benchmark can be built from source with Blood).
- **JS plugins & proxy:** configs with non-built-in JS plugins or `server.proxy` run on the Node + WASM host (~66 MB RSS) rather than the standalone native binary (~2.9 MB RSS).

---

## Benchmarks

All benchmarks run on the same `bench/app` workload (25-module and 205-module TypeScript/CSS/JSON/npm app fetched over a 6-connection HTTP/1.1 Keep-Alive pool), using **official Vite 8.4.5** as the **`1.0×` baseline**. Bold indicates the best value in each column.

### Summary vs Vite 8.4.5 (`1.0×`)

| Environment | Blood-Vite Cold Start | Vite 8.4.5 Cold Start | Speedup | Blood-Vite 25m Total | Vite 8.4.5 25m Total | Speedup |
|---|---:|---:|---:|---:|---:|---:|
| **Native** (macOS arm64, direct binary) | **2.02 ms** | 111.86 ms | **55.4×** | **3.20 ms** | 148.08 ms | **46.2×** |
| **Native** (macOS arm64, npm CLI cached) | **23.65 ms** | 111.86 ms | **4.7×** | **24.74 ms** | 148.08 ms | **6.0×** |
| **WebContainer** (`@webcontainer/api` 1.6.4) | **108.91 ms** | 1,100.60 ms | **10.1×** | **132.27 ms** | 1,965.14 ms | **14.9×** |
| **Cloudflare Workers** (`workerd`, vs Vite on Node) | **15.83 ms** | 111.86 ms *(Node)* | **7.1×** | **20.76 ms** | 148.08 ms *(Node)* | **7.1×** |
| **Unkernel** (Linux 7.3.8 on WASM, default) | **3.20 ms** | 2,844.15 ms | **888×** | **12.37 ms** | 4,727.49 ms | **382×** |

<details>
<summary><strong>1. Native — macOS arm64</strong> (Apple Silicon, Node v22.22.0, median of 5 cold starts)</summary>

| Server | Artifact | Cold Start | 25m Cold | 25m Total | 205m Cold | 205m Warm | Peak RSS |
|---|---:|---:|---:|---:|---:|---:|---:|
| Vite 8.4.5 *(baseline)* | — | 111.86 ms | 36.22 ms | 148.08 ms | 68.21 ms | 12.24 ms | 123.5 MB |
| Lovable OJ 0.5.20 | 170 MB | 141.20 ms | 2.87 ms | 144.08 ms | 6.80 ms | 3.95 ms | 118.5 MB |
| Lovable OJ 0.5.20 `--lazy` | 170 MB | 139.14 ms | 2.94 ms | 142.08 ms | 6.39 ms | 4.89 ms | 116.6 MB |
| Blood-Vite Native (`bg-warm`) | 731 KB | **2.02 ms** | 1.18 ms | **3.20 ms** | **5.69 ms** | 4.01 ms | 2.9 MB |
| Blood-Vite Native `--lazy` | 731 KB | 2.12 ms | 1.35 ms | 3.46 ms | 6.24 ms | 4.69 ms | **2.8 MB** |
| Blood-Vite CLI (cached → Native) | 731 KB | 23.65 ms | **1.09 ms** | 24.74 ms | 5.85 ms | **3.91 ms** | 44.9 MB |
| Blood-Vite WASM (Node CLI) | **90 KB** | 31.87 ms | 6.79 ms | 38.66 ms | 15.64 ms | 7.32 ms | 65.7 MB |

> `bench/app` includes a `vite.config.ts`, so tools that boot a Node plugin host include that startup cost. Without `vite.config.ts`, native startup is lower across the board.

</details>

<details>
<summary><strong>2. WebContainer — Browser VM</strong> (<code>@webcontainer/api@1.6.4</code> in Chrome, Node v24.22.2, median of 3 runs)</summary>

| Server | Artifact | CLI Start | 25m Cold | 25m Total | 205m Cold | 205m Warm |
|---|---:|---:|---:|---:|---:|---:|
| Vite 8.4.5 *(baseline)* | — | 1,100.60 ms | 864.55 ms | 1,965.14 ms | 507.45 ms | 35.65 ms |
| Lovable OJ 0.5.20 | 170 MB | *Native binary only* | — | — | — | — |
| Blood-Vite WASM | **90 KB** | **108.91 ms** | **23.36 ms** | **132.27 ms** | **23.89 ms** | **14.54 ms** |

In-process programmatic API (`createServer()` inside WebContainer):

| Runtime | `import` + `createServer` + `listen` | `createServer` + `listen` |
|---|---:|---:|
| Vite 8.4.5 `createServer()` | 1,053.98 ms | 467.87 ms |
| Blood-Vite WASM (`startWasmDevServer`) | **75.56 ms** | **10.24 ms** |

</details>

<details>
<summary><strong>3. Cloudflare Workers — Real <code>workerd</code> Isolate</strong> (<code>workerd 2025-11-09</code>, median of 5 cold starts)</summary>

Official Vite cannot run in Cloudflare Workers; Vite 8.4.5 on Node.js is listed for reference.

| Server | Bundle | Cold Start | 25m Cold | 25m Total | 205m Cold | 205m Warm | Peak RSS |
|---|---:|---:|---:|---:|---:|---:|---:|
| Vite 8.4.5 *(Node, for reference)* | — | 111.86 ms | 36.22 ms | 148.08 ms | 68.21 ms | **12.24 ms** | 123.5 MB |
| Blood-Vite Worker (`workerd`) | **40.8 KB gz** *(119 KB raw)* | **15.83 ms** | **4.93 ms** | **20.76 ms** | **11.75 ms** | 13.96 ms | **53.1 MB** |

In-isolate `WebAssembly.Instance` init is `<1 ms`; 205 cold modules average `~57 µs/module` over HTTP.

</details>

<details>
<summary><strong>4. Unkernel — Real Linux 7.3.8 on WebAssembly</strong> (<code>unkernel@0.3.0</code>, Debian 13 aarch64, Node v26.15.1, median of 3 runs)</summary>

[Unkernel](https://github.com/pithings/unkernel) compiles Linux 7.3.8 to WebAssembly and runs unmodified aarch64 Linux userland.

| Server | Artifact | Cold Start | 25m Cold | 25m Total | 205m Cold | 205m Warm | Peak RSS |
|---|---:|---:|---:|---:|---:|---:|---:|
| Vite 8.4.5 *(Node.js)* | — | 2,844.15 ms | 1,883.33 ms | 4,727.49 ms | 2,395.29 ms | 360.81 ms | 119.2 MB |
| Lovable OJ 0.5.20 | 193 MB | 28.76 ms | 72.53 ms | 101.29 ms | 160.13 ms | 58.83 ms | 38.0 MB |
| Lovable OJ 0.5.20 `--lazy` | 193 MB | 25.13 ms | 39.71 ms | 64.85 ms | 152.21 ms | 54.51 ms | 36.8 MB |
| Blood-Vite Native (`bg-warm`, ELF) | 707 KB | 3.20 ms | **9.17 ms** | **12.37 ms** | 57.98 ms | **38.50 ms** | 2.2 MB |
| Blood-Vite Native `--lazy` (ELF) | 707 KB | **2.77 ms** | 11.85 ms | 14.62 ms | **46.81 ms** | 42.55 ms | **2.1 MB** |
| Blood-Vite WASM (Node in Unkernel) | **90 KB** | 558.68 ms | 281.91 ms | 840.60 ms | 476.40 ms | 223.17 ms | 66.0 MB |

</details>

<details>
<summary><strong>5. Large Production React/TSX Monorepo</strong> (2,540 files, 102 `.ts`/`.tsx` modules, macOS arm64, median of 3 runs)</summary>

> Note: Vite 8.3.5 and Lovable OJ booted the app's 5 JS plugins (including `@tailwindcss/vite`) via Node, whereas Blood-Vite measured the core TS/TSX/CSS/HTML dev server (`--no-config`). Raw timings are shown without speedup multipliers because plugin workloads differ. Reproduce on your own repo with `EXTRA_APP_ROOT=/path/to/app node bench/bench-vs-oj.mjs`.

| Server | Scope | Cold Start | 102m Cold | Total | 102m Warm | Peak RSS |
|---|---|---:|---:|---:|---:|---:|
| Vite 8.3.5 | App + 5 JS plugins | 359.52 ms | 1,109.26 ms | 1,468.78 ms | 90.13 ms | 678.3 MB |
| Lovable OJ 0.5.20 | App + 5 JS plugins | 896.26 ms | 23.48 ms | 919.74 ms | 4.56 ms | 240.1 MB |
| Lovable OJ 0.5.20 `--lazy` | App + 5 JS plugins | 839.61 ms | 23.33 ms | 862.94 ms | 3.53 ms | 205.9 MB |
| Blood-Vite Native (`bg-warm`) | Core TS/TSX/CSS/HTML | 1.57 ms | **4.11 ms** | **5.68 ms** | 1.86 ms | 4.6 MB |
| Blood-Vite Native `--lazy` | Core TS/TSX/CSS/HTML | **1.48 ms** | 5.32 ms | 6.80 ms | **1.64 ms** | **3.1 MB** |
| Blood-Vite WASM | Core TS/TSX/CSS/HTML | 22.82 ms | 14.18 ms | 37.00 ms | 3.24 ms | 64.4 MB |

</details>

---

## Security

Follows Vite 8's dev-server security boundaries across both Native and WASM engines (`test/security.test.mjs` runs 31 raw-socket regression checks covering known Vite CVEs and related attacks):

- **Filesystem confinement (`server.fs.strict`, `fs.allow`, `fs.deny`):** Restricts `/@fs/` and disk reads with canonical realpath symlink containment, rejects traversal (`..`, non-origin targets, `%2e`/`%2f`/`%5c`/`%00`, `#`, `\`), and blocks `.env*`, `*.{crt,pem,key,p12,pfx,cer,der}`, `**/.git/**`, `.npmrc`, and `.yarnrc.yml` case-insensitively (`403`) across `?raw`, `?inline`, `?url`, and `?import`.
- **Cross-origin & DNS rebinding protection (CVE-2025-24010):** Localhost-only default CORS (`defaultAllowedOrigins`) with `Vary: Origin` and `OPTIONS` preflight, `Host` / `server.allowedHosts` validation (`403`), and WebSocket HMR CSWSH protection (`Host`, `Origin`, and a 128-bit CSPRNG `?token=`).
- **Framing, proxy & parser safety:** Rejects HTTP/1.1 request smuggling (whitespace before `:`, duplicate `Host`/`Content-Length`, `TE+CL`), locks `server.proxy` rewrites to the configured target origin, strictly validates `.json` before emitting ESM, and bounds TS/JSX lookaheads and WASM buffers.

---

## How it's verified

Blood's toolchain lets us verify the core engine beyond unit tests:

- **Contracts & static checks:** `blood check` + `blood lint` (**0 findings**), plus runtime `requires`/`ensures` contracts on path normalization, HTML injection, and WebSocket framing.
- **Property tests & mutation checks:** The URL, path, CORS, Host, JSON, C0-escaping, and HTTP header parsers are property-tested with `pkg/verify`, and tested against injected security mutants (`verify.breaks`) to confirm the properties catch them.
- **Model checking & fuzzing:** The HMR `ModuleGraph` is exhaustively checked against a state-machine model (`verify.spec` + `explore` + `conform`). Three coverage-guided VM fuzz targets exercise adversarial raw bytes, malformed TSX/URLs, and HTTP headers, and all 30 native tests pass under `--guard=underflow`, `--asan`, and `--ubsan`.
- **Zero-allocation budgets:** `@budget(max_heap_allocs: 0)` enforces zero heap allocations on hot-path classifiers and security validators.

---

## Development

Requires [Blood](https://github.com/anomalyco/blood) (`v0.0.19+`), Node.js 18+, `wasm-ld`, and `wasm-opt` (`binaryen`).

```sh
# Typecheck, lint, native guarded tests, and VM fuzzing
blood check && blood lint core server wasm
blood test --skip-tag fuzz --guard
blood test --engine vm --tag fuzz --fuzz 3s

# Build Native binary + optimized WASM
node scripts/build-npm.mjs

# Run CVE security, Vite 8.4.5 parity, Cloudflare workerd, and npm drop-in suites
npm --prefix bench/app install
node test/security.test.mjs
node test/vite-parity.test.mjs
node test/worker.test.mjs
node test/drop-in.test.mjs

# Run benchmarks
node bench/run-bench.mjs
```

<details>
<summary><strong>Repository layout</strong></summary>

```
blood-vite/
├── workspace.blood              # Blood workspace: core, server, wasm
├── core/                        # Pure Blood dev server engine (zero OS/net deps -> Native & WASM)
│   └── src/
│       ├── fast_js.blood        # Fused single-pass [u8] TS stripper, JSON validator & import scanner
│       ├── jsx.blood            # Depth-bounded single-pass JSX/TSX transpiler
│       ├── resolve.blood        # URL validation, fs.deny/fs.allow, CORS/Host checks & pkg resolution
│       ├── css_modules.blood    # Scoped *.module.css + ?inline/?raw/?url
│       ├── env.blood            # .env parser, import.meta.env, HTML %ENV%, /@vite/env, define
│       ├── html.blood           # /@vite/client injection + entry scanner for bg pre-warm
│       ├── client.blood         # /@vite/client HMR runtime + wsToken + error overlay
│       ├── ws.blood             # Pure Blood RFC 6455 WebSocket SHA-1 + Base64 + framing
│       ├── graph.blood          # ModuleGraph for HMR invalidation payloads
│       └── verify_tests.blood   # pkg/verify properties, differential, model check, breaks, fuzz, @budget
├── server/                      # Native Blood kqueue/epoll HTTP/1.1 Keep-Alive + WS HMR server
├── wasm/                        # wasm32-unknown-unknown cdylib with binary span ABI (90 KB)
├── packages/
│   ├── blood-vite/              # Publishable npm package (0 npm deps; Node, WebContainer & Workers)
│   └── darwin-arm64/            # Optional native macOS arm64 binary package
├── test/                        # security, vite-parity, worker (workerd), and drop-in E2E suites
└── bench/                       # Native, WebContainer, Workers, and Unkernel benchmarks + JSON results
```

</details>

---

## License

[MIT](LICENSE)
