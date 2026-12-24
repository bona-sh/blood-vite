<img src="https://raw.githubusercontent.com/julionav/blood-vite/main/assets/hero-light.png" width="1280" alt="blood-vite: the Vite dev server, rewritten in Blood. Experimental, work in progress.">

> **Experimental and a work in progress. Do not use this for real projects yet.** The stock React, Vue, Svelte and vanilla TypeScript templates do not run, and most real-world TypeScript does not compile.

**blood-vite** is a reimplementation of the JavaScript part of the **Vite dev server** in [Blood](https://github.com/anomalyco/blood).

```sh
npm i -D blood-vite
npx blood-vite
```

It targets `vite dev` only — keep Vite installed for `vite build` and `vite preview`.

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

What works, what does not, and how it is tested: https://github.com/julionav/blood-vite
