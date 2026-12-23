# blood-vite

A drop-in rewrite of the **Vite dev server JS layer** in [Blood](https://github.com/anomalyco/blood) — built for **ultra-fast cold starts**, **minimal memory usage**, and dual targets: **Node.js** (634 KB native binary or WASM) and **WebContainer** (85 KB zero-dependency `.wasm`).

- **53× faster cold start** and **51× less RSS memory** than Vite 8.4.5 (Native: **1.6 ms start**, **2.4 MB RSS**)
- **5.8× faster start**, **13× less RSS**, and **281× smaller binary** than Lovable's Rust [OJ 0.5.20](https://github.com/lovablelabs/oj) on pure dev server core (`634 KB` vs `170 MB`) — plus **WebContainer support** via an 85 KB `.wasm` core
- **11× faster WebContainer / in-process start** than Vite 8.4.5 `createServer()` with **3.4× less V8 heap** and **0 npm dependencies**
- **Formally verified in Blood** (`pkg/verify` bounded model checking, `verify.compare` differential equivalence, shrinking `verify.property` tests, `@budget(max_heap_allocs: 0)`, **0 lint findings**) and **15/15 differential parity** verified side-by-side against **Vite 8.4.5**

---

## Benchmarks

Measured on macOS arm64 (Apple Silicon, Node v22.22.0) with a 6-connection browser HTTP/1.1 Keep-Alive client. All benchmark scripts are included under [`bench/`](bench/).

### 1. Pure Dev Server Core — `bench/app` (25-mod & 205-mod TS/CSS/JSON/npm, median of 5 cold starts)

| Server | Artifact Size | Cold Start | 25m Cold | 25m Total | 205m Cold | 205m Warm | RSS Loaded | WebContainer |
|---|---:|---:|---:|---:|---:|---:|---:|:---:|
| **Vite 8.4.5** (Node.js) | — | 108.14 ms | 35.76 ms | 143.90 ms | 57.00 ms | 11.82 ms | 123.8 MB | Yes |
| **Lovable OJ 0.5.20** (Rust, default) | 170 MB | 11.97 ms | 2.67 ms | 14.63 ms | 7.07 ms | 4.19 ms | 33.0 MB | No |
| **Lovable OJ 0.5.20 `--lazy`** (Rust) | 170 MB | 9.76 ms | 2.70 ms | 12.46 ms | 5.63 ms | 3.12 ms | 31.4 MB | No |
| **Blood-Vite Native v3** (`bg-warm`) | **634 KB** | **1.62 ms** | **0.67 ms** | **2.28 ms** | **3.75 ms** | **2.79 ms** | **2.5 MB** | — |
| **Blood-Vite Native v3 `--lazy`** | **634 KB** | **1.61 ms** | **0.96 ms** | **2.57 ms** | **3.72 ms** | **2.79 ms** | **2.4 MB** | — |
| **Blood-Vite WASM v3** (Node / WebContainer) | **85 KB** | **25.04 ms** | **3.57 ms** | **28.60 ms** | **8.68 ms** | **3.42 ms** | **62.7 MB** | **Yes** |

### 2. In-Process / WebContainer API Start (Node already warm, median of 5 runs)

| Runtime | `import` + `createServer` + `listen` | `createServer` + `listen` | V8 Heap Used |
|---|---:|---:|---:|
| **Vite 8.4.5 `createServer()`** | 83.97 ms | 30.07 ms | 17.1 MB |
| **Blood-Vite WASM (`startWasmDevServer`)** | **7.63 ms** (**11.0× faster**) | **4.20 ms** (**7.2× faster**) | **5.0 MB** (**3.4× less**) |

### 3. Real 2,540-File Production React/TSX Monorepo (102 real `.ts`/`.tsx` modules fetched, median of 3 runs)

| Server | Scope | Cold Start | 102m Cold | Total | 102m Warm | RSS Loaded |
|---|---|---:|---:|---:|---:|---:|
| **Vite 8.3.5** | App + 5 JS plugins (`@tailwindcss/vite`, React, custom) | 359.52 ms | 1,109.26 ms | 1,468.78 ms | 90.13 ms | 678.3 MB |
| **Lovable OJ 0.5.20** | App + 5 JS plugins (Node plugin host, eager) | 896.26 ms | 23.48 ms | 919.74 ms | 4.56 ms | 240.1 MB |
| **Lovable OJ 0.5.20 `--lazy`** | App + 5 JS plugins (Node plugin host, lazy) | 839.61 ms | 23.33 ms | 862.94 ms | 3.53 ms | 205.9 MB |
| **Blood-Vite Native v3** (`bg-warm`) | Core TS/TSX/CSS/HTML serving | **1.57 ms** | **4.11 ms** | **5.68 ms** | **1.86 ms** | **4.6 MB** |
| **Blood-Vite Native v3 `--lazy`** | Core TS/TSX/CSS/HTML serving | **1.48 ms** | **5.32 ms** | **6.80 ms** | **1.64 ms** | **3.1 MB** |
| **Blood-Vite WASM v3** | Core TS/TSX/CSS/HTML serving | **22.82 ms** | **14.18 ms** | **37.00 ms** | **3.24 ms** | **64.4 MB** |

> On the production monorepo benchmark, Vite and OJ also boot the app's 5 JS plugins (including `@tailwindcss/vite`) via Node, whereas Blood-Vite Native/WASM benchmark the pure dev-server TS/TSX/CSS/HTML layer (`--no-config`). You can reproduce Suite 2 on your own repo via `EXTRA_APP_ROOT=/path/to/app node bench/bench-vs-oj.mjs`.

---

## Architecture

```
blood-vite/
├── workspace.blood              # Blood workspace: core, server, wasm
├── core/                        # Pure Blood dev server engine (zero OS/net deps -> Native & WASM)
│   └── src/
│       ├── fast_js.blood        # Fused single-pass [u8] TS stripper + ES import scanner (@overflow(wrap))
│       ├── jsx.blood            # Single-pass JSX/TSX -> React.createElement transpiler
│       ├── css_modules.blood    # Scoped *.module.css + FNV-1a hashes + ?inline/?raw/?url
│       ├── env.blood            # .env parser, import.meta.env, HTML %ENV%, /@vite/env, define
│       ├── html.blood           # /@vite/client injection + entry scanner for bg pre-warm
│       ├── client.blood         # /@vite/client HMR runtime + <vite-error-overlay>
│       ├── ws.blood             # Pure Blood RFC 6455 WebSocket SHA-1 + Base64 + framing
│       ├── graph.blood          # ModuleGraph for HMR invalidation payloads
│       └── verify_tests.blood   # pkg/verify formal proofs (model check, compare, property, @budget)
├── server/                      # Native Blood kqueue/epoll HTTP/1.1 Keep-Alive + WS HMR server (634 KB)
├── wasm/                        # wasm32-unknown-unknown cdylib with binary span ABI (85 KB)
├── packages/
│   ├── blood-vite/              # Publishable npm package (51 KB packed, 0 npm deps, Node + WebContainer)
│   └── darwin-arm64/            # Optional native macOS arm64 accelerator package
├── test/
│   ├── vite-parity.test.mjs     # 15-point differential execution parity vs official Vite 8.4.5
│   └── drop-in.test.mjs         # End-to-end npm pack + npm install drop-in test suite
└── bench/
    ├── app/                     # 25-mod & 205-mod benchmark Vite app
    ├── run-bench.mjs            # Vite 8.4.5 vs Blood-Vite Native vs Blood-Vite WASM benchmark
    └── bench-vs-oj.mjs          # 4-way benchmark vs Vite 8 + Lovable OJ 0.5.20
```

### Key Optimizations
- **Single-pass `[u8]` slice engine**: Fuses TypeScript stripping and ES import scanning in one chunk-copying pass with `@overflow(wrap)` on hot scanner loops.
- **Non-blocking `kqueue`/`epoll` background pre-warm**: Binds and prints `ready` immediately (~1.6 ms), then warms `index.html` and its import graph one module per idle `kevent(0)` tick (0 µs added to startup or incoming requests; opt-out via `--lazy`).
- **Zero-copy binary WASM ABI**: Pre-allocated persistent WASM scratch buffers (zero `blood_alloc`/`blood_free` per request), fused `bv_strip_and_scan_ts` / `bv_transform_tsx` binary span output, and raw `node:net` HTTP/1.1 Keep-Alive (bypassing `node:http`'s ~25 ms import overhead).
- **Disk-cached config & flat dep pre-cache**: `.blood-vite/config-cache.json` skips re-evaluating `vite.config.ts` on repeat boots, `.blood-vite/deps/` caches flattened CJS/ESM deps, and `PluginContainer` bypasses redundant Babel React transforms natively.

---

## Install & Usage

```sh
# Install directly
npm install -D blood-vite

# Or as a zero-change drop-in alias for `vite`:
npm install -D vite@npm:blood-vite
```

```sh
# CLI
npx blood-vite
npx blood-vite --port 3000 --host
npx blood-vite --lazy   # disable background pre-warm
npx blood-vite --wasm   # force WebAssembly engine (automatic in WebContainer)
```

```ts
// Programmatic Vite-compatible JS API
import { createServer, defineConfig } from "blood-vite";

const server = await createServer({ root: process.cwd() });
await server.listen();
server.printUrls();
```

---

## Build, Verify & Reproduce Benchmarks

Requires [Blood](https://github.com/anomalyco/blood) (`v0.0.19+`), Node.js 18+, `wasm-ld`, and `wasm-opt` (`binaryen`).

```sh
# 1. Blood typecheck, lint (0 findings), and formal verification (20/20 tests)
blood check && blood lint core server wasm && blood test

# 2. Build Native binary (634 KB) + optimized WASM (85 KB)
node scripts/build-npm.mjs

# 3. Run 15-point differential parity test against Vite 8.4.5 + npm drop-in E2E
cd bench/app && npm install && cd ../..
node test/vite-parity.test.mjs
node test/drop-in.test.mjs

# 4. Run benchmarks
node bench/run-bench.mjs
```

## License

[MIT](LICENSE)
