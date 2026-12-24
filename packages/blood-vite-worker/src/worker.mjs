// Zero-dependency Cloudflare Workers / Durable Objects / Web-Standards Vite Dev Server
// powered by the 90 KB Blood WASM core (`blood_vite.wasm`).
// Zero `node:*` imports — runs natively inside Cloudflare `workerd`, Durable Objects,
// Deno, Bun, Service Workers, and browsers.

const encoder = new TextEncoder();
const decoder = new TextDecoder();

const MAX_WASM_IN = 32 * 1024 * 1024;
const MAX_WASM_OUT = 64 * 1024 * 1024;
const MAX_WASM_SPANS = 2 * 1024 * 1024;
const U64_MAX = 0xffffffffffffffffn;

const DEFAULT_ALLOWED_ORIGIN_RE =
  /^https?:\/\/(?:(?:[^:]+\.)?localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/i;

export const DEFAULT_WORKER_FS_DENY = [
  ".env",
  ".env.*",
  "*.{crt,pem,key,p12,pfx,cer,der}",
  "**/.git/**",
  ".npmrc",
  ".yarnrc.yml",
];

function randomHex(byteLen) {
  const arr = new Uint8Array(byteLen);
  globalThis.crypto.getRandomValues(arr);
  let s = "";
  for (let i = 0; i < arr.length; i++) s += arr[i].toString(16).padStart(2, "0");
  return s;
}

function toBytes(v) {
  if (v instanceof Uint8Array) return v;
  if (v instanceof ArrayBuffer) return new Uint8Array(v);
  if (typeof v === "string") return encoder.encode(v);
  return null;
}

function concatBytes(parts) {
  let total = 0;
  for (let i = 0; i < parts.length; i++) total += parts[i].byteLength;
  const out = new Uint8Array(total);
  let off = 0;
  for (let i = 0; i < parts.length; i++) {
    out.set(parts[i], off);
    off += parts[i].byteLength;
  }
  return out;
}

function containsAscii(hay, needleBytes) {
  const hl = hay.byteLength;
  const nl = needleBytes.byteLength;
  if (nl === 0 || nl > hl) return false;
  const first = needleBytes[0];
  outer: for (let i = 0; i <= hl - nl; i++) {
    if (hay[i] !== first) continue;
    for (let j = 1; j < nl; j++) {
      if (hay[i + j] !== needleBytes[j]) continue outer;
    }
    return true;
  }
  return false;
}

const IMPORT_META_ENV_BYTES = encoder.encode("import.meta.env");

/**
 * Instantiate the Blood WASM core from a precompiled WebAssembly.Module
 * (Cloudflare Workers static `import wasm from "blood-vite-worker/wasm"`) or raw bytes.
 */
export function initBloodCore(wasmModuleOrBytes) {
  const mod =
    wasmModuleOrBytes instanceof WebAssembly.Module
      ? wasmModuleOrBytes
      : new WebAssembly.Module(wasmModuleOrBytes);
  const instance = new WebAssembly.Instance(mod, {});
  const e = instance.exports;

  let inCap = 32 * 1024;
  let inPtr = e.blood_alloc(inCap, 16) >>> 0;
  let auxCap = 2048;
  let auxPtr = e.blood_alloc(auxCap, 16) >>> 0;
  let outCap = 64 * 1024;
  let outPtr = e.blood_alloc(outCap, 16) >>> 0;
  let spanCap = 8192;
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
    if (len > MAX_WASM_IN) throw new RangeError("Input exceeds WASM buffer limit");
    if (len <= inCap) return;
    e.blood_free(inPtr, inCap, 16);
    inCap = Math.min(MAX_WASM_IN, Math.max(len, inCap * 2));
    inPtr = e.blood_alloc(inCap, 16) >>> 0;
    refreshViews();
    if (!inPtr || inPtr + inCap > memU8.byteLength) throw new RangeError("WASM input allocation failed");
  }

  function ensureOut(len) {
    if (len > MAX_WASM_OUT) throw new RangeError("Output exceeds WASM buffer limit");
    if (len <= outCap) return;
    e.blood_free(outPtr, outCap, 16);
    outCap = Math.min(MAX_WASM_OUT, Math.max(len, outCap * 2));
    outPtr = e.blood_alloc(outCap, 16) >>> 0;
    refreshViews();
    if (!outPtr || outPtr + outCap > memU8.byteLength) throw new RangeError("WASM output allocation failed");
  }

  function ensureSpan(len) {
    if (len > MAX_WASM_SPANS) throw new RangeError("Import spans exceed WASM buffer limit");
    if (len <= spanCap) return;
    e.blood_free(spanPtr, spanCap, 16);
    spanCap = Math.min(MAX_WASM_SPANS, Math.max(len, spanCap * 2));
    spanPtr = e.blood_alloc(spanCap, 16) >>> 0;
    refreshViews();
    if (!spanPtr || spanPtr + spanCap > memU8.byteLength) throw new RangeError("WASM span allocation failed");
  }

  function writeIn(u8) {
    ensureIn(u8.byteLength);
    memU8.set(u8, inPtr);
    return u8.byteLength;
  }

  function writeAux(str) {
    const u8 = encoder.encode(str);
    if (u8.byteLength > MAX_WASM_IN) throw new RangeError("Aux string exceeds WASM buffer limit");
    if (u8.byteLength > auxCap) {
      e.blood_free(auxPtr, auxCap, 16);
      auxCap = Math.min(MAX_WASM_IN, Math.max(u8.byteLength, auxCap * 2));
      auxPtr = e.blood_alloc(auxCap, 16) >>> 0;
      refreshViews();
      if (!auxPtr || auxPtr + auxCap > memU8.byteLength) throw new RangeError("WASM aux allocation failed");
    }
    memU8.set(u8, auxPtr);
    return u8.byteLength;
  }

  function callOutRetry(initialCap, fn) {
    ensureOut(Math.min(MAX_WASM_OUT, initialCap));
    for (let attempt = 0; attempt < 6; attempt++) {
      const n = fn();
      refreshViews();
      if (n >= 0) return memU8.slice(outPtr, outPtr + n);
      if (n === -2) throw new SyntaxError("Invalid JSON module");
      if (outCap >= MAX_WASM_OUT) break;
      ensureOut(Math.min(MAX_WASM_OUT, outCap * 2));
    }
    throw new RangeError("WASM transform output exceeded maximum buffer capacity");
  }

  function callPackedRetry(initialOutCap, fn) {
    ensureOut(Math.min(MAX_WASM_OUT, initialOutCap));
    for (let attempt = 0; attempt < 6; attempt++) {
      const rawPacked = fn();
      refreshViews();
      const packed = BigInt.asUintN(64, rawPacked);
      if (packed !== U64_MAX) {
        const codeLen = Number(packed >> 32n);
        const spanCount = Number(packed & 0xffffffffn);
        if (codeLen < 0 || codeLen > outCap || spanCount < 0 || spanCount * 8 > spanCap) {
          throw new RangeError("Invalid WASM packed span result");
        }
        const codeBytes = memU8.slice(outPtr, outPtr + codeLen);
        const spanU32Base = spanPtr >>> 2;
        const spans = new Uint32Array(spanCount * 2);
        if (spanCount > 0) spans.set(memU32.subarray(spanU32Base, spanU32Base + spanCount * 2));
        return { codeBytes, spanCount, spans };
      }
      if (outCap >= MAX_WASM_OUT && spanCap >= MAX_WASM_SPANS) break;
      if (outCap < MAX_WASM_OUT) ensureOut(Math.min(MAX_WASM_OUT, outCap * 2));
      if (spanCap < MAX_WASM_SPANS) ensureSpan(Math.min(MAX_WASM_SPANS, spanCap * 2));
    }
    throw new RangeError("WASM fused transform exceeded maximum buffer capacity");
  }

  return {
    version: () => e.bv_version(),
    viteClientBytes: () => callOutRetry(16384, () => e.bv_vite_client(outPtr, outCap)),
    transformHtmlBytes: (u8) => {
      const n = writeIn(u8);
      return callOutRetry(n + 256, () => e.bv_transform_html(inPtr, n, outPtr, outCap));
    },
    transformCssBytes: (urlStr, u8) => {
      const a = writeAux(urlStr);
      const n = writeIn(u8);
      return callOutRetry(n * 2 + a + 512, () => e.bv_transform_css(auxPtr, a, inPtr, n, outPtr, outCap));
    },
    transformCssModuleBytes: (urlStr, u8) => {
      const a = writeAux(urlStr);
      const n = writeIn(u8);
      return callOutRetry(n * 3 + a + 1024, () => e.bv_transform_css_module(auxPtr, a, inPtr, n, outPtr, outCap));
    },
    transformCssInlineBytes: (u8) => {
      const n = writeIn(u8);
      return callOutRetry(n * 2 + 64, () => e.bv_transform_css_inline(inPtr, n, outPtr, outCap));
    },
    transformJsonBytes: (u8) => {
      const n = writeIn(u8);
      return callOutRetry(n + 64, () => e.bv_transform_json(inPtr, n, outPtr, outCap));
    },
    transformJsxBytes: (u8) => {
      const n = writeIn(u8);
      return callOutRetry(n * 3 + 512, () => e.bv_transform_jsx(inPtr, n, outPtr, outCap));
    },
    stripAndScanTs: (u8) => {
      const n = writeIn(u8);
      return callPackedRetry(n + 256, () => e.bv_strip_and_scan_ts(inPtr, n, outPtr, outCap, spanPtr, spanCap));
    },
    transformTsxAndScan: (u8) => {
      const n = writeIn(u8);
      return callPackedRetry(n * 3 + 512, () => e.bv_transform_tsx(inPtr, n, outPtr, outCap, spanPtr, spanCap));
    },
    scanImportsBin: (u8) => {
      const n = writeIn(u8);
      for (let attempt = 0; attempt < 6; attempt++) {
        const spanCount = e.bv_scan_imports_bin(inPtr, n, spanPtr, spanCap);
        refreshViews();
        if (spanCount >= 0) {
          if (spanCount * 8 > spanCap) throw new RangeError("Invalid WASM span count");
          const spanU32Base = spanPtr >>> 2;
          const spans = new Uint32Array(spanCount * 2);
          if (spanCount > 0) spans.set(memU32.subarray(spanU32Base, spanU32Base + spanCount * 2));
          return { codeBytes: u8, spanCount, spans };
        }
        if (spanCap >= MAX_WASM_SPANS) break;
        ensureSpan(Math.min(MAX_WASM_SPANS, spanCap * 2));
      }
      throw new RangeError("WASM import span buffer exceeded maximum capacity");
    },
    resolvePkgEntry: (pkgU8, subpath) => {
      const n = writeIn(pkgU8);
      const a = writeAux(subpath);
      return decoder.decode(callOutRetry(256, () => e.bv_resolve_pkg_entry(inPtr, n, auxPtr, a, outPtr, outCap)));
    },
    contentType: (urlPath) => {
      const a = writeAux(urlPath);
      return decoder.decode(callOutRetry(128, () => e.bv_content_type(auxPtr, a, outPtr, outCap)));
    },
  };
}

