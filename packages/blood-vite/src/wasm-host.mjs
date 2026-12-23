// Ultra-fast drop-in Vite Dev Server host backed by Blood WASM (blood_vite.wasm).
// Targets Node.js & StackBlitz WebContainer with ZERO npm dependencies!
// Supports: TS/TSX/JS/JSX, CSS & CSS Modules, JSON, assets, ?raw/?url/?inline/?direct/?import,
// .env & import.meta.env, define, resolve.alias, publicDir, /@fs/, /@id/, SPA fallback,
// import.meta.glob, CJS-to-ESM interop, server.proxy, Vite PluginContainer, Connect middlewares,
// RFC 6455 WebSocket HMR + fs.watch, and full ViteDevServer JS API (`createServer`).

import net from "node:net";
import fs from "node:fs";
import path from "node:path";
import { resolveConfig, version } from "./config.mjs";
import { PluginContainer, expandImportMetaGlob, wrapCjsModuleIfNeeded } from "./plugins.mjs";
import { DepsCache } from "./deps-cache.mjs";

const WASM_PATH = new URL("../dist/blood_vite.wasm", import.meta.url);
const decoder = new TextDecoder();

let cachedModule = null;

export function loadBloodCoreSync(wasmPath = WASM_PATH) {
  if (!cachedModule) {
    cachedModule = new WebAssembly.Module(fs.readFileSync(wasmPath));
  }
  const instance = new WebAssembly.Instance(cachedModule, {});
  const e = instance.exports;

  // Compact initial WASM scratch buffers — zero memory.grow at startup, grows lazily for large files!
  let inCap = 32 * 1024;
  let inPtr = e.blood_alloc(inCap, 16) >>> 0;
  let auxCap = 2048;
  let auxPtr = e.blood_alloc(auxCap, 16) >>> 0;
  let outCap = 64 * 1024;
  let outPtr = e.blood_alloc(outCap, 16) >>> 0;
  let spanCap = 4096;
  let spanPtr = e.blood_alloc(spanCap, 16) >>> 0;

  let memU8 = new Uint8Array(e.memory.buffer);
  let memU32 = new Uint32Array(e.memory.buffer);

  function refreshViews() {
    if (memU8.buffer !== e.memory.buffer) {
      memU8 = new Uint8Array(e.memory.buffer);
      memU32 = new Uint32Array(e.memory.buffer);
    }
  }

  function ensureIn(len) {
    if (len <= inCap) return;
    e.blood_free(inPtr, inCap, 16);
    inCap = Math.max(len, inCap * 2);
    inPtr = e.blood_alloc(inCap, 16) >>> 0;
    refreshViews();
  }

  function ensureOut(len) {
    if (len <= outCap) return;
    e.blood_free(outPtr, outCap, 16);
    outCap = Math.max(len, outCap * 2);
    outPtr = e.blood_alloc(outCap, 16) >>> 0;
    refreshViews();
  }

  function writeInBuf(buf) {
    ensureIn(buf.length);
    memU8.set(buf, inPtr);
    return buf.length;
  }

  function writeAuxStr(str) {
    const buf = Buffer.from(str);
    if (buf.length > auxCap) {
      e.blood_free(auxPtr, auxCap, 16);
      auxCap = buf.length * 2;
      auxPtr = e.blood_alloc(auxCap, 16) >>> 0;
      refreshViews();
    }
    memU8.set(buf, auxPtr);
    return buf.length;
  }

  return {
    version: () => e.bv_version(),

    viteClientBytes: () => {
      const n = e.bv_vite_client(outPtr, outCap);
      refreshViews();
      return Buffer.from(memU8.subarray(outPtr, outPtr + n));
    },

    transformHtmlBytes: (rawBuf) => {
      const inLen = writeInBuf(rawBuf);
      ensureOut(inLen + 256);
      const n = e.bv_transform_html(inPtr, inLen, outPtr, outCap);
      refreshViews();
      return Buffer.from(memU8.subarray(outPtr, outPtr + n));
    },

    transformCssBytes: (urlStr, rawBuf) => {
      const auxLen = writeAuxStr(urlStr);
      const inLen = writeInBuf(rawBuf);
      ensureOut(inLen * 2 + auxLen + 512);
      const n = e.bv_transform_css(auxPtr, auxLen, inPtr, inLen, outPtr, outCap);
      refreshViews();
      return Buffer.from(memU8.subarray(outPtr, outPtr + n));
    },

    transformCssModuleBytes: (urlStr, rawBuf) => {
      const auxLen = writeAuxStr(urlStr);
      const inLen = writeInBuf(rawBuf);
      ensureOut(inLen * 3 + auxLen + 1024);
      const n = e.bv_transform_css_module(auxPtr, auxLen, inPtr, inLen, outPtr, outCap);
      refreshViews();
      return Buffer.from(memU8.subarray(outPtr, outPtr + n));
    },

    transformCssInlineBytes: (rawBuf) => {
      const inLen = writeInBuf(rawBuf);
      ensureOut(inLen * 2 + 64);
      const n = e.bv_transform_css_inline(inPtr, inLen, outPtr, outCap);
      refreshViews();
      return Buffer.from(memU8.subarray(outPtr, outPtr + n));
    },

    transformJsonBytes: (rawBuf) => {
      const inLen = writeInBuf(rawBuf);
      ensureOut(inLen + 64);
      const n = e.bv_transform_json(inPtr, inLen, outPtr, outCap);
      refreshViews();
      return Buffer.from(memU8.subarray(outPtr, outPtr + n));
    },

    transformJsxBytes: (rawBuf) => {
      const inLen = writeInBuf(rawBuf);
      ensureOut(inLen * 3 + 512);
      const n = e.bv_transform_jsx(inPtr, inLen, outPtr, outCap);
      refreshViews();
      return Buffer.from(memU8.subarray(outPtr, outPtr + n));
    },

    stripAndScanTs: (rawBuf) => {
      const inLen = writeInBuf(rawBuf);
      ensureOut(inLen + 256);
      const packed = e.bv_strip_and_scan_ts(inPtr, inLen, outPtr, outCap, spanPtr, spanCap);
      refreshViews();
      const codeLen = Number(packed >> 32n);
      const spanCount = Number(packed & 0xffffffffn);
      return {
        codeView: memU8.subarray(outPtr, outPtr + codeLen),
        spanCount,
        spansU32: memU32,
        spanU32Base: spanPtr >>> 2,
      };
    },

    transformTsxAndScan: (rawBuf) => {
      const inLen = writeInBuf(rawBuf);
      ensureOut(inLen * 3 + 512);
      const packed = e.bv_transform_tsx(inPtr, inLen, outPtr, outCap, spanPtr, spanCap);
      refreshViews();
      const codeLen = Number(packed >> 32n);
      const spanCount = Number(packed & 0xffffffffn);
      return {
        codeView: memU8.subarray(outPtr, outPtr + codeLen),
        spanCount,
        spansU32: memU32,
        spanU32Base: spanPtr >>> 2,
      };
    },

    scanImportsBin: (rawBuf) => {
      const inLen = writeInBuf(rawBuf);
      const spanCount = e.bv_scan_imports_bin(inPtr, inLen, spanPtr, spanCap);
      refreshViews();
      return {
        codeView: rawBuf,
        spanCount,
        spansU32: memU32,
        spanU32Base: spanPtr >>> 2,
      };
    },

    resolvePkgEntry: (pkgBuf, subpath) => {
      const inLen = writeInBuf(pkgBuf);
      const auxLen = writeAuxStr(subpath);
      const n = e.bv_resolve_pkg_entry(inPtr, inLen, auxPtr, auxLen, outPtr, outCap);
      refreshViews();
      return decoder.decode(memU8.subarray(outPtr, outPtr + n));
    },

    contentType: (urlPath) => {
      const auxLen = writeAuxStr(urlPath);
      const n = e.bv_content_type(auxPtr, auxLen, outPtr, outCap);
      refreshViews();
      return decoder.decode(memU8.subarray(outPtr, outPtr + n));
    },
  };
}

