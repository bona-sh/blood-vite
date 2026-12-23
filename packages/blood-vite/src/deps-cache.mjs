// Flat disk-cached `node_modules` dependency pre-cache (`.blood-vite/deps/`).
// Wraps CommonJS packages to ESM once and persists flat ready-to-serve ESM modules
// shared by BOTH the Blood WASM host and the Native Blood binary!

import fs from "node:fs";
import path from "node:path";
import { wrapCjsModuleIfNeeded } from "./plugins.mjs";

export function flatDepFilename(spec) {
  return spec.replace(/\//g, "__") + ".js";
}

export class DepsCache {
  constructor(root) {
    this.root = root;
    this.depsDir = path.join(root, ".blood-vite", "deps");
    this.existing = null;
    this.memCache = new Map();
  }

  _ensureLoaded() {
    if (this.existing !== null) return;
    this.existing = new Set();
    try {
      for (const name of fs.readdirSync(this.depsDir)) {
        this.existing.add(name);
      }
    } catch {}
  }

  getCachedUrl(spec) {
    this._ensureLoaded();
    const fname = flatDepFilename(spec);
    if (this.existing.has(fname)) {
      return `/.blood-vite/deps/${fname}`;
    }
    return null;
  }

  // Persists a resolved bare package entry into `.blood-vite/deps/<flat>.js`
  // if it's a self-contained single-file ESM or CJS module (skips packages with relative sub-imports
  // so relative imports keep resolving cleanly against their real directory).
  tryCacheSingleFileDep(spec, diskPath, resolvedUrl) {
    if (this.memCache.has(spec)) return this.memCache.get(spec);
    const existingUrl = this.getCachedUrl(spec);
    if (existingUrl) {
      this.memCache.set(spec, existingUrl);
      return existingUrl;
    }
    try {
      const raw = fs.readFileSync(diskPath, "utf8");
      // Only flatten if the entry has no relative `./` or `../` imports (otherwise keep original URL)
      if (/from\s+["']\.\.?\//.test(raw) || /require\(\s*["']\.\.?\//.test(raw)) {
        this.memCache.set(spec, resolvedUrl);
        return resolvedUrl;
      }
      const wrapped = wrapCjsModuleIfNeeded(raw, resolvedUrl);
      fs.mkdirSync(this.depsDir, { recursive: true });
      const fname = flatDepFilename(spec);
      fs.writeFileSync(path.join(this.depsDir, fname), wrapped);
      this.existing.add(fname);
      const cachedUrl = `/.blood-vite/deps/${fname}`;
      this.memCache.set(spec, cachedUrl);
      return cachedUrl;
    } catch {
      this.memCache.set(spec, resolvedUrl);
      return resolvedUrl;
    }
  }
}
