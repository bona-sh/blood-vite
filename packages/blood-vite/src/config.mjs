// Vite-compatible configuration loader, .env loader, defineConfig, mergeConfig, resolveConfig.
// Hardened to match Vite 6/7/8 security defaults: server.fs.strict/allow/deny, server.allowedHosts,
// server.cors, strict envPrefix validation, content-hashed config cache, and secure temp files.

import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";

function randomHex(byteLen) {
  const arr = new Uint8Array(byteLen);
  globalThis.crypto.getRandomValues(arr);
  let s = "";
  for (let i = 0; i < arr.length; i++) s += arr[i].toString(16).padStart(2, "0");
  return s;
}

function hashConfigContent(configPath) {
  const bytes = fs.readFileSync(configPath);
  return createHash("sha256").update(bytes).digest("hex");
}

export const version = "0.1.2";

export const DEFAULT_FS_DENY = [
  ".env",
  ".env.*",
  "*.{crt,pem,key,p12,pfx,cer,der}",
  "**/.git/**",
  ".npmrc",
  ".yarnrc.yml",
];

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

export function resolveEnvPrefix(rawPrefix) {
  const list = rawPrefix === undefined ? ["VITE_"] : Array.isArray(rawPrefix) ? rawPrefix : [rawPrefix];
  if (list.includes("")) {
    throw new Error("envPrefix option contains value '', which could lead unexpected exposure of sensitive information.");
  }
  return list;
}

