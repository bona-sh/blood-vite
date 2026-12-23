// Vite-compatible configuration loader, .env loader, defineConfig, mergeConfig, resolveConfig.
// Zero npm dependencies — strips TypeScript from vite.config.ts using Blood WASM!

import fs from "node:fs";
import path from "node:path";

export const version = "0.1.0";

export function defineConfig(config) {
  return config;
}

export function normalizePath(id) {
  return path.posix.normalize(id.replace(/\\/g, "/"));
}

export function searchForWorkspaceRoot(current, root = current) {
  let dir = path.resolve(current);
  while (true) {
    if (
      fs.existsSync(path.join(dir, "pnpm-workspace.yaml")) ||
      fs.existsSync(path.join(dir, "lerna.json")) ||
      fs.existsSync(path.join(dir, "workspace.blood"))
    ) {
      return dir;
    }
    const pkgPath = path.join(dir, "package.json");
    if (fs.existsSync(pkgPath)) {
      try {
        const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8"));
        if (pkg.workspaces) return dir;
      } catch {}
    }
    const parent = path.dirname(dir);
    if (parent === dir) return path.resolve(root);
    dir = parent;
  }
}

export function createLogger(level = "info") {
  const levels = { silent: 0, error: 1, warn: 2, info: 3 };
  const thresh = levels[level] ?? 3;
  return {
    info(msg) { if (thresh >= 3) console.log(msg); },
    warn(msg) { if (thresh >= 2) console.warn(msg); },
    warnOnce(msg) { if (thresh >= 2) console.warn(msg); },
    error(msg) { if (thresh >= 1) console.error(msg); },
    clearScreen() {},
    hasErrorLogged() { return false; },
    hasWarned: false,
  };
}

function isObject(v) {
  return v !== null && typeof v === "object" && !Array.isArray(v) && !(v instanceof RegExp);
}

export function mergeConfig(defaults, overrides) {
  const merged = { ...defaults };
  for (const [k, v] of Object.entries(overrides || {})) {
    if (v === undefined) continue;
    const existing = merged[k];
    if (Array.isArray(existing) && Array.isArray(v)) {
      merged[k] = [...existing, ...v];
    } else if (isObject(existing) && isObject(v)) {
      merged[k] = mergeConfig(existing, v);
    } else {
      merged[k] = v;
    }
  }
  return merged;
}

export function parseDotenv(src) {
  const out = {};
  for (const rawLine of src.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const cleaned = line.startsWith("export ") ? line.slice(7).trim() : line;
    const eq = cleaned.indexOf("=");
    if (eq <= 0) continue;
    const key = cleaned.slice(0, eq).trim();
    let val = cleaned.slice(eq + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      const q = val[0];
      val = val.slice(1, -1);
      if (q === '"') val = val.replace(/\\n/g, "\n").replace(/\\r/g, "\r").replace(/\\t/g, "\t");
    } else {
      const hash = val.indexOf(" #");
      if (hash !== -1) val = val.slice(0, hash).trim();
    }
    out[key] = val;
  }
  return out;
}

export function loadEnv(mode, envDir, prefixes = "VITE_") {
  const prefixList = Array.isArray(prefixes) ? prefixes : [prefixes];
  const files = [
    ".env",
    ".env.local",
    `.env.${mode}`,
    `.env.${mode}.local`,
  ];
  const raw = {};
  for (const f of files) {
    const p = path.join(envDir, f);
    if (fs.existsSync(p) && fs.statSync(p).isFile()) {
      Object.assign(raw, parseDotenv(fs.readFileSync(p, "utf8")));
    }
  }
  const env = {};
  for (const [k, v] of Object.entries(raw)) {
    if (prefixList.some((pre) => pre === "" || k.startsWith(pre))) {
      env[k] = v;
    }
  }
  return env;
}

const CONFIG_FILES = [
  "vite.config.ts",
  "vite.config.mts",
  "vite.config.js",
  "vite.config.mjs",
  "vite.config.cjs",
];

