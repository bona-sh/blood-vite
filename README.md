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

**blood-vite** is the source of [Vite](https://github.com/vitejs/vite) 8.4.5 with parts of its JavaScript moved to [Blood](https://github.com/anomalyco/blood), compiled to WebAssembly. The goal is to move all the JavaScript that can move. The native parts of Vite (Rolldown, Oxc, Lightning CSS) stay as they are.

Most of it is still Vite's own JavaScript. Expect it to behave like Vite 8.4.5, and not to be faster.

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

Config, plugins and all commands (`vite`, `vite build`, `vite preview`, `vite optimize`) stay the same. To try it on a folder without installing it: `npx blood-vite@8.4.501`.

> Version 8.4.501 is **not on npm yet**. What is there (0.1.x) is an older, much more limited engine. Until then, [build it](#work-on-it), run `npm pack ./packages/blood-vite` and use `file:/path/to/blood-vite-8.4.501.tgz` for `npm:blood-vite@8.4.501` everywhere above.

It needs the Node versions Vite 8.4.5 needs (20.19+ or 22.12+). The version number is Vite's with two digits added, so 8.4.501 is the first build of 8.4.5, and it fits the peer range of plugins made for Vite 8. The `version` that plugins see is `8.4.5`.

## Status

| Module | Vite's JavaScript | Now |
|---|---:|---|
| HMR propagation, `server/hmr.ts` | 277 lines | Blood |
| Import analysis, `plugins/importAnalysis.ts` | 76 lines | reading and editing the source in Blood, resolving in JavaScript |
| All other modules in `src/node` | about 45,200 lines | JavaScript |

That is **353 of about 45,600 lines, under 1%**. They became 943 lines of Blood and 432 lines of TypeScript that call it.

What passes, compared with real Vite 8.4.5 on macOS arm64 with Node 22:

| Suite | Result |
|---|---|
| Vite's playground tests, dev server ([`test/conformance`](test/conformance)) | 1281 of 1281 that count |
| Vite's playground tests, production builds | 1009 of 1009 |
| Vite's unit tests, on our source | 1398 of 1398, plus 10 of ours |
| Modules served by both servers mean the same ([`test/transform`](test/transform)) | 737 of 737 |
| New `create-vite` projects in a browser, 7 templates ([`test/templates`](test/templates)) | 66 of 66 |
| Hostile requests get the same answer ([`test/security.test.mjs`](test/security.test.mjs)) | 14 of 14 |

Each suite checks that the package under test did the work, and those with a dev server that it used Blood. A production build uses no module that is in Blood yet, so that suite only shows that the rest still works. On Linux arm64 only the unit tests and the release check have been run, x86-64 has only been set up in CI, and Windows has not been tried.

When Blood fails, you get an error that says so. There is no JavaScript to fall back to.

## Work on it

You need Node 22.15 or newer, git, [Blood](https://github.com/anomalyco/blood) 0.0.19 and, for `blood test`, clang. The build downloads the compiler and linker for the wasm itself (550 MB unpacked), always the same ones, so that the same source gives the same bytes on every machine.

```sh
node scripts/build.mjs                # gets Vite's source, patches it, builds packages/blood-vite

blood check && blood test --skip-tag fuzz --guard
node test/unit.mjs                    # Vite's unit tests on our source
node test/conformance/run.mjs         # Vite's playgrounds, dev server
node test/conformance/build.mjs       # Vite's playgrounds, production builds
node test/transform/run.mjs
node test/templates/run.mjs
node test/security.test.mjs
node test/package.test.mjs            # install, overrides, exports, types, commands, errors
node test/scripts.test.mjs            # engine.mjs and release.mjs
```

Each file says at its top what it does and which options it has.

```
engine/upstream.json   the Vite release this is built from
engine/patches/        our changes to Vite's files, one patch per ported module
engine/src/            files we add, at the same path as in packages/vite/src
engine/blood/          the Blood code
engine/LICENSE-vite    Vite's license, for the parts of Vite in engine/
packages/blood-vite/   the package. What is built into it is not tracked
packages/blood-vite-worker/   the old, limited engine, for Cloudflare Workers
```

### Port the next module

1. `node scripts/build.mjs` makes a working copy of Vite's source in `.engine/vite`, with one commit per patch.
2. Write the Blood in `engine/blood/src` and its export in `abi.blood`. Call it from `engine/src/node/blood.ts`, and use that in the module, in `.engine/vite/packages/vite/src/node`.
3. Copy the JavaScript you replace to `engine/src/node/__tests__/bloodReference.ts`, and compare the two on generated input in `blood.spec.ts`.
4. `node scripts/build.mjs --fast`, `node test/unit.mjs` and `node test/conformance/run.mjs`.
5. `node scripts/engine.mjs save "Port ... to Blood"` writes your edits back to `engine/` as a new patch. Without a name it adds them to the patches that already touch those files. New files outside `packages/vite/src` go into a patch too.

Only positions and flags cross into Blood where possible, not text: JavaScript strings may hold text that is not valid Unicode, and it has to come out unchanged.

### Release

`node scripts/release.mjs stage` builds the package and stages it. Commit, merge to `main` and tag that commit with `v` and the version. The release workflow builds the source again, on Linux and on macOS, checks that the commit holds the same files byte for byte, `engine.wasm` included, runs all suites on it and asks the npm broker to publish. Then `node scripts/release.mjs unstage` and commit.

## License

[MIT](LICENSE). Vite is MIT licensed too, copyright VoidZero Inc. and Vite contributors: see [`engine/LICENSE-vite`](engine/LICENSE-vite) and [`NOTICE.md`](packages/blood-vite/NOTICE.md).
