<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/hero-dark.png">
  <img src="assets/hero-light.png" width="1280" alt="blood-vite: the Vite dev server, rewritten in Blood. Experimental, work in progress.">
</picture>

<p>
  <a href="https://www.npmjs.com/package/blood-vite"><img src="https://img.shields.io/npm/v/blood-vite?color=c8102e&label=npm" alt="npm version"></a>
  <a href="https://github.com/julionav/blood-vite/actions/workflows/ci.yml"><img src="https://github.com/julionav/blood-vite/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-59636e" alt="MIT License"></a>
</p>

> [!CAUTION]
> **Experimental and a work in progress. Do not use this for real projects yet.**
> The stock `create-vite` templates for React, Vue, Svelte and vanilla TypeScript do not run on blood-vite today, and most real-world TypeScript does not compile. See [what doesn't work](#compatibility--limits).

**blood-vite** is a reimplementation of the JavaScript part of the **Vite dev server** in [Blood](https://github.com/anomalyco/blood). The goal is a drop-in `vite dev` that starts much faster and uses much less memory, while keeping the same native tools Vite already relies on (Oxc, Rolldown, Lightning CSS) for the heavy lifting.

It is not there yet: the current version still uses its own TypeScript/JSX scanner, which is being replaced by Oxc.

```sh
npm i -D blood-vite
npx blood-vite
```

It targets `vite dev` only — keep Vite installed for `vite build` and `vite preview` (running `blood-vite build` exits cleanly with code `1`).

---

## Where it runs

- **Native binary** on macOS arm64, through the optional `blood-vite-darwin-arm64` package, when the config has no custom JS plugins, proxy or WASM-only security options.
- **WebAssembly in Node** everywhere else. `--wasm` forces it.
- **Cloudflare Workers** through `blood-vite/worker`.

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

Zero `node:*` imports — plug in a `Map` or async `{ read, exists }` VFS (Durable Object SQLite, R2, or KV):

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

**Works today** (on simple code, see the limits below)
- `vite.config.ts` / `.js` / `.mjs`, `defineConfig`, `mergeConfig`, `resolveConfig`, `loadEnv`, `createServer`, `PluginContainer`
- TypeScript type stripping, JSX/TSX (auto-injects `React` import when missing), CSS HMR, CSS Modules (`*.module.css`), `?inline`, `?raw`, `?url`, `?direct`, `?import`, strict RFC 8259 JSON modules
- `.env` / `.env.local` / `.env.<mode>`, `import.meta.env`, HTML `%ENV%`, `define`, `resolve.alias`, `import.meta.glob`, CJS-to-ESM interop, `public/`, `/@fs/`, SPA fallback, `server.proxy`, Connect `middlewares.use`, `ssrLoadModule`, and RFC 6455 WebSocket HMR (`/@vite/client` + error overlay)
- Tested differentially against **Vite 8.4.5** across 16 parity checks on small fixtures (`test/vite-parity.test.mjs`)

**What doesn't work**
- **Most TypeScript:** types are stripped by a heuristic scanner, not a parser. Not supported: `enum`, `namespace`, `declare`, class member types and modifiers, parameter properties, non-null `!`, inline `import { type X }`, overloads, `satisfies` on object literals, multi-line union types, generic arrows. Of 224 source files from zod and TanStack Query/Router, 42 come out as valid JS (Vite: 224).
- **React:** `react` and `react-dom` are CommonJS packages that call `require`, which the CJS wrapper does not support, and `@vitejs/plugin-react` crashes on startup. JSX also mishandles HTML entities, multi-line text and namespaced attributes.
- **Vue, Svelte and other framework plugins:** `PluginContainer` covers only part of Vite's plugin API.

**Current limits**
- **Dev server only:** does not replace `vite build` or `vite preview` (use Vite for production bundling).
- **No React Fast Refresh.**
- **Native binary platform:** `blood-vite-darwin-arm64` is published on npm today; Linux and Windows use the bundled 93 KB WASM engine.
- **JS plugins & proxy:** configs with non-built-in JS plugins or `server.proxy` run on the Node + WASM host rather than the standalone native binary.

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
- **Model checking & fuzzing:** The HMR `ModuleGraph` is exhaustively checked against a state-machine model (`verify.spec` + `explore` + `conform`). Three coverage-guided VM fuzz targets exercise adversarial raw bytes, malformed TSX/URLs, and HTTP headers, and all 32 native tests pass under `--guard=underflow`, `--asan`, and `--ubsan`.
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
npm --prefix test/fixtures/basic install
node test/security.test.mjs
node test/vite-parity.test.mjs
node test/worker.test.mjs
node test/drop-in.test.mjs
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
├── wasm/                        # wasm32-unknown-unknown cdylib with binary span ABI (93 KB)
├── packages/
│   ├── blood-vite/              # Publishable npm package (0 npm deps; Node, WebContainer & Workers)
│   └── darwin-arm64/            # Optional native macOS arm64 binary package
└── test/                        # security, vite-parity, worker (workerd), and drop-in suites
```

</details>

---

## License

[MIT](LICENSE)