function buildWireResponse(status, contentType, bodyBuf, extraHeaders = "") {
  const hdr = `HTTP/1.1 ${status}\r\nContent-Type: ${contentType}\r\nContent-Length: ${bodyBuf.length}\r\nCache-Control: no-cache\r\nAccess-Control-Allow-Origin: *\r\n${extraHeaders}Connection: keep-alive\r\n\r\n`;
  const hdrLen = Buffer.byteLength(hdr);
  const out = Buffer.allocUnsafe(hdrLen + bodyBuf.length);
  out.write(hdr, 0, hdrLen, "latin1");
  bodyBuf.copy(out, hdrLen);
  return out;
}

const NOT_FOUND_WIRE = buildWireResponse("404 Not Found", "text/plain; charset=utf-8", Buffer.from("Not Found"));
const BAD_REQ_WIRE = buildWireResponse("400 Bad Request", "text/plain; charset=utf-8", Buffer.from("Bad Request"));

const ASSET_EXT_RE = /\.(svg|png|jpe?g|webp|gif|ico|woff2?|ttf|mp4|webm|mp3|wav|pdf)$/i;

function isBare(spec) {
  return spec && !spec.startsWith("/") && !spec.startsWith("./") && !spec.startsWith("../")
    && !spec.startsWith("http://") && !spec.startsWith("https://") && !spec.startsWith("data:")
    && !spec.startsWith("/@");
}

function parseBare(spec) {
  if (spec.startsWith("@")) {
    const parts = spec.split("/");
    return { pkg: `${parts[0]}/${parts[1]}`, subpath: parts.slice(2).join("/") };
  }
  const idx = spec.indexOf("/");
  if (idx === -1) return { pkg: spec, subpath: "" };
  return { pkg: spec.slice(0, idx), subpath: spec.slice(idx + 1) };
}

function encodeWsTextFrame(text) {
  const payload = Buffer.from(text, "utf8");
  const len = payload.length;
  if (len < 126) return Buffer.concat([Buffer.from([0x81, len]), payload]);
  const header = Buffer.alloc(4);
  header[0] = 0x81;
  header[1] = 126;
  header.writeUInt16BE(len, 2);
  return Buffer.concat([header, payload]);
}