function validateUrlPath(rawPath) {
  if (!rawPath || rawPath[0] !== "/") return false;
  if (/[\x00-\x1f\x7f\\#]/.test(rawPath)) return false;
  if (/%(?:00|2e|2f|5c)/i.test(rawPath)) return false;
  return true;
}

function normalizePosixPath(p) {
  const parts = p.split("/");
  const stack = [];
  for (let i = 0; i < parts.length; i++) {
    const seg = parts[i];
    if (!seg || seg === ".") continue;
    if (seg === "..") {
      if (stack.length > 0) stack.pop();
    } else {
      stack.push(seg);
    }
  }
  return "/" + stack.join("/");
}

function posixDirname(p) {
  const idx = p.lastIndexOf("/");
  if (idx <= 0) return "/";
  return p.slice(0, idx);
}

function globSegmentToRegex(p) {
  let out = "";
  for (let i = 0; i < p.length; i++) {
    const ch = p[i];
    if (ch === "*") {
      if (p[i + 1] === "*") {
        if (p[i + 2] === "/") {
          out += "(?:.*/)?";
          i += 2;
        } else {
          out += ".*";
          i += 1;
        }
      } else {
        out += "[^/]*";
      }
    } else if (ch === "?") {
      out += "[^/]";
    } else if (ch === "[") {
      const close = p.indexOf("]", i + 1);
      if (close > i + 1) {
        let cls = p.slice(i + 1, close);
        if (cls.startsWith("!")) cls = "^" + cls.slice(1);
        out += `[${cls.replace(/\\/g, "\\\\")}]`;
        i = close;
      } else {
        out += "\\[";
      }
    } else if (".+^${}()|\\".includes(ch)) {
      out += "\\" + ch;
    } else {
      out += ch;
    }
  }
  return out;
}

function compileDenyMatcher(patterns) {
  const regexes = [];
  for (const pat of patterns || []) {
    if (typeof pat !== "string" || !pat) continue;
    const expanded = [];
    const brace = pat.match(/^(.*)\{([^}]+)\}(.*)$/);
    if (brace) {
      for (const alt of brace[2].split(",")) expanded.push(brace[1] + alt + brace[3]);
    } else {
      expanded.push(pat);
    }
    for (const p of expanded) {
      const hasSlash = p.includes("/");
      const reStr = globSegmentToRegex(p);
      regexes.push(new RegExp(hasSlash ? `(?:^|/)${reStr}$` : `(?:^|/)${reStr}(?:/|$)`, "i"));
    }
  }
  regexes.push(/(?:^|\/)\.blood-vite-cfg-/i);
  regexes.push(/(?:^|\/)\.blood-vite\/config-cache\.json$/i);
  return (target) => regexes.some((re) => re.test(target));
}

function isOriginAllowed(origin, corsConfig) {
  if (!origin || corsConfig === false) return null;
  if (/[\r\n\0]/.test(origin)) return null;
  if (corsConfig === true || corsConfig === undefined) {
    return DEFAULT_ALLOWED_ORIGIN_RE.test(origin) ? origin : null;
  }
  if (typeof corsConfig === "object") {
    const opt = corsConfig.origin;
    if (opt === false) return null;
    if (opt === true || opt === undefined) return DEFAULT_ALLOWED_ORIGIN_RE.test(origin) ? origin : null;
    if (opt === "*") return "*";
    if (typeof opt === "string") return origin === opt ? origin : null;
    if (opt instanceof RegExp) return opt.test(origin) ? origin : null;
    if (Array.isArray(opt)) {
      for (const rule of opt) {
        if (rule === "*" || rule === origin || (rule instanceof RegExp && rule.test(origin))) {
          return rule === "*" ? "*" : origin;
        }
      }
    }
  }
  return null;
}

function isBare(spec) {
  return (
    spec &&
    !spec.startsWith("/") &&
    !spec.startsWith("./") &&
    !spec.startsWith("../") &&
    !spec.startsWith("http://") &&
    !spec.startsWith("https://") &&
    !spec.startsWith("data:") &&
    !spec.startsWith("node:") &&
    !spec.startsWith("file:") &&
    !spec.startsWith("//") &&
    !spec.startsWith("/@")
  );
}

function parseBare(spec) {
  if (spec.startsWith("@")) {
    const parts = spec.split("/");
    if (parts.length < 2 || !parts[1] || parts[1] === "." || parts[1] === "..") return { pkg: "", subpath: "" };
    return { pkg: `${parts[0]}/${parts[1]}`, subpath: parts.slice(2).join("/") };
  }
  const idx = spec.indexOf("/");
  if (idx === -1) return { pkg: spec, subpath: "" };
  return { pkg: spec.slice(0, idx), subpath: spec.slice(idx + 1) };
}

function isSafePkgRel(rel) {
  if (!rel || rel.startsWith("/") || rel.startsWith("\\") || /[\x00-\x1f\x7f\\:]/.test(rel)) return false;
  return !rel.split("/").some((p) => p === "..");
}

function isJsLike(p) {
  return p.endsWith(".ts") || p.endsWith(".tsx") || p.endsWith(".js") || p.endsWith(".jsx") || p.endsWith(".mjs");
}
function isTsLike(p) {
  return p.endsWith(".ts") || p.endsWith(".tsx");
}
function isJsxExt(p) {
  return p.endsWith(".tsx") || p.endsWith(".jsx");
}
function isAssetExt(p) {
  return /\.(?:svg|png|jpe?g|gif|webp|avif|ico|woff2?|ttf|eot|mp4|webm|wasm)$/i.test(p);
}

const RESOLVE_EXTS = [".ts", ".tsx", ".js", ".jsx", ".mjs", ".json"];

/**
 * Create a Cloudflare Workers / Durable Objects Vite Dev Server backed by Blood WASM.
 */
export function createWorkerDevServer(options) {
  const {
    wasm,
    files,
    base = "/",
    mode = "development",
    publicDir = "/public",
    env = {},
    define = {},
    alias = [],
    cdnUrl = "https://esm.sh/",
    cors = true,
    fsDeny = DEFAULT_WORKER_FS_DENY,
    cacheLimit = 4096,
    timingHeader = false,
  } = options || {};

  if (!wasm) throw new Error("createWorkerDevServer requires a `wasm` WebAssembly.Module or Uint8Array");
  const core = typeof wasm.stripAndScanTs === "function" ? wasm : initBloodCore(wasm);
  // Lazily generated inside a handler (Cloudflare Workers forbids crypto.getRandomValues in global scope!)
  let wsToken = null;
  function getWsToken() {
    if (!wsToken) wsToken = randomHex(16);
    return wsToken;
  }
  const isDenied = compileDenyMatcher(fsDeny);
  const normalizedBase = base.endsWith("/") ? base : base + "/";
  const normalizedAliases = Array.isArray(alias)
    ? alias
    : Object.entries(alias || {}).map(([find, replacement]) => ({ find, replacement }));

  const envObj = {
    BASE_URL: normalizedBase,
    MODE: mode,
    DEV: mode !== "production",
    PROD: mode === "production",
    SSR: false,
    ...env,
  };
  const envPreambleBytes = encoder.encode(`import.meta.env = ${JSON.stringify(envObj)};\n`);

  // Normalize VFS interface (Map, plain Record, or custom { read, exists } adapter)
  const vfs =
    files instanceof Map
      ? {
          read(p) {
            const v = files.get(p);
            return v === undefined ? null : toBytes(v);
          },
          exists(p) {
            return files.has(p);
          },
        }
      : files && typeof files.read === "function"
        ? {
            read: (p) => files.read(p),
            exists: (p) => (typeof files.exists === "function" ? files.exists(p) : files.read(p) !== null),
          }
        : {
            read(p) {
              const v = files ? files[p] : undefined;
              return v === undefined ? null : toBytes(v);
            },
            exists(p) {
              return Boolean(files && Object.prototype.hasOwnProperty.call(files, p));
            },
          };

  const responseCache = new Map();
  const pkgEntryCache = new Map();
  let clientBytes = null;

  function cacheSet(key, entry) {
    if (responseCache.size >= cacheLimit) responseCache.clear();
    responseCache.set(key, entry);
  }

  function invalidate(urlPath) {
    if (!urlPath) {
      responseCache.clear();
      return;
    }
    const clean = normalizePosixPath(urlPath);
    responseCache.delete(clean);
    if (clean === "/index.html") responseCache.delete("/");
  }

  function clearCache() {
    responseCache.clear();
    pkgEntryCache.clear();
  }

  function stripBase(urlPath) {
    if (normalizedBase.length > 1 && urlPath.startsWith(normalizedBase)) {
      const rest = urlPath.slice(normalizedBase.length - 1);
      return rest || "/";
    }
    return urlPath;
  }

  async function resolveVfsPath(candidate) {
    if (await vfs.exists(candidate)) return candidate;
    for (let i = 0; i < RESOLVE_EXTS.length; i++) {
      const withExt = candidate + RESOLVE_EXTS[i];
      if (await vfs.exists(withExt)) return withExt;
    }
    for (let i = 0; i < RESOLVE_EXTS.length; i++) {
      const idxFile = candidate + "/index" + RESOLVE_EXTS[i];
      if (await vfs.exists(idxFile)) return idxFile;
    }
    return null;
  }

  async function resolveSpecifier(importerUrl, spec) {
    // Apply configured aliases first
    for (let i = 0; i < normalizedAliases.length; i++) {
      const a = normalizedAliases[i];
      if (typeof a.find === "string" && spec.startsWith(a.find)) {
        spec = a.replacement + spec.slice(a.find.length);
        break;
      } else if (a.find instanceof RegExp && a.find.test(spec)) {
        spec = spec.replace(a.find, a.replacement);
        break;
      }
    }

    if (spec.startsWith("./") || spec.startsWith("../") || spec.startsWith("/")) {
      const joined = spec.startsWith("/") ? spec : posixDirname(importerUrl) + "/" + spec;
      const norm = normalizePosixPath(joined);
      const found = await resolveVfsPath(norm);
      return found || norm;
    }

    if (!isBare(spec)) return spec;

    // 1. Check VFS `/node_modules/<pkg>/package.json` first (matches bench/app & bundled VFS!)
    const { pkg, subpath } = parseBare(spec);
    if (pkg) {
      const cacheKey = `${pkg}\0${subpath}`;
      if (pkgEntryCache.has(cacheKey)) {
        const hit = pkgEntryCache.get(cacheKey);
        if (hit) return hit;
      } else {
        const pkgJsonRaw = toBytes(await vfs.read(`/node_modules/${pkg}/package.json`));
        if (pkgJsonRaw) {
          const entry = core.resolvePkgEntry(pkgJsonRaw, subpath);
          if (entry && isSafePkgRel(entry)) {
            const candidate = normalizePosixPath(`/node_modules/${pkg}/${entry}`);
            const found = await resolveVfsPath(candidate);
            if (found) {
              pkgEntryCache.set(cacheKey, found);
              return found;
            }
          }
        }
        pkgEntryCache.set(cacheKey, null);
      }
    }

    // 2. Fallback to edge ESM CDN (e.g. `https://esm.sh/react`) for zero-node_modules Worker previews!
    if (cdnUrl) {
      const prefix = cdnUrl.endsWith("/") ? cdnUrl : cdnUrl + "/";
      return prefix + spec;
    }
    return spec;
  }

  function makeResponse(body, status, contentType, origin, isHead, extraTimingUs) {
    const headers = new Headers({
      "Content-Type": contentType,
      "Cache-Control": "no-cache",
      "X-Content-Type-Options": "nosniff",
      Vary: "Origin",
    });
    const allowedOrigin = isOriginAllowed(origin, cors);
    if (allowedOrigin) headers.set("Access-Control-Allow-Origin", allowedOrigin);
    if (timingHeader && extraTimingUs !== undefined) {
      headers.set("X-Blood-Transform-Us", String(Math.round(extraTimingUs)));
    }
    return new Response(isHead ? null : body, { status, headers });
  }

  async function buildEntry(clean, searchParams, acceptsHtml) {
    const isRaw = searchParams.has("raw");
    const isUrl = searchParams.has("url");
    const isDirect = searchParams.has("direct");
    const isInline = searchParams.has("inline");
    const isImport = searchParams.has("import");

    // 1. Virtual /@vite/client & /@vite/env
    if (clean === "/@vite/client") {
      if (!clientBytes) {
        const raw = decoder.decode(core.viteClientBytes()).replace("__BLOOD_VITE_WS_TOKEN__", getWsToken());
        clientBytes = encoder.encode(raw);
      }
      return { status: 200, contentType: "text/javascript; charset=utf-8", body: clientBytes, cacheable: true };
    }
    if (clean === "/@vite/env") {
      return {
        status: 200,
        contentType: "text/javascript; charset=utf-8",
        body: encoder.encode("export {};\n"),
        cacheable: true,
      };
    }

    // 2. Deny list check BEFORE cache or VFS read (Vite 8 server.fs.deny parity)
    if (isDenied(clean)) {
      return { status: 403, contentType: "text/plain; charset=utf-8", body: encoder.encode("Forbidden"), cacheable: false };
    }

    const cacheable = !isRaw && !isUrl && !isDirect && !isInline && !isImport;
    if (cacheable) {
      const hit = responseCache.get(clean);
      if (hit) return hit;
    }

    // 3. Index HTML
    if (clean === "/" || clean === "/index.html") {
      const htmlRaw = toBytes(await vfs.read("/index.html"));
      if (!htmlRaw) {
        return { status: 404, contentType: "text/plain; charset=utf-8", body: encoder.encode("Not Found"), cacheable: false };
      }
      let htmlBytes = core.transformHtmlBytes(htmlRaw);
      const htmlStr = decoder.decode(htmlBytes).replace(/%([A-Z0-9_]+)%/g, (m, k) => (k in envObj ? String(envObj[k]) : m));
      htmlBytes = encoder.encode(htmlStr);
      const entry = { status: 200, contentType: "text/html; charset=utf-8", body: htmlBytes, cacheable: true };
      cacheSet(clean, entry);
      return entry;
    }

    // 4. ?url or asset ?import
    if (isUrl || (isImport && isAssetExt(clean))) {
      return {
        status: 200,
        contentType: "text/javascript; charset=utf-8",
        body: encoder.encode(`export default ${JSON.stringify(clean)};\n`),
        cacheable: false,
      };
    }

    // 5. ?raw
    if (isRaw) {
      const raw = toBytes(await vfs.read(clean));
      if (!raw) return { status: 404, contentType: "text/plain; charset=utf-8", body: encoder.encode("Not Found"), cacheable: false };
      return {
        status: 200,
        contentType: "text/javascript; charset=utf-8",
        body: encoder.encode(`export default ${JSON.stringify(decoder.decode(raw))};\n`),
        cacheable: false,
      };
    }

    // 6. CSS & CSS Modules
    if (clean.endsWith(".css") && !isDirect) {
      const raw = toBytes(await vfs.read(clean));
      if (!raw) return { status: 404, contentType: "text/plain; charset=utf-8", body: encoder.encode("Not Found"), cacheable: false };
      let body;
      if (isInline) body = core.transformCssInlineBytes(raw);
      else if (clean.endsWith(".module.css")) body = core.transformCssModuleBytes(clean, raw);
      else body = core.transformCssBytes(clean, raw);
      const entry = { status: 200, contentType: "text/javascript; charset=utf-8", body, cacheable };
      if (cacheable) cacheSet(clean, entry);
      return entry;
    }

    // 7. Strict RFC 8259 JSON -> ES module
    if (clean.endsWith(".json") && !isDirect) {
      const raw = toBytes(await vfs.read(clean));
      if (!raw) return { status: 404, contentType: "text/plain; charset=utf-8", body: encoder.encode("Not Found"), cacheable: false };
      try {
        const body = core.transformJsonBytes(raw);
        const entry = { status: 200, contentType: "text/javascript; charset=utf-8", body, cacheable };
        if (cacheable) cacheSet(clean, entry);
        return entry;
      } catch {
        return {
          status: 500,
          contentType: "text/plain; charset=utf-8",
          body: encoder.encode("Internal Server Error"),
          cacheable: false,
        };
      }
    }

    // 8. JS / TS / JSX / TSX — single-pass WASM transform + import span rewrite!
    if (isJsLike(clean)) {
      const raw = toBytes(await vfs.read(clean));
      if (!raw) return { status: 404, contentType: "text/plain; charset=utf-8", body: encoder.encode("Not Found"), cacheable: false };

      let res;
      if (isJsxExt(clean)) {
        res = core.transformTsxAndScan(raw);
      } else if (isTsLike(clean)) {
        res = core.stripAndScanTs(raw);
      } else {
        res = core.scanImportsBin(raw);
      }

      let codeBytes = res.codeBytes;
      if (res.spanCount > 0) {
        const parts = [];
        let prevEnd = 0;
        const codeLen = codeBytes.byteLength;
        for (let i = 0; i < res.spanCount; i++) {
          const s = res.spans[i * 2];
          const en = res.spans[i * 2 + 1];
          if (s < prevEnd || s > en || en > codeLen) continue;
          const spec = decoder.decode(codeBytes.subarray(s, en));
          const resolved = await resolveSpecifier(clean, spec);
          if (s > prevEnd) parts.push(codeBytes.subarray(prevEnd, s));
          parts.push(encoder.encode(resolved));
          prevEnd = en;
        }
        if (codeLen > prevEnd) parts.push(codeBytes.subarray(prevEnd));
        codeBytes = concatBytes(parts);
      }

      if (Object.keys(define).length > 0) {
        let codeStr = decoder.decode(codeBytes);
        for (const [k, v] of Object.entries(define)) {
          if (k) codeStr = codeStr.split(k).join(typeof v === "string" ? v : JSON.stringify(v));
        }
        codeBytes = encoder.encode(codeStr);
      }

      if (containsAscii(codeBytes, IMPORT_META_ENV_BYTES)) {
        codeBytes = concatBytes([envPreambleBytes, codeBytes]);
      }

      const entry = { status: 200, contentType: "text/javascript; charset=utf-8", body: codeBytes, cacheable };
      if (cacheable) cacheSet(clean, entry);
      return entry;
    }

    // 9. Static file in VFS or publicDir fallback
    const directFile = toBytes(await vfs.read(clean));
    if (directFile) {
      return { status: 200, contentType: core.contentType(clean), body: directFile, cacheable: false };
    }
    if (publicDir) {
      const pubBase = publicDir.startsWith("/") ? publicDir.replace(/\/$/, "") : "/" + publicDir.replace(/\/$/, "");
      const pubPath = normalizePosixPath(pubBase + clean);
      if (!isDenied(pubPath)) {
        const pubFile = toBytes(await vfs.read(pubPath));
        if (pubFile) {
          return { status: 200, contentType: core.contentType(clean), body: pubFile, cacheable: false };
        }
      }
    }

    // 10. SPA HTML fallback
    if (acceptsHtml && !clean.includes(".")) {
      return buildEntry("/index.html", searchParams, false);
    }

    return { status: 404, contentType: "text/plain; charset=utf-8", body: encoder.encode("Not Found"), cacheable: false };
  }

  async function fetch(request) {
    const t0 = timingHeader ? performance.now() : 0;
    const method = request.method.toUpperCase();
    const origin = request.headers.get("origin");

    if (method === "OPTIONS") {
      const headers = new Headers({ Vary: "Origin, Access-Control-Request-Headers" });
      const allowedOrigin = isOriginAllowed(origin, cors);
      if (allowedOrigin) {
        headers.set("Access-Control-Allow-Origin", allowedOrigin);
        headers.set("Access-Control-Allow-Methods", "GET, HEAD, OPTIONS");
        const reqHdrs = request.headers.get("access-control-request-headers");
        if (reqHdrs && !/[\r\n\0]/.test(reqHdrs)) headers.set("Access-Control-Allow-Headers", reqHdrs);
      }
      return new Response(null, { status: 204, headers });
    }

    if (method !== "GET" && method !== "HEAD") {
      return makeResponse("Method Not Allowed", 405, "text/plain; charset=utf-8", origin, false);
    }

    // Validate raw URL path before URL() normalization hides traversal encodings
    const urlStr = request.url;
    const schemeEnd = urlStr.indexOf("://");
    const pathStart = schemeEnd === -1 ? 0 : urlStr.indexOf("/", schemeEnd + 3);
    const rawTarget = pathStart === -1 ? "/" : urlStr.slice(pathStart);
    const qIdx = rawTarget.indexOf("?");
    const rawPathOnly = qIdx === -1 ? rawTarget : rawTarget.slice(0, qIdx);
    if (!validateUrlPath(rawPathOnly)) {
      return makeResponse("Bad Request", 400, "text/plain; charset=utf-8", origin, method === "HEAD");
    }

    const parsed = new URL(urlStr);
    const clean = normalizePosixPath(stripBase(rawPathOnly));
    const acceptsHtml = (request.headers.get("accept") || "").toLowerCase().includes("text/html");
    const entry = await buildEntry(clean, parsed.searchParams, acceptsHtml);
    const elapsedUs = timingHeader ? (performance.now() - t0) * 1000 : undefined;
    return makeResponse(entry.body, entry.status, entry.contentType, origin, method === "HEAD", elapsedUs);
  }

  return {
    fetch,
    invalidate,
    clearCache,
    get wsToken() {
      return getWsToken();
    },
    hmrUpdatePayload(urlPath, timestamp = Date.now()) {
      const clean = normalizePosixPath(urlPath);
      const isCss = clean.endsWith(".css");
      return JSON.stringify({
        type: "update",
        updates: [{ type: isCss ? "css-update" : "js-update", path: clean, acceptedPath: clean, timestamp }],
      });
    },
  };
}
