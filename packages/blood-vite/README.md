# blood-vite

Drop-in replacement for the **Vite dev server** (the JavaScript layer), rewritten in [Blood](https://github.com/anomalyco/blood) — zero npm dependencies, Vite 8 security parity, and four execution targets: **Native (Node/CLI)**, **WebContainer** (90 KB `.wasm`), **Cloudflare Workers** (`40.8 KB` gzipped `workerd` bundle), and **Unkernel** (Linux on WebAssembly).

## Benchmarks (Vite 8.4.5 = `1.0×` baseline)

### Native — macOS arm64 (Apple Silicon, Node v22.22.0)

| Server | Size | Cold Start | 25m Cold | 25m Total | 205m Cold | 205m Warm | Peak RSS |
|---|---:|---:|---:|---:|---:|---:|---:|
| **Vite 8.4.5** *(Baseline)* | — | 111.86 ms (`1.0×`) | 36.22 ms (`1.0×`) | 148.08 ms (`1.0×`) | 68.21 ms (`1.0×`) | 12.24 ms (`1.0×`) | 123.5 MB (`1.0×`) |
| **Lovable OJ 0.5.20 `--lazy`** | 170 MB | 139.14 ms (`0.8×`) | 2.94 ms (`12.3×`) | 142.08 ms (`1.0×`) | 6.39 ms (`10.7×`) | 4.89 ms (`2.5×`) | 116.6 MB (`1.1×`) |
| **Blood-Vite Native (`bg-warm`)** | **731 KB** | **2.02 ms (`55.4×`)** | **1.18 ms (`30.6×`)** | **3.20 ms (`46.2×`)** | **5.69 ms (`12.0×`)** | **4.01 ms (`3.0×`)** | **2.9 MB (`43.2×`)** |
| **Blood-Vite CLI (cached → Native)** | **731 KB** | **23.65 ms (`4.7×`)** | **1.09 ms (`33.3×`)** | **24.74 ms (`6.0×`)** | **5.85 ms (`11.7×`)** | **3.91 ms (`3.1×`)** | **44.9 MB (`2.8×`)** |
| **Blood-Vite WASM (Node CLI)** | **90 KB** | **31.87 ms (`3.5×`)** | **6.79 ms (`5.3×`)** | **38.66 ms (`3.8×`)** | **15.64 ms (`4.4×`)** | **7.32 ms (`1.7×`)** | **65.7 MB (`1.9×`)** |

### WebContainer (`@webcontainer/api@1.6.4` in Chrome, Node v24.22.2)

| Server | Size | CLI Start | 25m Cold | 25m Total | 205m Cold | 205m Warm | In-Process Total |
|---|---:|---:|---:|---:|---:|---:|---:|
| **Vite 8.4.5** *(Baseline)* | — | 1,100.60 ms (`1.0×`) | 864.55 ms (`1.0×`) | 1,965.14 ms (`1.0×`) | 507.45 ms (`1.0×`) | 35.65 ms (`1.0×`) | 1,053.98 ms (`1.0×`) |
| **Blood-Vite WASM** | **90 KB** | **108.91 ms (`10.1×`)** | **23.36 ms (`37.0×`)** | **132.27 ms (`14.9×`)** | **23.89 ms (`21.2×`)** | **14.54 ms (`2.5×`)** | **75.56 ms (`13.9×`)** |

### Unkernel (`unkernel@0.3.0`, Linux 7.3.8 on WebAssembly, Debian 13 aarch64)

| Server | Size | Cold Start | 25m Cold | 25m Total | 205m Cold | 205m Warm | Peak RSS |
|---|---:|---:|---:|---:|---:|---:|---:|
| **Vite 8.4.5** *(Baseline)* | — | 2,844.15 ms (`1.0×`) | 1,883.33 ms (`1.0×`) | 4,727.49 ms (`1.0×`) | 2,395.29 ms (`1.0×`) | 360.81 ms (`1.0×`) | 119.2 MB (`1.0×`) |
| **Lovable OJ 0.5.20 `--lazy`** | 193 MB | 25.13 ms (`113.2×`) | 39.71 ms (`47.4×`) | 64.85 ms (`72.9×`) | 152.21 ms (`15.7×`) | 54.51 ms (`6.6×`) | 36.8 MB (`3.2×`) |
| **Blood-Vite Native (`bg-warm`)** | **707 KB** | **3.20 ms (`888.1×`)** | **9.17 ms (`205.3×`)** | **12.37 ms (`382.0×`)** | **57.98 ms (`41.3×`)** | **38.50 ms (`9.4×`)** | **2.2 MB (`55.0×`)** |
| **Blood-Vite Native `--lazy`** | **707 KB** | **2.77 ms (`1,026.6×`)** | **11.85 ms (`158.9×`)** | **14.62 ms (`323.4×`)** | **46.81 ms (`51.2×`)** | **42.55 ms (`8.5×`)** | **2.1 MB (`55.5×`)** |

### Cloudflare Workers (`workerd 2025-11-09`)

| Server | Bundle | Cold Start | 25m Cold | 25m Total | 205m Cold | 205m Warm | Peak RSS |
|---|---:|---:|---:|---:|---:|---:|---:|
| **Vite 8.4.5** *(Node baseline — N/A in Workers)* | — | 111.86 ms (`1.0×`) | 36.22 ms (`1.0×`) | 148.08 ms (`1.0×`) | 68.21 ms (`1.0×`) | 12.24 ms (`1.0×`) | 123.5 MB (`1.0×`) |
| **Blood-Vite Worker (`workerd`)** | **40.8 KB gz** | **15.83 ms (`7.1×`)** | **4.93 ms (`7.3×`)** | **20.76 ms (`7.1×`)** | **11.75 ms (`5.8×`)** | **13.96 ms (`0.9×`)** | **53.1 MB (`2.3×`)** |

## Install

```sh
# Install directly (automatically installs `blood-vite-darwin-arm64` on Apple Silicon)
npm install -D blood-vite

# Or install as a zero-change drop-in alias for `vite`:
npm install -D vite@npm:blood-vite
```

## Usage

```sh
# CLI (drop-in for `vite`)
npx blood-vite
npx blood-vite --port 3000 --host
npx blood-vite --wasm   # force WebAssembly engine (automatic in WebContainer)
```

```ts
// Programmatic JS API (drop-in for `vite`)
import { createServer, defineConfig } from "blood-vite";

const server = await createServer({ root: process.cwd() });
await server.listen();
server.printUrls();
```

```ts
// Cloudflare Workers / Durable Objects live preview adapter (zero node:* imports)
import wasm from "blood-vite/wasm";
import { createWorkerDevServer } from "blood-vite/worker";

const devServer = createWorkerDevServer({ wasm, files: vfsMap, cdnUrl: "https://esm.sh/" });
export default { fetch: (req: Request) => devServer.fetch(req) };
```

## Features & Vite 8 Security Parity

- **Drop-in Vite CLI & JS API**: `createServer`, `defineConfig`, `resolveConfig`, `mergeConfig`, `loadEnv`, `PluginContainer`, `vite.config.ts` loading
- **Transforms & HMR**: TypeScript, JSX/TSX, CSS & CSS Modules (`*.module.css`), `?inline`/`?raw`/`?url`/`?direct`/`?import`, strict RFC 8259 JSON ES modules, `.env` & `import.meta.env`, `define`, `resolve.alias`, `import.meta.glob`, CJS-to-ESM interop, `public/`, `/@fs/`, SPA fallback, `server.proxy`, RFC 6455 WebSocket HMR (`/@vite/client` + error overlay)
- **Vite 8 Security Parity**: `server.fs.strict` / `fs.allow` / realpath symlink containment / `fs.deny`, localhost-only CORS (`defaultAllowedOrigins`) + `Vary: Origin`, `server.allowedHosts` DNS rebinding defense, CSWSH `?token=` WebSocket protection, HTTP/1.1 framing/smuggling defense, and origin-locked `server.proxy`

Source, benchmarks & tests: https://github.com/julionav/blood-vite
