// Flat disk-cached `node_modules` dependency pre-cache (`.blood-vite/deps/`).
// Wraps CommonJS packages to ESM once and persists flat ready-to-serve ESM modules
// shared by BOTH the Blood WASM host and the Native Blood binary!

import fs from "node:fs";
import path from "node:path";
import { wrapCjsModuleIfNeeded } from "./plugins.mjs";

const SAFE_SPEC_RE = /^(?:@[a-z0-9._-]+\/)?[a-z0-9._-]+(?:\/[a-zA-Z0-9._-]+)*$/;

export function isSafeDepSpec(spec) {
  if (!spec || typeof spec !== "string" || spec.length > 256) return false;
  if (spec.includes("..") || spec.includes("\\") || spec.includes("\0") || spec.includes(":")) return false;
  return SAFE_SPEC_RE.test(spec);
}

export function flatDepFilename(spec) {
  const safe = spec.replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 64);
  let h = 0xcbf29ce484222325n;
  for (let i = 0; i < spec.length; i++) {
    h ^= BigInt(spec.charCodeAt(i));
    h = (h * 0x100000001b3n) & 0xffffffffffffffffn;
  }
  return `${safe}_${h.toString(16).padStart(12, "0").slice(0, 12)}.js`;
}

export class DepsCache {
  constructor(root) {
    this.root = path.resolve(root);
    this.depsDir = path.join(this.root, ".blood-vite", "deps");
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
    if (!isSafeDepSpec(spec)) return null;
    this._ensureLoaded();
    const fname = flatDepFilename(spec);
    if (this.existing.has(fname)) {
      return `/.blood-vite/deps/${fname}`;
    }
    return null;
  }

  // Persists a resolved bare package entry into `.blood-vite/deps/<flat>.js`
  // ONLY if diskPath is strictly inside root/node_modules and is a self-contained single-file module.
  tryCacheSingleFileDep(spec, diskPath, resolvedUrl) {
    if (!isSafeDepSpec(spec) || !resolvedUrl.startsWith("/node_modules/")) {
      return resolvedUrl;
    }
    const rel = path.relative(path.join(this.root, "node_modules"), path.resolve(diskPath));
    if (rel === ".." || rel.startsWith(".." + path.sep) || path.isAbsolute(rel)) {
      return resolvedUrl;
    }
    if (this.memCache.has(spec)) return this.memCache.get(spec);
    const existingUrl = this.getCachedUrl(spec);
    if (existingUrl) {
      this.memCache.set(spec, existingUrl);
      return existingUrl;
    }
    try {
      const raw = fs.readFileSync(diskPath, "utf8");
      if (/from\s+["']\.\.?\//.test(raw) || /require\(\s*["']\.\.?\//.test(raw)) {
        this.memCache.set(spec, resolvedUrl);
        return resolvedUrl;
      }
      const wrapped = wrapCjsModuleIfNeeded(raw, resolvedUrl);
      fs.mkdirSync(this.depsDir, { recursive: true });
      const fname = flatDepFilename(spec);
      const dest = path.join(this.depsDir, fname);
      fs.writeFileSync(dest, wrapped, { mode: 0o644 });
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
