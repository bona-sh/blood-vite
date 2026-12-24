<img src="https://raw.githubusercontent.com/julionav/blood-vite/main/assets/hero-light.png" width="1280" alt="blood-vite: the Vite dev server, rewritten in Blood. Cold start 2.0 ms against 112 ms for Vite 8.4.5.">

**blood-vite** is an **experimental** reimplementation of the **Vite dev server** (the JavaScript layer), written in [Blood](https://github.com/anomalyco/blood). It serves TypeScript, JSX/TSX, CSS, CSS Modules, JSON, `.env`, and WebSocket HMR from a **731 KB native binary** (Apple Silicon) or a **93 KB WebAssembly module** (everywhere else), with **zero third-party npm dependencies**.

```sh
npm i -D blood-vite
npx blood-vite
```

> **Not a drop-in replacement yet:** the stock React, Vue, Svelte and vanilla TypeScript templates do not run, and most real-world TypeScript does not compile.

It targets `vite dev` only — keep Vite installed for `vite build` and `vite preview`.

## Where it runs

| Runtime | Artifact | Cold start | Vite 8.4.5 |
|---|---|---:|---:|
| **Native** (Apple Silicon) | 731 KB binary | **22 ms** via `npx` *(1.7 ms running the binary directly)* | 87 ms |
| **WebContainer** (in-browser) | 93 KB WASM, 0 deps | **109 ms** | 1,101 ms |
| **Cloudflare Workers** (`workerd`) | 41.8 KB gz (`blood-vite/worker`) | **15.8 ms** | *Doesn't run* |
| **Unkernel** (Linux 7.3.8 on WASM) | 707 KB Linux ELF | **3.2 ms** *(2.8 ms `--lazy`)* | 2,844 ms |

## Usage

```sh
# CLI
npx blood-vite
npx blood-vite --port 3000 --host
npx blood-vite --wasm   # force WebAssembly engine (automatic in WebContainer)
```

```ts
// Programmatic Vite-compatible JS API
import { createServer, defineConfig } from "blood-vite";

const server = await createServer({ root: process.cwd() });
await server.listen();
server.printUrls();
```

```ts
// Cloudflare Workers / Durable Objects (zero node:* imports)
import wasm from "blood-vite/wasm";
import { createWorkerDevServer } from "blood-vite/worker";

const devServer = createWorkerDevServer({ wasm, files: vfsMap, cdnUrl: "https://esm.sh/" });
export default { fetch: (req: Request) => devServer.fetch(req) };
```

Full benchmarks, Vite 8 security parity details, and verification docs: https://github.com/julionav/blood-vite
