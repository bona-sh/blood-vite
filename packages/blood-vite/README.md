<img src="https://raw.githubusercontent.com/julionav/blood-vite/main/assets/hero-light.png" width="1280" alt="blood-vite: Vite, moving to Blood one module at a time. Experimental, work in progress.">

> **Experimental and a work in progress. Do not use this for real projects yet.** It is an unofficial fork, not made or supported by the Vite team.

**blood-vite** is a drop-in fork of [Vite](https://github.com/vitejs/vite) 8.4.5 built with [Blood](https://github.com/anomalyco/blood). Supported dev projects (`vite` / `vite dev`) run directly on a native Blood binary (`blood-vite-<platform>-<arch>`) linking Rolldown, Oxc, `oxc_resolver`, and Lightning CSS — including React Fast Refresh, CSS Modules, JSON, `import.meta.glob`, Web Workers, `server.proxy`, and disk-cached Tailwind CSS v4 (`@tailwindcss/vite`). Unsupported features and commands (`vite build`, `vite preview`, `vite optimize`, other framework plugins, PostCSS/preprocessors, legacy decorators, SSR) hand over transparently to Vite 8.4.5 on Node (with Blood WASM modules for HMR propagation and import analysis).

Put it in the place of `vite`, so that plugins that import `vite` get the same copy:

```json
{
  "devDependencies": {
    "vite": "npm:blood-vite@8.4.501"
  }
}
```

A package that depends on Vite itself, as Astro and Nuxt do, may still get the real one. So that everything gets blood-vite, set the same value for `vite` under `overrides` (npm and Bun: in `package.json`, pnpm: in `pnpm-workspace.yaml`) or `resolutions` (Yarn). [More about that](https://github.com/julionav/blood-vite#install).

Config, plugins and commands stay the same, see [Vite's documentation](https://vite.dev). Set `BLOOD_VITE_ENGINE=node` to bypass the native dev server. To try it on a folder without installing it: `npx blood-vite`.

The version number is Vite's with two digits added. The `version` that plugins see is `8.4.5`.

Verified capabilities, caveats, benchmarks, and test suites: https://github.com/julionav/blood-vite

Report problems [there](https://github.com/julionav/blood-vite/issues), not to Vite. Licenses: [`LICENSE`](LICENSE), [`LICENSE-vite.md`](LICENSE-vite.md) and [`NOTICE.md`](NOTICE.md).