export function loadEnv(mode, envDir, prefixes = "VITE_") {
  if (!envDir) return {};
  const prefixList = Array.isArray(prefixes) ? prefixes : [prefixes];
  if (prefixList.length === 0) return {};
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
    if (prefixList.some((pre) => pre.length > 0 && k.startsWith(pre))) {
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

function isStringPairArray(arr) {
  return Array.isArray(arr) && arr.every((x) => Array.isArray(x) && x.length === 2 && typeof x[0] === "string" && typeof x[1] === "string");
}

function isStringArray(arr) {
  return Array.isArray(arr) && arr.every((x) => typeof x === "string" && x.length > 0);
}

// Content-hashed, schema-validated disk cache for static configs (`.blood-vite/config-cache.json`).
// Keyed by configPath + sha256(content) + mode + package version so edits/upgrades always invalidate cleanly.
export function readCachedConfigMeta(root, configPath, mode = "development") {
  if (!configPath) return null;
  try {
    const sha256 = hashConfigContent(configPath);
    const cacheFile = path.join(root, ".blood-vite", "config-cache.json");
    const cached = JSON.parse(fs.readFileSync(cacheFile, "utf8"));
    if (
      cached &&
      cached.version === 3 &&
      cached.pkgVersion === version &&
      cached.configPath === configPath &&
      cached.sha256 === sha256 &&
      cached.mode === mode &&
      typeof cached.port === "number" &&
      Number.isFinite(cached.port) &&
      typeof cached.strictPort === "boolean" &&
      typeof cached.base === "string" &&
      typeof cached.publicDir === "string" &&
      typeof cached.envPrefix === "string" &&
      typeof cached.hasPlugins === "boolean" &&
      typeof cached.hasProxy === "boolean" &&
      typeof cached.hasCustomSecurityConfig === "boolean" &&
      isStringPairArray(cached.aliases) &&
      isStringPairArray(cached.defines) &&
      isStringArray(cached.fsAllow) &&
      isStringArray(cached.allowedHosts) &&
      typeof cached.allowAllHosts === "boolean"
    ) {
      return cached;
    }
  } catch {}
  return null;
}

export function writeCachedConfigMeta(root, configPath, resolved) {
  if (!configPath) return;
  try {
    const sha256 = hashConfigContent(configPath);
    const dir = path.join(root, ".blood-vite");
    fs.mkdirSync(dir, { recursive: true });
    const gi = path.join(dir, ".gitignore");
    if (!fs.existsSync(gi)) fs.writeFileSync(gi, "*\n");

    const aliases = [];
    for (const a of resolved.resolve.alias || []) {
      if (typeof a.find === "string" && typeof a.replacement === "string") {
        aliases.push([a.find, a.replacement]);
      }
    }
    const defines = [];
    for (const [k, v] of Object.entries(resolved.define || {})) {
      if (k.length > 0) defines.push([k, typeof v === "string" ? v : JSON.stringify(v)]);
    }
    const nonNativePlugins = (resolved.plugins || []).filter(
      (p) => p && !NATIVE_HANDLED_PLUGINS.has(p.name)
    );
    const envPrefixes = Array.isArray(resolved.envPrefix) ? resolved.envPrefix : [resolved.envPrefix];
    const hasCustomHeaders = Object.keys(resolved.server.headers || {}).length > 0;
    const hasCustomCors = resolved.server.cors !== true;
    const hasCustomFsDeny = JSON.stringify(resolved.server.fs.deny) !== JSON.stringify(DEFAULT_FS_DENY);
    const hasNonStrictFs = resolved.server.fs.strict !== true;
    const hasCustomEnvDir = resolved.envDir === false || resolved.envDir !== resolved.root;
    const hasMultiEnvPrefix = envPrefixes.length !== 1;
    const hasCustomRoot = resolved.root !== path.resolve(root);
    const hasDisabledPublicDir = resolved.publicDir === false;
    const hasCustomSecurityConfig =
      hasCustomHeaders ||
      hasCustomCors ||
      hasCustomFsDeny ||
      hasNonStrictFs ||
      hasCustomEnvDir ||
      hasMultiEnvPrefix ||
      hasCustomRoot ||
      hasDisabledPublicDir;

    const meta = {
      version: 3,
      pkgVersion: version,
      configPath,
      sha256,
      port: resolved.server.port,
      strictPort: Boolean(resolved.server.strictPort),
      host: resolved.server.host,
      base: resolved.base,
      mode: resolved.mode,
      publicDir: resolved.publicDir ? path.relative(resolved.root, resolved.publicDir) || "public" : "public",
      envPrefix: envPrefixes.length === 1 ? envPrefixes[0] : "VITE_",
      fsAllow: resolved.server.fs.allow || [resolved.root],
      allowAllHosts: resolved.server.allowedHosts === true,
      allowedHosts: Array.isArray(resolved.server.allowedHosts) ? resolved.server.allowedHosts : [],
      aliases,
      defines,
      hasPlugins: nonNativePlugins.length > 0,
      hasProxy: Boolean(resolved.server.proxy),
      hasCustomSecurityConfig,
    };
    fs.writeFileSync(path.join(dir, "config-cache.json"), JSON.stringify(meta), { mode: 0o600 });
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
    const raw = fs.readFileSync(resolvedPath);
    let jsCode;
    if (bloodCore) {
      const { codeView } = bloodCore.stripAndScanTs(raw);
      jsCode = Buffer.from(codeView).toString("utf8");
    } else {
      jsCode = raw.toString("utf8");
    }
    const selfUrl = new URL("./index.mjs", import.meta.url).href;
    jsCode = jsCode.replace(/from\s+(['"])vite\1/g, `from "${selfUrl}"`);
    // Unpredictable exclusive temp file (wx, 0o600) beside config; denied by server.fs.deny
    const rand = randomHex(12);
    const tmpFile = path.join(path.dirname(resolvedPath), `.blood-vite-cfg-${process.pid}-${rand}.mjs`);
    fs.writeFileSync(tmpFile, jsCode, { flag: "wx", mode: 0o600 });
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

  let rawPlugins = (config.plugins || []).flat(Infinity).filter(Boolean);
  for (const plugin of rawPlugins) {
    if (typeof plugin.config === "function") {
      const res = await plugin.config(config, configEnv);
      if (res) config = mergeConfig(config, res);
    }
  }
  // Re-collect plugins after `plugin.config()` hooks so hook-added plugins are never missed
  rawPlugins = (config.plugins || []).flat(Infinity).filter(Boolean);

  const resolvedRoot = path.resolve(config.root || root);
  let base = config.base || "/";
  if (!base.startsWith("/")) base = "/" + base;
  if (!base.endsWith("/")) base = base + "/";

  const envDir = config.envDir === false ? false : config.envDir ? path.resolve(resolvedRoot, config.envDir) : resolvedRoot;
  const envPrefixList = resolveEnvPrefix(config.envPrefix);
  const envPrefix = config.envPrefix === undefined ? "VITE_" : config.envPrefix;
  const userEnv = loadEnv(mode, envDir, envPrefixList);
  const env = {
    BASE_URL: base,
    MODE: mode,
    DEV: mode !== "production",
    PROD: mode === "production",
    SSR: false,
    ...userEnv,
  };

  // Vite 6/7/8 server.fs defaults: strict=true, allow=[workspaceRoot], deny=DEFAULT_FS_DENY
  const userFs = config.server?.fs || {};
  const defaultWorkspaceRoot = searchForWorkspaceRoot(resolvedRoot);
  const fsAllow = Array.isArray(userFs.allow)
    ? userFs.allow.map((p) => path.resolve(resolvedRoot, p))
    : [defaultWorkspaceRoot];
  if (!fsAllow.includes(resolvedRoot)) fsAllow.push(resolvedRoot);
  const fsDeny = Array.isArray(userFs.deny) ? [...userFs.deny] : [...DEFAULT_FS_DENY];

  // Vite 6.0.9+ server.allowedHosts (default: localhost, *.localhost, IP literals only)
  const rawAllowedHosts = config.server?.allowedHosts;
  const allowedHosts =
    rawAllowedHosts === true
      ? true
      : Array.isArray(rawAllowedHosts)
        ? rawAllowedHosts.filter((h) => typeof h === "string")
        : [];

  // Reject empty define keys
  const rawDefine = config.define || {};
  const cleanDefine = {};
  for (const [k, v] of Object.entries(rawDefine)) {
    if (k.length > 0) cleanDefine[k] = v;
  }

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
    define: cleanDefine,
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
      allowedHosts,
      fs: {
        strict: userFs.strict ?? true,
        allow: fsAllow,
        deny: fsDeny,
      },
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
