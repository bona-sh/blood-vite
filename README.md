# blood-vite

A drop-in rewrite of the **Vite dev server JS layer** in [Blood](https://github.com/anomalyco/blood) — built for **ultra-fast cold starts**, **minimal memory usage**, **Vite 8 security parity**, and three execution targets: **Native (Node/CLI)** (699 KB macOS / 707 KB Linux binary), **WebContainer** (90 KB zero-dependency `.wasm`), and **Unkernel** (Linux 7.3.8 on WebAssembly).

- **Native (macOS arm64):** **55.4× faster cold start** (`2.0 ms`), **46.2× faster cold page load**, and **43.2× less RSS memory** (`2.9 MB`) than **Vite 8.4.5**
- **WebContainer (`@webcontainer/api` in Chrome):** **10.1× faster CLI start**, **37.0× faster 25-module cold load**, **21.2× faster 205-module cold load**, and **13.9× faster in-process `createServer()`** (`45.7×` faster `create + listen`) than **Vite 8.4.5** — with **0 npm dependencies** (native Rust tools like Lovable OJ cannot run in WebContainer)
- **Unkernel (Linux 7.3.8 on WebAssembly):** **888×–1,027× faster cold start** (`2.8–3.2 ms`), **382× faster cold page load**, and **55× less RSS** (`2.1 MB`) than **Vite 8.4.5** — and **8–9× faster start**, **5.2× faster 25-module load**, **17× less RAM**, and **279× smaller binary** (`707 KB` vs `193 MB`) than **Lovable OJ 0.5.20**
- **Formally verified & security-hardened to Vite 8 parity:** `blood check` + `blood lint` (**0 findings**) + `20/20` Blood `pkg/verify` proofs, **28/28** raw-socket Vite CVE regression tests (`fs.strict`/`fs.allow`/`fs.deny`, localhost-only CORS, `allowedHosts` DNS-rebinding defense, WebSocket HMR `?token=` CSWSH protection, request-smuggling defense, origin-locked `server.proxy`, strict JSON validation), **15/15** differential parity vs **Vite 8.4.5**, and **12/12** `npm pack` + `npm install` E2E checks

---

## Benchmarks

All tables use **official Vite 8.4.5** as the **`1.0×` baseline** on the same `bench/app` workload (25-module and 205-module TypeScript/CSS/JSON/npm app fetched over a 6-connection HTTP/1.1 Keep-Alive browser pool). Higher `×` = faster / less memory.

### 1. Native — macOS arm64 (Apple Silicon, Node v22.22.0, median of 5 cold starts)

| Server | Artifact Size | Cold Start | 25m Cold | 25m Total | 205m Cold | 205m Warm | RSS Loaded |
|---|---:|---:|---:|---:|---:|---:|---:|
| **Vite 8.4.5** *(Baseline)* | — | 111.86 ms (`1.0×`) | 36.22 ms (`1.0×`) | 148.08 ms (`1.0×`) | 68.21 ms (`1.0×`) | 12.24 ms (`1.0×`) | 123.5 MB (`1.0×`) |
| **Lovable OJ 0.5.20** (Rust, default) | 170 MB | 141.20 ms (`0.8×`) | 2.87 ms (`12.6×`) | 144.08 ms (`1.0×`) | 6.80 ms (`10.0×`) | 3.95 ms (`3.1×`) | 118.5 MB (`1.0×`) |
| **Lovable OJ 0.5.20 `--lazy`** (Rust) | 170 MB | 139.14 ms (`0.8×`) | 2.94 ms (`12.3×`) | 142.08 ms (`1.0×`) | 6.39 ms (`10.7×`) | 4.89 ms (`2.5×`) | 116.6 MB (`1.1×`) |
| **Blood-Vite Native** (`bg-warm`) | **699 KB** | **2.02 ms (`55.4×`)** | **1.18 ms (`30.6×`)** | **3.20 ms (`46.2×`)** | **5.69 ms (`12.0×`)** | **4.01 ms (`3.0×`)** | **2.9 MB (`43.2×`)** |
| **Blood-Vite Native `--lazy`** | **699 KB** | **2.12 ms (`52.8×`)** | **1.35 ms (`26.9×`)** | **3.46 ms (`42.8×`)** | **6.24 ms (`10.9×`)** | **4.69 ms (`2.6×`)** | **2.8 MB (`44.2×`)** |
| **Blood-Vite CLI** (cached config → Native) | **699 KB** | **23.65 ms (`4.7×`)** | **1.09 ms (`33.3×`)** | **24.74 ms (`6.0×`)** | **5.85 ms (`11.7×`)** | **3.91 ms (`3.1×`)** | **44.9 MB (`2.8×`)** |
| **Blood-Vite WASM** (Node CLI) | **90 KB** | **31.87 ms (`3.5×`)** | **6.79 ms (`5.3×`)** | **38.66 ms (`3.8×`)** | **15.64 ms (`4.4×`)** | **7.32 ms (`1.7×`)** | **65.7 MB (`1.9×`)** |

> On `bench/app` (which includes `vite.config.ts`), Lovable OJ boots a Node plugin host (~139 ms); without `vite.config.ts`, OJ starts in ~9.8 ms while Blood-Vite Native stays at **2.0 ms** (~5× faster start, ~43× less RSS, ~250× smaller binary).

---

### 2. WebContainer — Real Browser VM (`@webcontainer/api@1.6.4` in Chrome, Node v24.22.2, median of 3 runs)

#### CLI Cold Start + Browser Module Load

| Server | Artifact Size | Cold Start | 25m Cold | 25m Total | 205m Cold | 205m Warm |
|---|---:|---:|---:|---:|---:|---:|
| **Vite 8.4.5** *(Baseline)* | — | 1,100.60 ms (`1.0×`) | 864.55 ms (`1.0×`) | 1,965.14 ms (`1.0×`) | 507.45 ms (`1.0×`) | 35.65 ms (`1.0×`) |
| **Lovable OJ 0.5.20** (Rust) | 170 MB | *Not supported (native binary only)* | — | — | — | — |
| **Blood-Vite WASM** | **90 KB** | **108.91 ms (`10.1×`)** | **23.36 ms (`37.0×`)** | **132.27 ms (`14.9×`)** | **23.89 ms (`21.2×`)** | **14.54 ms (`2.5×`)** |

#### In-Process Programmatic API (`createServer()` inside WebContainer)

| Runtime | `import` + `createServer` + `listen` | `createServer` + `listen` |
|---|---:|---:|
| **Vite 8.4.5 `createServer()`** *(Baseline)* | 1,053.98 ms (`1.0×`) | 467.87 ms (`1.0×`) |
| **Blood-Vite WASM (`startWasmDevServer`)** | **75.56 ms (`13.9×`)** | **10.24 ms (`45.7×`)** |

---

### 3. Unkernel — Real Linux 7.3.8 on WebAssembly (`unkernel@0.3.0`, Debian 13 aarch64, Node v26.15.1, median of 3 runs)

[Unkernel](https://github.com/pithings/unkernel) compiles Linux 7.3.8 to WebAssembly (running syscalls/epoll/TCP at native WASM speed) while emulating unmodified `aarch64` Linux userland via `kwemu`. Because Blood-Vite compiles to a tiny **707 KB** `aarch64-linux` ELF binary with zero V8/Node overhead, its advantage inside Unkernel is massive:

| Server | Artifact Size | Cold Start | 25m Cold | 25m Total | 205m Cold | 205m Warm | RSS Loaded |
|---|---:|---:|---:|---:|---:|---:|---:|
| **Vite 8.4.5** *(Baseline, Node.js)* | — | 2,844.15 ms (`1.0×`) | 1,883.33 ms (`1.0×`) | 4,727.49 ms (`1.0×`) | 2,395.29 ms (`1.0×`) | 360.81 ms (`1.0×`) | 119.2 MB (`1.0×`) |
| **Lovable OJ 0.5.20** (Rust ELF) | 193 MB | 28.76 ms (`98.9×`) | 72.53 ms (`26.0×`) | 101.29 ms (`46.7×`) | 160.13 ms (`15.0×`) | 58.83 ms (`6.1×`) | 38.0 MB (`3.1×`) |
| **Lovable OJ 0.5.20 `--lazy`** (Rust ELF) | 193 MB | 25.13 ms (`113.2×`) | 39.71 ms (`47.4×`) | 64.85 ms (`72.9×`) | 152.21 ms (`15.7×`) | 54.51 ms (`6.6×`) | 36.8 MB (`3.2×`) |
| **Blood-Vite Native** (`bg-warm`, ELF) | **707 KB** | **3.20 ms (`888.1×`)** | **9.17 ms (`205.3×`)** | **12.37 ms (`382.0×`)** | **57.98 ms (`41.3×`)** | **38.50 ms (`9.4×`)** | **2.2 MB (`55.0×`)** |
| **Blood-Vite Native `--lazy`** (ELF) | **707 KB** | **2.77 ms (`1,026.6×`)** | **11.85 ms (`158.9×`)** | **14.62 ms (`323.4×`)** | **46.81 ms (`51.2×`)** | **42.55 ms (`8.5×`)** | **2.1 MB (`55.5×`)** |
| **Blood-Vite WASM** (Node in Unkernel) | **90 KB** | **558.68 ms (`5.1×`)** | **281.91 ms (`6.7×`)** | **840.60 ms (`5.6×`)** | **476.40 ms (`5.0×`)** | **223.17 ms (`1.6×`)** | **66.0 MB (`1.8×`)** |

---

### 4. Real 2,540-File Production React/TSX Monorepo (102 real `.ts`/`.tsx` modules, macOS arm64, median of 3 runs)

| Server | Scope | Cold Start | 102m Cold | Total | 102m Warm | RSS Loaded |
|---|---|---:|---:|---:|---:|---:|
| **Vite 8.3.5** *(Baseline)* | App + 5 JS plugins (`@tailwindcss/vite`, React, custom) | 359.52 ms (`1.0×`) | 1,109.26 ms (`1.0×`) | 1,468.78 ms (`1.0×`) | 90.13 ms (`1.0×`) | 678.3 MB (`1.0×`) |
| **Lovable OJ 0.5.20** | App + 5 JS plugins (Node plugin host, eager) | 896.26 ms (`0.4×`) | 23.48 ms (`47.2×`) | 919.74 ms (`1.6×`) | 4.56 ms (`19.8×`) | 240.1 MB (`2.8×`) |
| **Lovable OJ 0.5.20 `--lazy`** | App + 5 JS plugins (Node plugin host, lazy) | 839.61 ms (`0.4×`) | 23.33 ms (`47.5×`) | 862.94 ms (`1.7×`) | 3.53 ms (`25.5×`) | 205.9 MB (`3.3×`) |
| **Blood-Vite Native** (`bg-warm`) | Core TS/TSX/CSS/HTML serving | **1.57 ms (`229.0×`)** | **4.11 ms (`269.9×`)** | **5.68 ms (`258.6×`)** | **1.86 ms (`48.5×`)** | **4.6 MB (`147.5×`)** |
| **Blood-Vite Native `--lazy`** | Core TS/TSX/CSS/HTML serving | **1.48 ms (`242.9×`)** | **5.32 ms (`208.5×`)** | **6.80 ms (`216.0×`)** | **1.64 ms (`55.0×`)** | **3.1 MB (`218.8×`)** |
| **Blood-Vite WASM** | Core TS/TSX/CSS/HTML serving | **22.82 ms (`15.8×`)** | **14.18 ms (`78.2×`)** | **37.00 ms (`39.7×`)** | **3.24 ms (`27.8×`)** | **64.4 MB (`10.5×`)** |

> On the production monorepo benchmark, Vite and OJ also boot the app's 5 JS plugins (including `@tailwindcss/vite`) via Node, whereas Blood-Vite Native/WASM benchmark the pure dev-server TS/TSX/CSS/HTML layer (`--no-config`). Reproduce on your own repo via `EXTRA_APP_ROOT=/path/to/app node bench/bench-vs-oj.mjs`.

---

## Security & Vite 8 Parity

Blood-Vite enforces the same dev-server security boundaries as official Vite 6/7/8 across both Native and WASM engines (verified by `test/security.test.mjs`):

- **Filesystem confinement (`server.fs.strict`, `fs.allow`, `fs.deny`):** Restricts `/@fs/` and disk reads to workspace `fs.allow`, blocks traversal (`..`, non-origin targets, `%2e`/`%2f`/`%5c`/`%00`, `#`, Windows `\`), and denies `.env`, `.env.*`, `*.{crt,pem}`, `**/.git/**`, and internal `.blood-vite` config artifacts case-insensitively (`403`) across all query modifiers (`?raw`, `?inline`, `?url`, `?import`).
- **Browser Cross-Origin & DNS Rebinding protection (CVE-2025-24010):** Uses Vite 6.0.9+ localhost-only CORS (`defaultAllowedOrigins`) + `Vary: Origin` + `OPTIONS` preflight (never hardcoded `*`), validates `Host` headers against `server.allowedHosts` (`403`), and protects WebSocket HMR upgrades with `Host`, `Origin`, and a per-process random `?token=` embedded in `/@vite/client`.
- **HTTP/1.1 framing, proxy & transform safety:** Rejects ambiguous `Content-Length`/`Transfer-Encoding` request smuggling, locks `server.proxy` rewrites to the configured target origin (preventing `//` SSRF), validates `.json` strictly before emitting ESM, bounds JSX/TS recursion & WASM buffers dynamically, and isolates WebContainer `net.Socket` writes from pooled `Buffer` slabs.
- **Version-pinned native binary resolution:** `@blood-vite/<platform>-<arch>` is resolved via exact version-pinned `optionalDependencies` with manifest, `os`/`cpu`, and `realpath` verification.

---

## Architecture

```
blood-vite/
├── workspace.blood              # Blood workspace: core, server, wasm
├── core/                        # Pure Blood dev server engine (zero OS/net deps -> Native & WASM)
│   └── src/
│       ├── fast_js.blood        # Fused single-pass [u8] TS stripper, JSON validator & ES import scanner
│       ├── jsx.blood            # Depth-bounded single-pass JSX/TSX -> React.createElement transpiler
│       ├── resolve.blood        # URL validation, fs.deny/fs.allow, CORS/Host checks & pkg resolution
│       ├── css_modules.blood    # Scoped *.module.css + ?inline/?raw/?url
│       ├── env.blood            # .env parser, import.meta.env, HTML %ENV%, /@vite/env, define
│       ├── html.blood           # /@vite/client injection + entry scanner for bg pre-warm
│       ├── client.blood         # /@vite/client HMR runtime + wsToken + textContent error overlay
│       ├── ws.blood             # Pure Blood RFC 6455 WebSocket SHA-1 + Base64 + framing
│       ├── graph.blood          # ModuleGraph for HMR invalidation payloads
│       └── verify_tests.blood   # pkg/verify formal proofs (model check, compare, property, @budget)
├── server/                      # Native Blood kqueue/epoll HTTP/1.1 Keep-Alive + WS HMR server (699 KB)
├── wasm/                        # wasm32-unknown-unknown cdylib with binary span ABI (90 KB)
├── packages/
│   ├── blood-vite/              # Publishable npm package (62 KB packed, 0 npm deps, Node + WebContainer)
│   └── darwin-arm64/            # Optional native macOS arm64 accelerator package
├── test/
│   ├── security.test.mjs        # 28 raw-socket Vite CVE security regression tests (Native + WASM + API)
│   ├── vite-parity.test.mjs     # 15-point differential execution parity vs official Vite 8.4.5
│   └── drop-in.test.mjs         # 12-point end-to-end npm pack + npm install drop-in test suite
└── bench/
    ├── app/                     # 25-mod & 205-mod benchmark Vite app
    ├── run-bench.mjs            # Vite 8.4.5 vs Blood-Vite Native vs Blood-Vite WASM benchmark
    ├── bench-vs-oj.mjs          # 4-way benchmark vs Vite 8 + Lovable OJ 0.5.20
    ├── results-vs-oj.json       # Native benchmark results
    ├── results-webcontainer.json# Real WebContainer benchmark results
    └── results-unkernel.json    # Real Unkernel benchmark results
```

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

# 2. Build Native binary + optimized WASM
node scripts/build-npm.mjs

# 3. Run security regression suite, Vite 8.4.5 parity suite, and npm drop-in E2E
cd bench/app && npm install && cd ../..
node test/security.test.mjs
node test/vite-parity.test.mjs
node test/drop-in.test.mjs

# 4. Run benchmarks
node bench/run-bench.mjs
```

## License

[MIT](LICENSE)