// Disk-cached static config extraction (`.blood-vite/config-cache.json`)
// Keyed by config file path + mtimeMs + size so repeat boots skip Node/WASM config evaluation!
export function readCachedConfigMeta(root, configPath) {
  if (!configPath) return null;
  try {
    const st = fs.statSync(configPath);
    const cacheFile = path.join(root, ".blood-vite", "config-cache.json");
    const cached = JSON.parse(fs.readFileSync(cacheFile, "utf8"));
    if (
      cached &&
      cached.configPath === configPath &&
      cached.mtimeMs === st.mtimeMs &&
      cached.size === st.size
    ) {
      return cached;
    }
  } catch {}
  return null;
}

export function writeCachedConfigMeta(root, configPath, resolved) {
  if (!configPath) return;
  try {
    const st = fs.statSync(configPath);
    const dir = path.join(root, ".blood-vite");
    fs.mkdirSync(dir, { recursive: true });
    // Keep cache gitignored automatically
    const gi = path.join(dir, ".gitignore");
    if (!fs.existsSync(gi)) fs.writeFileSync(gi, "*\n");

    const aliases = [];
    for (const a of resolved.resolve.alias || []) {
      if (typeof a.find === "string") aliases.push([a.find, a.replacement]);
    }
    const defines = [];
    for (const [k, v] of Object.entries(resolved.define || {})) {
      defines.push([k, typeof v === "string" ? v : JSON.stringify(v)]);
    }
    const nonNativePlugins = (resolved.plugins || []).filter(
      (p) => p && !NATIVE_HANDLED_PLUGINS.has(p.name)
    );
    const meta = {
      configPath,
      mtimeMs: st.mtimeMs,
      size: st.size,
      port: resolved.server.port,
      strictPort: Boolean(resolved.server.strictPort),
      host: resolved.server.host,
      base: resolved.base,
      mode: resolved.mode,
      publicDir: resolved.publicDir ? path.relative(resolved.root, resolved.publicDir) || "public" : "public",
      envPrefix: typeof resolved.envPrefix === "string" ? resolved.envPrefix : "VITE_",
      aliases,
      defines,
      hasPlugins: nonNativePlugins.length > 0,
      hasProxy: Boolean(resolved.server.proxy),
    };
    fs.writeFileSync(path.join(dir, "config-cache.json"), JSON.stringify(meta));
  } catch {}
}

// Vite plugins whose JSX/TS transforms Blood already handles natively (skips slow Babel in dev!)
export const NATIVE_HANDLED_PLUGINS = new Set([
  "vite:react-babel",
  "vite:react-refresh",
  "vite:react-swc",
]);

export function findConfigFile(root, explicitPath) {
  if (explicitPath) {
    const p = path.resolve(root, explicitPath);
    return fs.existsSync(p) ? p : null;
  }
  for (const name of CONFIG_FILES) {
    const p = path.join(root, name);
    if (fs.existsSync(p)) return p;
  }
  return null;
}

