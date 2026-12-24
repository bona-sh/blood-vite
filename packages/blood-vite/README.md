<img src="https://raw.githubusercontent.com/julionav/blood-vite/main/assets/hero-light.png" width="1280" alt="blood-vite: Vite, moving to Blood one module at a time. Experimental, work in progress.">

> **Experimental and a work in progress. Do not use this for real projects yet.** It is an unofficial fork, not made or supported by the Vite team.

**blood-vite** is the source of [Vite](https://github.com/vitejs/vite) 8.4.5 with parts of its JavaScript moved to [Blood](https://github.com/anomalyco/blood), compiled to WebAssembly. The native parts (Rolldown, Oxc, Lightning CSS) stay as they are. Under 1% of the JavaScript has moved so far, so expect it to behave like Vite 8.4.5, and not to be faster.

Put it in the place of `vite`, so that plugins that import `vite` get the same copy:

```json
{
  "devDependencies": {
    "vite": "npm:blood-vite@8.4.501"
  }
}
```

A package that depends on Vite itself, as Astro and Nuxt do, may still get the real one. So that everything gets blood-vite, set the same value for `vite` under `overrides` (npm and Bun: in `package.json`, pnpm: in `pnpm-workspace.yaml`) or `resolutions` (Yarn). [More about that](https://github.com/julionav/blood-vite#install).

Config, plugins and commands stay the same, see [Vite's documentation](https://vite.dev). To try it on a folder without installing it: `npx blood-vite`.

The version number is Vite's with two digits added. The `version` that plugins see is `8.4.5`.

What has moved, what is tested and how to work on it: https://github.com/julionav/blood-vite

Report problems [there](https://github.com/julionav/blood-vite/issues), not to Vite. Licenses: [`LICENSE`](LICENSE), [`LICENSE-vite.md`](LICENSE-vite.md) and [`NOTICE.md`](NOTICE.md).