function applyJsDefines(code, defineMap) {
  const entries = Object.entries(defineMap).map(([k, v]) => [k, typeof v === "string" ? v : JSON.stringify(v)]);
  if (entries.length === 0) return code;
  const n = code.length;
  let out = "";
  let runStart = 0;
  let i = 0;
  const isId = (c) => (c >= 97 && c <= 122) || (c >= 65 && c <= 90) || (c >= 48 && c <= 57) || c === 95 || c === 36;
  while (i < n) {
    const ch = code[i];
    if (ch === '"' || ch === "'" || ch === "`") {
      i++;
      while (i < n) {
        if (code[i] === "\\") { i += 2; continue; }
        if (code[i] === ch) { i++; break; }
        i++;
      }
      continue;
    }
    if (ch === "/" && i + 1 < n) {
      if (code[i + 1] === "/") { i += 2; while (i < n && code[i] !== "\n") i++; continue; }
      if (code[i + 1] === "*") { i += 2; while (i + 1 < n && !(code[i] === "*" && code[i + 1] === "/")) i++; i += 2; continue; }
    }
    const prevIsId = i > 0 && (isId(code.charCodeAt(i - 1)) || code[i - 1] === ".");
    if (!prevIsId) {
      let matched = false;
      for (const [k, rep] of entries) {
        if (code.startsWith(k, i)) {
          const end = i + k.length;
          if (end >= n || !isId(code.charCodeAt(end))) {
            out += code.slice(runStart, i) + rep;
            i = end;
            runStart = end;
            matched = true;
            break;
          }
        }
      }
      if (matched) continue;
    }
    i++;
  }
  return runStart === 0 ? code : out + code.slice(runStart);
}

function replaceHtmlEnv(html, env) {
  return html.replace(/%([A-Z0-9_]+)%/g, (m, key) => (key in env ? String(env[key]) : m));
}