export async function loadConfigFromFile(configEnv, configFile, configRoot = process.cwd(), bloodCore = null) {
  const resolvedPath = findConfigFile(configRoot, configFile);
  if (!resolvedPath) return null;

  let mod;
  const { pathToFileURL } = await import("node:url");
  if (resolvedPath.endsWith(".ts") || resolvedPath.endsWith(".mts")) {
    const os = await import("node:os");
    let raw = fs.readFileSync(resolvedPath);
    let jsCode;
    if (bloodCore) {
      const { codeView } = bloodCore.stripAndScanTs(raw);
      jsCode = Buffer.from(codeView).toString("utf8");
    } else {
      jsCode = raw.toString("utf8");
    }
    // Rewrite `from 'vite'` / `from "vite"` to blood-vite's own index module so user configs work even without official vite installed!
    const selfUrl = new URL("./index.mjs", import.meta.url).href;
    jsCode = jsCode.replace(/from\s+(['"])vite\1/g, `from "${selfUrl}"`);
    // Place temp file beside the config file so Node resolves relative imports and local node_modules!
    const tmpFile = path.join(path.dirname(resolvedPath), `.blood-vite-cfg-${process.pid}-${Date.now()}.mjs`);
    fs.writeFileSync(tmpFile, jsCode);
    try {
      mod = await import(pathToFileURL(tmpFile).href);
    } finally {
      try { fs.unlinkSync(tmpFile); } catch {}
    }
  } else {
    mod = await import(pathToFileURL(resolvedPath).href);
  }

  let config = mod.default ?? mod;
  if (typeof config === "function") {
    config = await config(configEnv);
  }
  return { path: resolvedPath, config: config || {}, dependencies: [resolvedPath] };
}

export function normalizeAliases(alias) {
  if (!alias) return [];
  if (Array.isArray(alias)) {
    return alias.map((a) => ({ find: a.find, replacement: a.replacement }));
  }
  return Object.entries(alias).map(([find, replacement]) => ({ find, replacement }));
}

export async function resolveConfig(inlineConfig = {}, command = "serve", defaultMode = "development", bloodCore = null) {
  let config = { ...inlineConfig };
  const mode = inlineConfig.mode || defaultMode;
  const configEnv = { command, mode, isSsrBuild: false, isPreview: false };
  const root = path.resolve(inlineConfig.root || process.cwd());

  let configFilePath = undefined;
  if (inlineConfig.configFile !== false) {
    const loaded = await loadConfigFromFile(configEnv, inlineConfig.configFile, root, bloodCore);
    if (loaded) {
      config = mergeConfig(loaded.config, inlineConfig);
      configFilePath = loaded.path;
    }
  }

  const rawPlugins = (config.plugins || []).flat(Infinity).filter(Boolean);
  for (const plugin of rawPlugins) {
    if (typeof plugin.config === "function") {
      const res = await plugin.config(config, configEnv);
      if (res) config = mergeConfig(config, res);
    }
  }

  const resolvedRoot = path.resolve(config.root || root);
  let base = config.base || "/";
  if (!base.startsWith("/")) base = "/" + base;
  if (!base.endsWith("/")) base = base + "/";

  const envDir = config.envDir ? path.resolve(resolvedRoot, config.envDir) : resolvedRoot;
  const envPrefix = config.envPrefix ?? "VITE_";
  const userEnv = loadEnv(mode, envDir, envPrefix);
  const env = {
    BASE_URL: base,
    MODE: mode,
    DEV: mode !== "production",
    PROD: mode === "production",
    SSR: false,
    ...userEnv,
  };

  const resolved = {
    configFile: configFilePath,
    root: resolvedRoot,
    base,
    mode,
    command,
    publicDir: config.publicDir === false ? false : path.resolve(resolvedRoot, config.publicDir || "public"),
    cacheDir: path.resolve(resolvedRoot, config.cacheDir || "node_modules/.vite"),
    envDir,
    envPrefix,
    env,
    define: config.define || {},
    plugins: rawPlugins,
    resolve: {
      alias: normalizeAliases(config.resolve?.alias),
      extensions: config.resolve?.extensions || [".mjs", ".js", ".mts", ".ts", ".jsx", ".tsx", ".json"],
    },
    server: {
      host: config.server?.host ?? "127.0.0.1",
      port: config.server?.port ?? 5173,
      strictPort: Boolean(config.server?.strictPort),
      cors: config.server?.cors ?? true,
      headers: config.server?.headers || {},
      proxy: config.server?.proxy || null,
      open: config.server?.open ?? false,
      hmr: config.server?.hmr ?? true,
    },
    logLevel: config.logLevel || "info",
    logger: createLogger(config.logLevel || "info"),
  };

  for (const plugin of rawPlugins) {
    if (typeof plugin.configResolved === "function") {
      await plugin.configResolved(resolved);
    }
  }

  return resolved;
}
