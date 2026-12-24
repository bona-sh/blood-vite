# blood-vite-worker

> **Old and limited.** This is the first blood-vite engine, written by hand before blood-vite became a patched Vite. It is **not Vite**: no plugins, no config file, no dependency bundling, no source maps, and it strips TypeScript and compiles JSX with its own small scanners, which do not cover the whole language. It is kept because it runs inside a Cloudflare Worker, where Vite cannot. For anything else use [`blood-vite`](../blood-vite).

It serves files from memory (a `Map`, an object or your own `read()`), rewrites bare imports to a CDN and does the transforms in a small WebAssembly module written in Blood.

```js
import wasm from "blood-vite-worker/wasm";
import { createWorkerDevServer } from "blood-vite-worker";

const server = createWorkerDevServer({
  wasm,
  files: new Map([
    ["/index.html", '<!doctype html><html><head></head><body><script type="module" src="/main.ts"></script></body></html>'],
    ["/main.ts", "const n: number = 1;\ndocument.body.append(String(n));\n"],
  ]),
  cdnUrl: "https://esm.sh/",
});

export default { fetch: (request) => server.fetch(request) };
```

All options are in [`types/worker.d.ts`](types/worker.d.ts). It used to be `blood-vite/worker` and `blood-vite/wasm`.

The Blood sources are in `core/` and `wasm/`. `node scripts/build.mjs --worker` rebuilds `dist/blood_vite.wasm`, `node test/worker.test.mjs` tests it in `workerd`.