// Drop-in Vite `createServer(inlineConfig)` returning a ViteDevServer object!
export async function createServer(inlineConfig = {}) {
  const t0 = performance.now();
  const core = loadBloodCoreSync();
  const config = await resolveConfig(inlineConfig, "serve", inlineConfig.mode || "development", core);
  const absRoot = config.root;
  const plugins = new PluginContainer(config.plugins);
  const hasDefines = Object.keys(config.define).length > 0;
  const hasAliases = config.resolve.alias.length > 0;
  const envPreamble = `import.meta.env = ${JSON.stringify(config.env)};\n`;
  const extraHeadersStr = Object.entries(config.server.headers || {})
    .map(([k, v]) => `${k}: ${v}\r\n`)
    .join("");

  const wireCache = new Map();
  const dirCache = new Map();
  const pkgCache = new Map();
  const depsCache = new DepsCache(absRoot);
  const wsClients = new Set();
  const wsListeners = new Map();
  const watcherListeners = new Map();
  const middlewares = [];
  let clientWire = null;
  let boundPort = config.server.port;

  // Vite-compatible ModuleGraph
  const urlToNode = new Map();
  const fileToNodes = new Map();
  const moduleGraph = {
    urlToModuleMap: urlToNode,
    fileToModulesMap: fileToNodes,
    getModuleByUrl(url) { return urlToNode.get(url); },
    getModuleById(id) { return urlToNode.get(id); },
    getModulesByFile(file) { return fileToNodes.get(file); },
    ensureEntryFromUrl(url, file) {
      let node = urlToNode.get(url);
      if (!node) {
        node = { url, id: file, file, importers: new Set(), importedModules: new Set(), lastHMRTimestamp: 0 };
        urlToNode.set(url, node);
        if (file) {
          let set = fileToNodes.get(file);
          if (!set) { set = new Set(); fileToNodes.set(file, set); }
          set.add(node);
        }
      }
      return node;
    },
    invalidateModule(mod) {
      if (!mod) return;
      mod.lastHMRTimestamp = Date.now();
      wireCache.delete(mod.url);
    },
    invalidateAll() {
      wireCache.clear();
    },
  };

  // Vite-compatible WebSocket server facade
  const ws = {
    clients: wsClients,
    send(payload) {
      const text = typeof payload === "string" ? payload : JSON.stringify(payload);
      const frame = encodeWsTextFrame(text);
      for (const s of wsClients) {
        try { s.write(frame); } catch {}
      }
    },
    on(event, cb) {
      let set = wsListeners.get(event);
      if (!set) { set = new Set(); wsListeners.set(event, set); }
      set.add(cb);
    },
    off(event, cb) {
      wsListeners.get(event)?.delete(cb);
    },
  };

  // Chokidar-compatible watcher facade
  const watcher = {
    on(event, cb) {
      let set = watcherListeners.get(event);
      if (!set) { set = new Set(); watcherListeners.set(event, set); }
      set.add(cb);
      return watcher;
    },
    off(event, cb) {
      watcherListeners.get(event)?.delete(cb);
      return watcher;
    },
    add() { return watcher; },
    close() { if (fsWatcher) fsWatcher.close(); },
  };

  function emitWatch(event, file) {
    const cbs = watcherListeners.get(event);
    if (cbs) for (const cb of cbs) cb(file);
  }

  function urlFileExists(urlPath) {
    const dirUrl = path.posix.dirname(urlPath);
    const leaf = path.posix.basename(urlPath);
    let set = dirCache.get(dirUrl);
    if (!set) {
      set = new Set();
      const diskDir = dirUrl === "/" ? absRoot : path.join(absRoot, dirUrl.slice(1));
      try {
        for (const name of fs.readdirSync(diskDir)) set.add(name);
      } catch {}
      dirCache.set(dirUrl, set);
    }
    return set.has(leaf);
  }

  function applyAliases(spec) {
    for (const { find, replacement } of config.resolve.alias) {
      if (typeof find === "string") {
        if (spec === find) return replacement;
        if (spec.startsWith(find) && find.endsWith("/")) return replacement + spec.slice(find.length);
        if (spec.startsWith(find + "/")) return replacement + spec.slice(find.length);
      } else if (find instanceof RegExp && find.test(spec)) {
        return spec.replace(find, replacement);
      }
    }
    return spec;
  }

  function findNodeModulePkg(pkg) {
    let dir = absRoot;
    while (true) {
      const candidate = path.join(dir, "node_modules", pkg);
      if (fs.existsSync(candidate)) return candidate;
      const parent = path.dirname(dir);
      if (parent === dir) return null;
      dir = parent;
    }
  }

  function resolveSpecifierSync(importerUrl, rawSpec) {
    const spec = hasAliases ? applyAliases(rawSpec) : rawSpec;
    if (spec.startsWith("http://") || spec.startsWith("https://") || spec.startsWith("/@") || spec.startsWith("data:")) {
      return spec;
    }
    if (isBare(spec)) {
      const hit = pkgCache.get(spec);
      if (hit) return hit;
      const flatHit = depsCache.getCachedUrl(spec);
      if (flatHit) {
        pkgCache.set(spec, flatHit);
        return flatHit;
      }
      const { pkg, subpath } = parseBare(spec);
      const pkgDir = findNodeModulePkg(pkg);
      let entry = subpath || "index.js";
      if (pkgDir) {
        const pkgJsonPath = path.join(pkgDir, "package.json");
        try {
          entry = core.resolvePkgEntry(fs.readFileSync(pkgJsonPath), subpath);
        } catch {}
        const fullTarget = path.join(pkgDir, entry);
        const relToRoot = path.relative(absRoot, fullTarget).replace(/\\/g, "/");
        const rawUrl = relToRoot.startsWith("..")
          ? `/@fs/${fullTarget.replace(/\\/g, "/")}`
          : path.posix.normalize("/" + relToRoot);
        const finalUrl = depsCache.tryCacheSingleFileDep(spec, fullTarget, rawUrl);
        pkgCache.set(spec, finalUrl);
        return finalUrl;
      }
      const fallback = path.posix.normalize(`/node_modules/${pkg}/${entry}`);
      pkgCache.set(spec, fallback);
      return fallback;
    }

    // Handle absolute filesystem alias target (e.g. `@ -> path.resolve(__dirname, 'src')`)
    let base;
    if (path.isAbsolute(spec) && spec.startsWith(absRoot)) {
      base = path.posix.normalize("/" + path.relative(absRoot, spec).replace(/\\/g, "/"));
    } else if (spec.startsWith("/")) {
      base = path.posix.normalize(spec);
    } else {
      base = path.posix.normalize(path.posix.join(path.posix.dirname(importerUrl), spec));
    }

    if (ASSET_EXT_RE.test(base) && !base.includes("?")) {
      return `${base}?import`;
    }
    if (urlFileExists(base)) return base;
    if (urlFileExists(base + ".ts")) return base + ".ts";
    if (urlFileExists(base + ".tsx")) return base + ".tsx";
    if (urlFileExists(base + ".js")) return base + ".js";
    if (urlFileExists(base + ".jsx")) return base + ".jsx";
    if (urlFileExists(base + ".mjs")) return base + ".mjs";
    if (urlFileExists(base + "/index.ts")) return base + "/index.ts";
    if (urlFileExists(base + "/index.tsx")) return base + "/index.tsx";
    if (urlFileExists(base + "/index.js")) return base + "/index.js";
    return base;
  }

  function stripBase(urlPath) {
    if (config.base.length > 1 && urlPath.startsWith(config.base)) {
      return urlPath.slice(config.base.length - 1) || "/";
    }
    return urlPath;
  }

  function diskPathForUrl(clean) {
    if (clean.startsWith("/@fs/")) return clean.slice(4);
    return path.join(absRoot, clean.slice(1));
  }

  async function transformIndexHtml(url, html) {
    let out = replaceHtmlEnv(html, config.env);
    if (plugins.hasTransformIndexHtml) {
      out = await plugins.transformIndexHtml(out, { path: url, filename: path.join(absRoot, "index.html"), server: viteServer });
    }
    return core.transformHtmlBytes(Buffer.from(out, "utf8")).toString("utf8");
  }

  function handleRequestSync(rawUrl, acceptsHtml) {
    const qIdx = rawUrl.indexOf("?");
    const rawPath = qIdx >= 0 ? rawUrl.slice(0, qIdx) : rawUrl;
    const urlPath = stripBase(rawPath);
    const query = qIdx >= 0 ? rawUrl.slice(qIdx + 1) : "";

    if (urlPath === "/@vite/client") {
      if (!clientWire) {
        clientWire = buildWireResponse("200 OK", "text/javascript; charset=utf-8", core.viteClientBytes(), extraHeadersStr);
      }
      return clientWire;
    }

    if (urlPath === "/@vite/env") {
      const defEntries = Object.entries(config.define)
        .map(([k, v]) => `${JSON.stringify(k)}: ${typeof v === "string" ? v : JSON.stringify(v)}`)
        .join(", ");
      const envJs = `const context = typeof globalThis !== "undefined" ? globalThis : window;\nconst defines = {${defEntries}};\nObject.keys(defines).forEach((key) => {\n  const segments = key.split(".");\n  let target = context;\n  for (let i = 0; i < segments.length; i++) {\n    const seg = segments[i];\n    if (i === segments.length - 1) target[seg] = defines[key];\n    else target = target[seg] || (target[seg] = {});\n  }\n});\n`;
      return buildWireResponse("200 OK", "text/javascript; charset=utf-8", Buffer.from(envJs, "utf8"), extraHeadersStr);
    }

    const clean = urlPath === "/" ? "/" : path.posix.normalize(urlPath);
    if (!query) {
      const cached = wireCache.get(clean);
      if (cached) return cached;
    }

    if (clean === "/" || clean === "/index.html") {
      const htmlPath = path.join(absRoot, "index.html");
      let raw;
      try { raw = fs.readFileSync(htmlPath); } catch { return NOT_FOUND_WIRE; }
      const withEnv = Object.keys(config.env).length > 5
        ? Buffer.from(replaceHtmlEnv(raw.toString("utf8"), config.env))
        : raw;
      const wire = buildWireResponse("200 OK", "text/html; charset=utf-8", core.transformHtmlBytes(withEnv), extraHeadersStr);
      wireCache.set(clean, wire);
      return wire;
    }

    const isRaw = query === "raw" || query.startsWith("raw&") || query.includes("&raw");
    const isUrl = query === "url" || query.startsWith("url&") || query.includes("&url");
    const isDirect = query === "direct" || query.startsWith("direct&") || query.includes("&direct");
    const isInline = query === "inline" || query.startsWith("inline&") || query.includes("&inline");
    const isImport = query === "import" || query.startsWith("import&") || query.includes("&import");

    if (isUrl || (isImport && ASSET_EXT_RE.test(clean))) {
      return buildWireResponse("200 OK", "text/javascript; charset=utf-8", Buffer.from(`export default ${JSON.stringify(clean)};\n`), extraHeadersStr);
    }

    const diskPath = diskPathForUrl(clean);
    let raw;
    try {
      raw = fs.readFileSync(diskPath);
    } catch {
      // Try publicDir
      if (config.publicDir) {
        const pubPath = path.join(config.publicDir, clean.slice(1));
        try {
          const pubRaw = fs.readFileSync(pubPath);
          return buildWireResponse("200 OK", core.contentType(clean), pubRaw, extraHeadersStr);
        } catch {}
      }
      // SPA fallback for HTML navigation routes
      if (acceptsHtml && !path.posix.basename(clean).includes(".")) {
        const htmlPath = path.join(absRoot, "index.html");
        try {
          const h = fs.readFileSync(htmlPath);
          return buildWireResponse("200 OK", "text/html; charset=utf-8", core.transformHtmlBytes(h), extraHeadersStr);
        } catch {}
      }
      return NOT_FOUND_WIRE;
    }

    if (isRaw) {
      return buildWireResponse("200 OK", "text/javascript; charset=utf-8", Buffer.from(`export default ${JSON.stringify(raw.toString("utf8"))};\n`), extraHeadersStr);
    }

    // CSS & CSS Modules
    if (clean.endsWith(".css") && !isDirect) {
      let body;
      if (isInline) body = core.transformCssInlineBytes(raw);
      else if (clean.endsWith(".module.css")) body = core.transformCssModuleBytes(clean, raw);
      else body = core.transformCssBytes(clean, raw);
      moduleGraph.ensureEntryFromUrl(clean, diskPath);
      const wire = buildWireResponse("200 OK", "text/javascript; charset=utf-8", body, extraHeadersStr);
      if (!query) wireCache.set(clean, wire);
      return wire;
    }

    // JSON -> ES module
    if (clean.endsWith(".json") && !isDirect) {
      const wire = buildWireResponse("200 OK", "text/javascript; charset=utf-8", core.transformJsonBytes(raw), extraHeadersStr);
      if (!query) wireCache.set(clean, wire);
      return wire;
    }

    // JS / TS / JSX / TSX — zero-copy Blood WASM hot path!
    const isTsx = clean.endsWith(".tsx");
    const isJsx = clean.endsWith(".jsx");
    const isTs = isTsx || clean.endsWith(".ts") || clean.endsWith(".mts");
    const isJs = isTs || isJsx || clean.endsWith(".js") || clean.endsWith(".mjs") || clean.endsWith(".cjs");
    if (isJs) {
      // Check for CJS npm module or import.meta.glob (slow path only when needed)
      const isNodeMod = clean.startsWith("/node_modules/");
      if (isNodeMod) {
        const txt = raw.toString("utf8");
        const wrapped = wrapCjsModuleIfNeeded(txt, clean);
        if (wrapped !== txt) raw = Buffer.from(wrapped, "utf8");
      }

      let codeInput = raw;
      if (raw.includes("import.meta.glob")) {
        codeInput = Buffer.from(expandImportMetaGlob(raw.toString("utf8"), diskPath), "utf8");
      }

      let transformed;
      if (isTsx) {
        transformed = core.transformTsxAndScan(codeInput);
      } else if (isJsx) {
        const jsxBuf = core.transformJsxBytes(codeInput);
        transformed = core.scanImportsBin(jsxBuf);
      } else if (isTs) {
        transformed = core.stripAndScanTs(codeInput);
      } else {
        transformed = core.scanImportsBin(codeInput);
      }

      const { codeView, spanCount, spansU32, spanU32Base } = transformed;
      const needsEnv = Buffer.prototype.indexOf.call(codeView, "import.meta.env") !== -1;

      // Single-allocation wire builder (fast path when no defines!)
      let wire;
      if (!hasDefines && !needsEnv) {
        if (spanCount === 0) {
          const hdr = `HTTP/1.1 200 OK\r\nContent-Type: text/javascript; charset=utf-8\r\nContent-Length: ${codeView.length}\r\nCache-Control: no-cache\r\nAccess-Control-Allow-Origin: *\r\n${extraHeadersStr}Connection: keep-alive\r\n\r\n`;
          const hdrLen = Buffer.byteLength(hdr);
          wire = Buffer.allocUnsafe(hdrLen + codeView.length);
          wire.write(hdr, 0, hdrLen, "latin1");
          wire.set(codeView, hdrLen);
        } else {
          const resolvedList = new Array(spanCount);
          let bodyLen = codeView.length;
          for (let i = 0; i < spanCount; i++) {
            const start = spansU32[spanU32Base + i * 2];
            const end = spansU32[spanU32Base + i * 2 + 1];
            const spec = decoder.decode(codeView.subarray(start, end));
            const resolved = resolveSpecifierSync(clean, spec);
            resolvedList[i] = resolved;
            bodyLen += Buffer.byteLength(resolved) - (end - start);
          }
          const hdr = `HTTP/1.1 200 OK\r\nContent-Type: text/javascript; charset=utf-8\r\nContent-Length: ${bodyLen}\r\nCache-Control: no-cache\r\nAccess-Control-Allow-Origin: *\r\n${extraHeadersStr}Connection: keep-alive\r\n\r\n`;
          const hdrLen = Buffer.byteLength(hdr);
          wire = Buffer.allocUnsafe(hdrLen + bodyLen);
          wire.write(hdr, 0, hdrLen, "latin1");
          let dst = hdrLen;
          let cursor = 0;
          for (let i = 0; i < spanCount; i++) {
            const start = spansU32[spanU32Base + i * 2];
            const end = spansU32[spanU32Base + i * 2 + 1];
            if (start > cursor) {
              wire.set(codeView.subarray(cursor, start), dst);
              dst += start - cursor;
            }
            dst += wire.write(resolvedList[i], dst, "utf8");
            cursor = end;
          }
          if (cursor < codeView.length) wire.set(codeView.subarray(cursor), dst);
        }
      } else {
        let jsText = decoder.decode(codeView);
        if (spanCount > 0) {
          let rebuilt = "";
          let cursor = 0;
          for (let i = 0; i < spanCount; i++) {
            const start = spansU32[spanU32Base + i * 2];
            const end = spansU32[spanU32Base + i * 2 + 1];
            const spec = decoder.decode(codeView.subarray(start, end));
            rebuilt += decoder.decode(codeView.subarray(cursor, start)) + resolveSpecifierSync(clean, spec);
            cursor = end;
          }
          jsText = rebuilt + decoder.decode(codeView.subarray(cursor));
        }
        if (hasDefines) jsText = applyJsDefines(jsText, config.define);
        if (needsEnv) jsText = envPreamble + jsText;
        wire = buildWireResponse("200 OK", "text/javascript; charset=utf-8", Buffer.from(jsText, "utf8"), extraHeadersStr);
      }

      moduleGraph.ensureEntryFromUrl(clean, diskPath);
      if (!query) wireCache.set(clean, wire);
      return wire;
    }

    return buildWireResponse("200 OK", core.contentType(clean), raw, extraHeadersStr);
  }

  // Async request path when Vite JS plugins, proxy, or custom middlewares are active
  async function handleRequestWithPlugins(method, rawUrl, reqHeaders, acceptsHtml) {
    // 1. Check server.proxy rules
    if (config.server.proxy) {
      for (const [prefix, rule] of Object.entries(config.server.proxy)) {
        if (rawUrl.startsWith(prefix)) {
          const targetBase = typeof rule === "string" ? rule : rule.target;
          const rewritten = typeof rule === "object" && typeof rule.rewrite === "function" ? rule.rewrite(rawUrl) : rawUrl;
          const targetUrl = new URL(rewritten, targetBase);
          const proxyRes = await fetch(targetUrl, {
            method,
            headers: typeof rule === "object" && rule.changeOrigin ? { ...reqHeaders, host: targetUrl.host } : reqHeaders,
          });
          const bodyBuf = Buffer.from(await proxyRes.arrayBuffer());
          const ct = proxyRes.headers.get("content-type") || "application/octet-stream";
          return buildWireResponse(`${proxyRes.status} ${proxyRes.statusText}`, ct, bodyBuf, extraHeadersStr);
        }
      }
    }

    // 2. Virtual module /@id/ or plugin resolveId/load/transform
    const qIdx = rawUrl.indexOf("?");
    const urlPath = stripBase(qIdx >= 0 ? rawUrl.slice(0, qIdx) : rawUrl);

    if ((urlPath === "/" || urlPath === "/index.html") && plugins.hasTransformIndexHtml) {
      const htmlPath = path.join(absRoot, "index.html");
      if (fs.existsSync(htmlPath)) {
        const html = await transformIndexHtml(urlPath, fs.readFileSync(htmlPath, "utf8"));
        return buildWireResponse("200 OK", "text/html; charset=utf-8", Buffer.from(html, "utf8"), extraHeadersStr);
      }
    }

    if (plugins.hasResolveId || plugins.hasLoad || plugins.hasTransform) {
      const idToResolve = urlPath.startsWith("/@id/") ? urlPath.slice(5) : urlPath;
      const resolved = await plugins.resolveId(idToResolve, undefined);
      const id = resolved?.id || diskPathForUrl(urlPath);
      const loaded = await plugins.load(id);
      if (loaded) {
        const transformed = await plugins.transform(loaded.code, id);
        return buildWireResponse("200 OK", "text/javascript; charset=utf-8", Buffer.from(transformed, "utf8"), extraHeadersStr);
      }
      if (plugins.hasTransform && fs.existsSync(id) && fs.statSync(id).isFile()) {
        const orig = fs.readFileSync(id, "utf8");
        const transformed = await plugins.transform(orig, id);
        if (transformed !== orig) {
          return buildWireResponse("200 OK", "text/javascript; charset=utf-8", Buffer.from(transformed, "utf8"), extraHeadersStr);
        }
      }
    }

    return handleRequestSync(rawUrl, acceptsHtml);
  }

  const hasAsyncHandlers =
    Boolean(config.server.proxy) ||
    plugins.hasResolveId ||
    plugins.hasLoad ||
    plugins.hasTransform ||
    plugins.hasTransformIndexHtml ||
    middlewares.length > 0;

  const netServer = net.createServer((socket) => {
    socket.setNoDelay(true);
    let pending = null;

    socket.on("data", async (chunk) => {
      const buf = pending ? Buffer.concat([pending, chunk]) : chunk;
      pending = null;

      socket.cork();
      let offset = 0;
      while (offset < buf.length) {
        const headerEnd = buf.indexOf("\r\n\r\n", offset);
        if (headerEnd === -1) {
          pending = buf.subarray(offset);
          socket.uncork();
          return;
        }
        const sp1 = buf.indexOf(0x20, offset);
        const sp2 = sp1 !== -1 ? buf.indexOf(0x20, sp1 + 1) : -1;
        if (sp1 === -1 || sp2 === -1 || sp2 > headerEnd) {
          socket.write(BAD_REQ_WIRE);
          socket.uncork();
          socket.end();
          return;
        }
        const rawUrl = buf.toString("utf8", sp1 + 1, sp2);

        // RFC 6455 WebSocket upgrade (lazy-imports node:crypto only when a WS client connects!)
        if (buf.indexOf("Sec-WebSocket-Key", offset) !== -1 || buf.indexOf("sec-websocket-key", offset) !== -1) {
          const headerStr = buf.toString("utf8", offset, headerEnd);
          const m = /Sec-WebSocket-Key:\s*([^\r\n]+)/i.exec(headerStr);
          if (m) {
            socket.uncork();
            const { createHash } = await import("node:crypto");
            const accept = createHash("sha1")
              .update(m[1].trim() + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11")
              .digest("base64");
            const hasProto = /Sec-WebSocket-Protocol:/i.test(headerStr);
            socket.write(
              `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n${hasProto ? "Sec-WebSocket-Protocol: vite-hmr\r\n" : ""}\r\n`
            );
            wsClients.add(socket);
            socket.write(encodeWsTextFrame('{"type":"connected"}'));
            socket.on("close", () => wsClients.delete(socket));
            socket.on("error", () => wsClients.delete(socket));
            return;
          }
        }

        const acceptsHtml = buf.indexOf("text/html", offset) !== -1;
        if (!hasAsyncHandlers && middlewares.length === 0) {
          socket.write(handleRequestSync(rawUrl, acceptsHtml));
        } else {
          socket.uncork();
          const method = buf.toString("latin1", offset, sp1);
          const wire = await handleRequestWithPlugins(method, rawUrl, {}, acceptsHtml);
          socket.write(wire);
          socket.cork();
        }
        offset = headerEnd + 4;
      }
      socket.uncork();
    });

    socket.on("error", () => {});
  });

  let fsWatcher = null;
  function startWatcher() {
    const srcDir = path.join(absRoot, "src");
    const watchRoot = fs.existsSync(srcDir) ? srcDir : absRoot;
    try {
      fsWatcher = fs.watch(watchRoot, { recursive: true }, async (_event, filename) => {
        if (!filename) return;
        const rel = filename.replace(/\\/g, "/");
        if (rel.startsWith("node_modules/") || rel.startsWith(".git/")) return;
        const absFile = path.join(watchRoot, rel);
        const url = "/" + path.relative(absRoot, absFile).replace(/\\/g, "/");
        wireCache.delete(url);
        emitWatch("change", absFile);

        const mods = [...(fileToNodes.get(absFile) || [])];
        if (plugins.hasHotUpdate) {
          for (const p of config.plugins) {
            if (typeof p.handleHotUpdate === "function") {
              await p.handleHotUpdate({ file: absFile, timestamp: Date.now(), modules: mods, server: viteServer, read: () => fs.readFileSync(absFile, "utf8") });
            }
          }
        }
        if (url.endsWith(".css")) {
          ws.send({
            type: "update",
            updates: [{ type: "js-update", path: url, acceptedPath: url, timestamp: Date.now() }],
          });
        } else {
          ws.send({ type: "full-reload" });
        }
      });
    } catch {}
  }

  const viteServer = {
    config,
    middlewares: {
      use(fn) { middlewares.push(fn); return this; },
    },
    httpServer: netServer,
    ws,
    watcher,
    moduleGraph,
    resolvedUrls: { local: [], network: [] },
    transformIndexHtml,
    async transformRequest(url) {
      const wire = await handleRequestWithPlugins("GET", url, {}, false);
      const sep = wire.indexOf("\r\n\r\n");
      const code = sep !== -1 ? wire.subarray(sep + 4).toString("utf8") : "";
      return { code, map: null };
    },
    async ssrLoadModule(url) {
      const res = await viteServer.transformRequest(url);
      const dataUrl = `data:text/javascript;base64,${Buffer.from(res.code).toString("base64")}`;
      return import(dataUrl);
    },
    async listen(portOverride) {
      const targetPort = portOverride ?? config.server.port;
      const bindHost = config.server.host === true ? "0.0.0.0" : config.server.host || "127.0.0.1";
      const maxTries = config.server.strictPort || targetPort === 0 ? 1 : 20;
      let lastErr;
      for (let i = 0; i < maxTries; i++) {
        const tryPort = targetPort === 0 ? 0 : targetPort + i;
        try {
          await new Promise((resolve, reject) => {
            netServer.once("error", reject);
            netServer.listen(tryPort, bindHost, () => {
              netServer.removeListener("error", reject);
              resolve();
            });
          });
          boundPort = netServer.address().port;
          viteServer.resolvedUrls.local = [`http://localhost:${boundPort}${config.base}`];
          if (bindHost === "0.0.0.0") {
            viteServer.resolvedUrls.network = [`http://0.0.0.0:${boundPort}${config.base}`];
          }
          queueMicrotask(startWatcher);
          // Non-blocking background pre-warm of entry graph (unless `--lazy`!)
          if (!inlineConfig.lazy && !hasAsyncHandlers) {
            const warmQueue = ["/", "/@vite/client"];
            const warmSeen = new Set(warmQueue);
            const htmlPath = path.join(absRoot, "index.html");
            try {
              const h = fs.readFileSync(htmlPath, "utf8");
              for (const m of h.matchAll(/(?:src|href)=["']([^"']+\.(?:ts|tsx|js|jsx|mjs|css))["']/g)) {
                const u = m[1].startsWith("/") ? m[1] : path.posix.normalize("/" + m[1]);
                if (!warmSeen.has(u)) { warmSeen.add(u); warmQueue.push(u); }
              }
            } catch {}
            let wi = 0;
            const stepWarm = () => {
              if (wi >= warmQueue.length || wi >= 128 || !netServer.listening) return;
              const u = warmQueue[wi++];
              try {
                if (!wireCache.has(u)) handleRequestSync(u, false);
              } catch {}
              if (wi < warmQueue.length && wi < 128 && netServer.listening) {
                setImmediate(stepWarm);
              }
            };
            setImmediate(stepWarm);
          }
          return viteServer;
        } catch (err) {
          lastErr = err;
          if (err.code !== "EADDRINUSE") throw err;
        }
      }
      throw lastErr;
    },
    printUrls() {
      const elapsed = (performance.now() - t0).toFixed(1);
      process.stdout.write(
        `\n  BLOOD-VITE (WASM) v${version}  ready in ${elapsed} ms\n\n  ➜  Local:   http://localhost:${boundPort}${config.base}\n`
      );
    },
    async close() {
      if (fsWatcher) fsWatcher.close();
      for (const s of wsClients) s.destroy();
      await new Promise((resolve) => netServer.close(resolve));
    },
  };

  // Run Vite plugin `configureServer` hooks
  for (const plugin of config.plugins) {
    if (typeof plugin.configureServer === "function") {
      await plugin.configureServer(viteServer);
    }
  }

  return viteServer;
}

// Fast convenience wrapper used by CLI & WebContainer benchmarks (skips config file discovery when inline options given)
export async function startWasmDevServer({ root = process.cwd(), port = 5173, host = "127.0.0.1", silent = false, configFile = false } = {}) {
  const srv = await createServer({ root, configFile, server: { port, host, strictPort: port !== 0 } });
  await srv.listen();
  if (!silent) srv.printUrls();
  return {
    server: srv.httpServer,
    viteServer: srv,
    port: srv.httpServer.address().port,
    close: () => srv.close(),
  };
}
