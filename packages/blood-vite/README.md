# blood-vite

Drop-in replacement for the **Vite dev server** (the JavaScript layer), rewritten in [Blood](https://github.com/anomalyco/blood) for **Node.js** and **WebContainer**.

- **Zero npm dependencies** (ships an ~82 KB WebAssembly core that runs identically in Node.js and StackBlitz WebContainer, plus optional native binaries for ~2 ms startup and ~2 MB RSS)
- **Drop-in Vite CLI & JS API**: `createServer`, `defineConfig`, `resolveConfig`, `mergeConfig`, `loadEnv`, `PluginContainer`, `vite.config.ts` loading
- **Full dev server features**: TypeScript, JSX/TSX, CSS & CSS Modules (`*.module.css`), `?inline`/`?raw`/`?url`/`?direct`/`?import`, JSON ES modules, `.env` & `import.meta.env`, `define`, `resolve.alias`, `import.meta.glob`, CJS-to-ESM interop, `public/` static dir, `/@fs/`, SPA fallback, `server.proxy`, RFC 6455 WebSocket HMR (`/@vite/client` + Error Overlay)

## Install

```sh
# Install directly
npm install -D blood-vite

# Or install as a zero-change drop-in alias for `vite`!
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

## Optional Native Accelerator (macOS arm64)

```sh
npm install -D @blood-vite/darwin-arm64
```

When installed alongside `blood-vite`, the CLI automatically launches the native `kqueue` Blood binary (~2 ms cold start, ~2.4 MB RSS) whenever no JS plugins or HTTP proxy are configured.
