// Hardened Drop-In Vite Dev Server host backed by Blood WASM (blood_vite.wasm).
// Targets Node.js & StackBlitz WebContainer with ZERO npm dependencies!
// Matches official Vite 6/7/8 dev-server security guarantees:
// - server.fs.strict / fs.allow / case-insensitive fs.deny (403 on violations)
// - Vite 6.0.9+ localhost-only CORS (`defaultAllowedOrigins`) + Vary: Origin + OPTIONS preflight
// - server.allowedHosts / Host header validation (DNS rebinding protection, CVE-2025-24010)
// - WebSocket HMR CSWSH protection (Host + Origin + timing-safe per-process ?token= + frame cleanup)
// - Serialized, crash-isolated HTTP/1.1 framing, origin-locked server.proxy, and dynamic WASM FFI buffers.

import net from "node:net";
import fs from "node:fs";
import path from "node:path";
import { resolveConfig, version } from "./config.mjs";
import { PluginContainer, expandImportMetaGlob, wrapCjsModuleIfNeeded } from "./plugins.mjs";
import { DepsCache, isSafeDepSpec } from "./deps-cache.mjs";

function randomHex(byteLen) {
  const arr = new Uint8Array(byteLen);
  globalThis.crypto.getRandomValues(arr);
  let s = "";
  for (let i = 0; i < arr.length; i++) s += arr[i].toString(16).padStart(2, "0");
  return s;
}

const WASM_PATH = new URL("../dist/blood_vite.wasm", import.meta.url);
const decoder = new TextDecoder();

const MAX_WASM_IN = 32 * 1024 * 1024;
const MAX_WASM_OUT = 64 * 1024 * 1024;
const MAX_WASM_SPANS = 2 * 1024 * 1024;
const MAX_PENDING_BYTES = 64 * 1024;
const MAX_PROXY_BODY = 16 * 1024 * 1024;
const U64_MAX = 0xffffffffffffffffn;

let cachedModule = null;

export function loadBloodCoreSync(wasmPath = WASM_PATH) {
  if (!cachedModule) {
    cachedModule = new WebAssembly.Module(fs.readFileSync(wasmPath));
  }
  const instance = new WebAssembly.Instance(cachedModule, {});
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

  function writeInBuf(buf) {
    ensureIn(buf.length);
    memU8.set(buf, inPtr);
    return buf.length;
  }

  function writeAuxStr(str) {
    const buf = Buffer.from(str, "utf8");
    if (buf.length > MAX_WASM_IN) throw new RangeError("Aux string exceeds WASM buffer limit");
    if (buf.length > auxCap) {
      e.blood_free(auxPtr, auxCap, 16);
      auxCap = Math.min(MAX_WASM_IN, Math.max(buf.length, auxCap * 2));
      auxPtr = e.blood_alloc(auxCap, 16) >>> 0;
      refreshViews();
      if (!auxPtr || auxPtr + auxCap > memU8.byteLength) throw new RangeError("WASM aux allocation failed");
    }
    memU8.set(buf, auxPtr);
    return buf.length;
  }

  function callOutRetry(initialCap, fn) {
    ensureOut(Math.min(MAX_WASM_OUT, initialCap));
    for (let attempt = 0; attempt < 6; attempt++) {
      const n = fn();
      refreshViews();
      if (n >= 0) return Buffer.from(memU8.subarray(outPtr, outPtr + n));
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
        // Copy out of WASM linear memory so nested resolvePkgEntry calls cannot detach views!
        const codeBuf = Buffer.from(memU8.subarray(outPtr, outPtr + codeLen));
        const spanU32Base = spanPtr >>> 2;
        const spans = new Uint32Array(spanCount * 2);
        if (spanCount > 0) {
          spans.set(memU32.subarray(spanU32Base, spanU32Base + spanCount * 2));
        }
        return { codeView: codeBuf, spanCount, spansU32: spans, spanU32Base: 0 };
      }
      if (outCap >= MAX_WASM_OUT && spanCap >= MAX_WASM_SPANS) break;
      // Grow both output and span buffers on overflow sentinel
      if (outCap < MAX_WASM_OUT) ensureOut(Math.min(MAX_WASM_OUT, outCap * 2));
      if (spanCap < MAX_WASM_SPANS) ensureSpan(Math.min(MAX_WASM_SPANS, spanCap * 2));
    }
    throw new RangeError("WASM fused transform exceeded maximum buffer capacity");
  }

  return {
    version: () => e.bv_version(),

    viteClientBytes: () => callOutRetry(16384, () => e.bv_vite_client(outPtr, outCap)),

    transformHtmlBytes: (rawBuf) => {
      const inLen = writeInBuf(rawBuf);
      return callOutRetry(inLen + 256, () => e.bv_transform_html(inPtr, inLen, outPtr, outCap));
    },

    transformCssBytes: (urlStr, rawBuf) => {
      const auxLen = writeAuxStr(urlStr);
      const inLen = writeInBuf(rawBuf);
      return callOutRetry(inLen * 2 + auxLen + 512, () => e.bv_transform_css(auxPtr, auxLen, inPtr, inLen, outPtr, outCap));
    },

    transformCssModuleBytes: (urlStr, rawBuf) => {
      const auxLen = writeAuxStr(urlStr);
      const inLen = writeInBuf(rawBuf);
      return callOutRetry(inLen * 3 + auxLen + 1024, () => e.bv_transform_css_module(auxPtr, auxLen, inPtr, inLen, outPtr, outCap));
    },

    transformCssInlineBytes: (rawBuf) => {
      const inLen = writeInBuf(rawBuf);
      return callOutRetry(inLen * 2 + 64, () => e.bv_transform_css_inline(inPtr, inLen, outPtr, outCap));
    },

    transformJsonBytes: (rawBuf) => {
      const inLen = writeInBuf(rawBuf);
      return callOutRetry(inLen + 64, () => e.bv_transform_json(inPtr, inLen, outPtr, outCap));
    },

    transformJsxBytes: (rawBuf) => {
      const inLen = writeInBuf(rawBuf);
      return callOutRetry(inLen * 3 + 512, () => e.bv_transform_jsx(inPtr, inLen, outPtr, outCap));
    },

    stripAndScanTs: (rawBuf) => {
      const inLen = writeInBuf(rawBuf);
      return callPackedRetry(inLen + 256, () => e.bv_strip_and_scan_ts(inPtr, inLen, outPtr, outCap, spanPtr, spanCap));
    },

    transformTsxAndScan: (rawBuf) => {
      const inLen = writeInBuf(rawBuf);
      return callPackedRetry(inLen * 3 + 512, () => e.bv_transform_tsx(inPtr, inLen, outPtr, outCap, spanPtr, spanCap));
    },

    scanImportsBin: (rawBuf) => {
      const inLen = writeInBuf(rawBuf);
      for (let attempt = 0; attempt < 6; attempt++) {
        const spanCount = e.bv_scan_imports_bin(inPtr, inLen, spanPtr, spanCap);
        refreshViews();
        if (spanCount >= 0) {
          if (spanCount * 8 > spanCap) throw new RangeError("Invalid WASM span count");
          const spanU32Base = spanPtr >>> 2;
          const spans = new Uint32Array(spanCount * 2);
          if (spanCount > 0) {
            spans.set(memU32.subarray(spanU32Base, spanU32Base + spanCount * 2));
          }
          return { codeView: rawBuf, spanCount, spansU32: spans, spanU32Base: 0 };
        }
        if (spanCap >= MAX_WASM_SPANS) break;
        ensureSpan(Math.min(MAX_WASM_SPANS, spanCap * 2));
      }
      throw new RangeError("WASM import span buffer exceeded maximum capacity");
    },

    resolvePkgEntry: (pkgBuf, subpath) => {
      const inLen = writeInBuf(pkgBuf);
      const auxLen = writeAuxStr(subpath);
      const buf = callOutRetry(256, () => e.bv_resolve_pkg_entry(inPtr, inLen, auxPtr, auxLen, outPtr, outCap));
      return decoder.decode(buf);
    },

    contentType: (urlPath) => {
      const auxLen = writeAuxStr(urlPath);
      const buf = callOutRetry(128, () => e.bv_content_type(auxPtr, auxLen, outPtr, outCap));
      return decoder.decode(buf);
    },
  };
}

const RESERVED_HEADER_NAMES = new Set([
  "content-length",
  "transfer-encoding",
  "connection",
  "keep-alive",
  "upgrade",
]);
const HEADER_NAME_RE = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;

function sanitizeExtraHeaders(headersObj) {
  let out = "";
  for (const [k, v] of Object.entries(headersObj || {})) {
    if (!HEADER_NAME_RE.test(k)) continue;
    if (RESERVED_HEADER_NAMES.has(k.toLowerCase())) continue;
    const val = String(v);
    if (/[\r\n\0]/.test(val)) continue;
    out += `${k}: ${val}\r\n`;
  }
  return out;
}

// Builds origin-independent wire response (UTF-8 safe header encoding; Vary: Origin + nosniff).
function buildWireResponse(status, contentType, bodyBuf, extraHeaders = "", closeConn = false) {
  const safeCt = String(contentType || "application/octet-stream").replace(/[\r\n\0]/g, "");
  const conn = closeConn ? "close" : "keep-alive";
  const hdrBuf = Buffer.from(
    `HTTP/1.1 ${status}\r\nContent-Type: ${safeCt}\r\nContent-Length: ${bodyBuf.length}\r\nCache-Control: no-cache\r\nX-Content-Type-Options: nosniff\r\nVary: Origin\r\n${extraHeaders}Connection: ${conn}\r\n\r\n`,
    "utf8"
  );
  return Buffer.concat([hdrBuf, bodyBuf]);
}

function finalizeWireForRequest(baseWire, allowedOrigin, isHead, closeConn) {
  if (!allowedOrigin && !isHead && !closeConn) return baseWire;
  const hdrEnd = baseWire.indexOf("\r\n\r\n");
  if (hdrEnd === -1) return baseWire;
  let hdrStr = baseWire.subarray(0, hdrEnd).toString("utf8");
  if (closeConn) {
    hdrStr = hdrStr.replace(/\r\nConnection: keep-alive$/i, "\r\nConnection: close");
  }
  if (allowedOrigin) {
    hdrStr += `\r\nAccess-Control-Allow-Origin: ${allowedOrigin}`;
  }
  const hdrBuf = Buffer.from(hdrStr + "\r\n\r\n", "utf8");
  if (isHead) return hdrBuf;
  return Buffer.concat([hdrBuf, baseWire.subarray(hdrEnd + 4)]);
}

const NOT_FOUND_WIRE = buildWireResponse("404 Not Found", "text/plain; charset=utf-8", Buffer.from("Not Found"));
const FORBIDDEN_WIRE = buildWireResponse("403 Forbidden", "text/plain; charset=utf-8", Buffer.from("Forbidden"));
const BAD_REQ_WIRE = buildWireResponse("400 Bad Request", "text/plain; charset=utf-8", Buffer.from("Bad Request"), "", true);
const HEADER_TOO_LARGE_WIRE = buildWireResponse("431 Request Header Fields Too Large", "text/plain; charset=utf-8", Buffer.from("Request Header Fields Too Large"), "", true);
const METHOD_NOT_ALLOWED_WIRE = buildWireResponse("405 Method Not Allowed", "text/plain; charset=utf-8", Buffer.from("Method Not Allowed"), "", true);
const SERVER_ERR_WIRE = buildWireResponse("500 Internal Server Error", "text/plain; charset=utf-8", Buffer.from("Internal Server Error"));
const BAD_GATEWAY_WIRE = buildWireResponse("502 Bad Gateway", "text/plain; charset=utf-8", Buffer.from("Bad Gateway"));

const IS_WEBCONTAINER = Boolean(process.versions && process.versions.webcontainer);
function safeSocketWrite(socket, data) {
  if (!IS_WEBCONTAINER) {
    socket.write(data);
    return;
  }
  const buf = typeof data === "string" ? Buffer.from(data, "utf8") : data;
  // WebContainer net.Socket may transmit the entire backing ArrayBuffer of a pooled Buffer;
  // copy into an exact-sized unpooled Uint8Array so byteOffset === 0 and byteLength === buffer.byteLength.
  if (buf.byteOffset !== 0 || buf.byteLength !== buf.buffer.byteLength) {
    const exact = new Uint8Array(buf.byteLength);
    exact.set(buf);
    socket.write(exact);
  } else {
    socket.write(buf);
  }
}

const ASSET_EXT_RE = /\.(svg|png|jpe?g|webp|gif|ico|woff2?|ttf|mp4|webm|mp3|wav|pdf)$/i;

// Vite 6.0.9+ defaultAllowedOrigins (CVE-2025-24010)
const DEFAULT_ALLOWED_ORIGIN_RE = /^https?:\/\/(?:(?:[^:/?#@]+\.)?localhost|127\.0\.0\.1|\[::1\])(?::\d{1,5})?$/i;

function isOriginAllowed(origin, corsOpt) {
  if (!origin || /[\r\n\0]/.test(origin)) return null;
  if (corsOpt === false) return null;
  if (corsOpt === true || corsOpt === undefined) {
    return DEFAULT_ALLOWED_ORIGIN_RE.test(origin) ? origin : null;
  }
  if (typeof corsOpt === "object") {
    const o = corsOpt.origin;
    if (o === false) return null;
    if (o === "*") return "*";
    if (o === true || o === undefined) {
      return DEFAULT_ALLOWED_ORIGIN_RE.test(origin) ? origin : null;
    }
    if (typeof o === "string") return o === origin ? origin : null;
    if (o instanceof RegExp) return o.test(origin) ? origin : null;
    if (Array.isArray(o)) {
      for (const item of o) {
        if (typeof item === "string" && item === origin) return origin;
        if (item instanceof RegExp && item.test(origin)) return origin;
      }
      return null;
    }
  }
  return null;
}

const IPV4_RE = /^(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)$/;
const IPV6_BRACKET_RE = /^\[([0-9a-f:.]+)\](?::\d{1,5})?$/i;

function isHostAllowed(hostHeader, allowedHosts) {
  if (allowedHosts === true) return true;
  if (hostHeader === undefined) return true;
  const h = hostHeader.trim().toLowerCase();
  if (!h || /[/?#@\s\r\n\0]/.test(h)) return false;

  if (h.startsWith("[")) {
    return IPV6_BRACKET_RE.test(h);
  }
  const colon = h.indexOf(":");
  const hostname = colon === -1 ? h : h.slice(0, colon);
  if (colon !== -1 && !/^\d{1,5}$/.test(h.slice(colon + 1))) return false;
  if (hostname === "localhost" || hostname.endsWith(".localhost") || IPV4_RE.test(hostname)) {
    return true;
  }
  if (Array.isArray(allowedHosts)) {
    for (const entry of allowedHosts) {
      const al = String(entry).trim().toLowerCase();
      if (!al) continue;
      if (al.startsWith(".")) {
        if (hostname === al.slice(1) || hostname.endsWith(al)) return true;
      } else if (hostname === al) {
        return true;
      }
    }
  }
  return false;
}

function validateAndNormalizeUrlPath(rawUrl) {
  if (!rawUrl || typeof rawUrl !== "string" || !rawUrl.startsWith("/")) return null;
  const qIdx = rawUrl.indexOf("?");
  const rawPath = qIdx === -1 ? rawUrl : rawUrl.slice(0, qIdx);
  const query = qIdx === -1 ? "" : rawUrl.slice(qIdx + 1);
  if (/[\x00-\x1f\x7f#\\]/.test(rawPath)) return null;
  if (/[\x00-\x1f\x7f#]/.test(query)) return null;
  // Reject percent-encoded traversal / separators / NUL in path
  if (/%00|%2e|%2f|%5c/i.test(rawPath)) return null;
  return { rawPath, query };
}

function isPathWithin(candidate, parentDir) {
  const rel = path.relative(path.resolve(parentDir), path.resolve(candidate));
  return rel === "" || (rel !== ".." && !rel.startsWith(".." + path.sep) && !path.isAbsolute(rel));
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
    // Expand simple brace groups like `*.{crt,pem,key}`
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
      if (hasSlash) {
        regexes.push(new RegExp(`(?:^|/)${reStr}$`, "i"));
      } else {
        // Basename / segment matcher at any depth
        regexes.push(new RegExp(`(?:^|/)${reStr}(?:/|$)`, "i"));
      }
    }
  }
  // Always deny Blood-Vite internal temp/cache config files
  regexes.push(/(?:^|\/)\.blood-vite-cfg-/i);
  regexes.push(/(?:^|\/)\.blood-vite\/config-cache\.json$/i);
  return (target) => {
    const norm = String(target).replace(/\\/g, "/");
    return regexes.some((re) => re.test(norm));
  };
}

function isBare(spec) {
  return spec && !spec.startsWith("/") && !spec.startsWith("./") && !spec.startsWith("../")
    && !spec.startsWith("http://") && !spec.startsWith("https://") && !spec.startsWith("data:")
    && !spec.startsWith("node:") && !spec.startsWith("file:") && !spec.startsWith("//")
    && !spec.startsWith("/@");
}

function parseBare(spec) {
  if (spec.startsWith("@")) {
    const parts = spec.split("/");
    if (parts.length < 2 || !parts[1] || parts[1] === "." || parts[1] === "..") {
      return { pkg: "", subpath: "" };
    }
    return { pkg: `${parts[0]}/${parts[1]}`, subpath: parts.slice(2).join("/") };
  }
  const idx = spec.indexOf("/");
  if (idx === -1) return { pkg: spec, subpath: "" };
  return { pkg: spec.slice(0, idx), subpath: spec.slice(idx + 1) };
}

function isSafePkgRel(rel) {
  if (!rel || rel.startsWith("/") || rel.startsWith("\\") || /[\x00-\x1f\x7f\\:]/.test(rel)) return false;
  const parts = rel.split("/");
  return !parts.some((p) => p === "..");
}

function encodeWsTextFrame(text) {
  const payload = Buffer.from(text, "utf8");
  const len = payload.length;
  if (len < 126) return Buffer.concat([Buffer.from([0x81, len]), payload]);
  if (len <= 65535) {
    const header = Buffer.alloc(4);
    header[0] = 0x81;
    header[1] = 126;
    header.writeUInt16BE(len, 2);
    return Buffer.concat([header, payload]);
  }
  const header = Buffer.alloc(10);
  header[0] = 0x81;
  header[1] = 127;
  header.writeBigUInt64BE(BigInt(len), 2);
  return Buffer.concat([header, payload]);
}

function applyJsDefines(code, defineMap) {
  const entries = Object.entries(defineMap)
    .filter(([k]) => typeof k === "string" && k.length > 0)
    .map(([k, v]) => [k, typeof v === "string" ? v : JSON.stringify(v)]);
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

function parseHttpHeaders(headerBlock) {
  const headers = Object.create(null);
  let hostCount = 0;
  let clCount = 0;
  let contentLength = 0;
  let hasTe = false;
  let badFraming = false;

  const lines = headerBlock.split("\r\n");
  for (let i = 1; i < lines.length; i++) {
    const line = lines[i];
    if (!line) continue;
    const colon = line.indexOf(":");
    if (colon <= 0) {
      badFraming = true;
      continue;
    }
    const rawName = line.slice(0, colon);
    if (!HEADER_NAME_RE.test(rawName)) {
      badFraming = true;
      continue;
    }
    const name = rawName.toLowerCase();
    const val = line.slice(colon + 1).trim();
    if (name === "host") {
      hostCount++;
      headers.host = val;
    } else if (name === "content-length") {
      clCount++;
      if (!/^\d+$/.test(val)) {
        badFraming = true;
      } else {
        const parsed = Number(val);
        if (!Number.isSafeInteger(parsed) || clCount > 1) {
          badFraming = true;
        }
        contentLength = parsed;
      }
      headers["content-length"] = val;
    } else if (name === "transfer-encoding") {
      hasTe = true;
      headers["transfer-encoding"] = val;
    } else {
      headers[name] = headers[name] ? `${headers[name]}, ${val}` : val;
    }
  }
  if (hostCount > 1 || (hasTe && clCount > 0)) {
    badFraming = true;
  }
  return { headers, hostCount, contentLength, hasTe, badFraming };
}

function timingSafeTokenEqual(a, b) {
  if (!a || !b || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

// Drop-in Vite `createServer(inlineConfig)` returning a ViteDevServer object!
export async function createServer(inlineConfig = {}) {
  const t0 = performance.now();
  const core = loadBloodCoreSync();
  const config = await resolveConfig(inlineConfig, "serve", inlineConfig.mode || "development", core);
  const absRoot = config.root;
  const wsToken = randomHex(16);
  const plugins = new PluginContainer(config.plugins);
  const hasDefines = Object.keys(config.define).length > 0;
  const hasAliases = config.resolve.alias.length > 0;
  const envPreamble = `import.meta.env = ${JSON.stringify(config.env)};\n`;
  const extraHeadersStr = sanitizeExtraHeaders(config.server.headers);
  const isDenied = compileDenyMatcher(config.server.fs.deny);
  const fsAllowDirs = (config.server.fs.allow || [absRoot]).map((d) => {
    try { return fs.realpathSync.native(d); } catch { return path.resolve(d); }
  });
  // Allow resolved `<root>/node_modules` directory (e.g. symlinked monorepo node_modules)
  // without exempting arbitrary symlinks inside node_modules to outside paths.
  try {
    const nmReal = fs.realpathSync.native(path.join(absRoot, "node_modules"));
    if (!fsAllowDirs.includes(nmReal)) fsAllowDirs.push(nmReal);
  } catch {}
  const fsAllowLexical = (config.server.fs.allow || [absRoot]).map((d) => path.resolve(d));
  const realPublicDir = config.publicDir
    ? (() => { try { return fs.realpathSync.native(config.publicDir); } catch { return path.resolve(config.publicDir); } })()
    : null;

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

  function cacheSet(key, val) {
    if (wireCache.size >= 4096) wireCache.clear();
    wireCache.set(key, val);
  }

  const realDirCache = new Map();
  function cachedRealpathDir(dir) {
    let hit = realDirCache.get(dir);
    if (hit !== undefined) return hit;
    try { hit = fs.realpathSync.native(dir); } catch { hit = null; }
    if (realDirCache.size >= 2048) realDirCache.clear();
    realDirCache.set(dir, hit);
    return hit;
  }

  function isDiskPathAllowed(diskPath) {
    const resolved = path.resolve(diskPath);
    if (isDenied(resolved)) return false;
    if (!config.server.fs.strict) return true;
    const lexicalOk = fsAllowLexical.some((dir) => isPathWithin(resolved, dir));
    if (!lexicalOk) return false;
    // Fast check parent dir realpath (cached) + lstat on file only if needed
    const dirToCheck = resolved === absRoot ? resolved : path.dirname(resolved);
    const parentReal = cachedRealpathDir(dirToCheck);
    if (parentReal) {
      if (isDenied(parentReal)) return false;
      if (!fsAllowDirs.some((dir) => isPathWithin(parentReal, dir))) {
        return false;
      }
    }
    try {
      const lst = fs.lstatSync(resolved);
      if (lst.isSymbolicLink()) {
        const real = fs.realpathSync.native(resolved);
        if (isDenied(real)) return false;
        if (!fsAllowDirs.some((dir) => isPathWithin(real, dir))) {
          return false;
        }
      }
    } catch {}
    return true;
  }

  function resolveAllowedDiskPath(normUrlPath) {
    if (isDenied(normUrlPath)) return { denied: true, diskPath: null };
    if (normUrlPath.startsWith("/@fs/")) {
      const rawAbs = normUrlPath.slice(4);
      const absTarget = path.resolve(rawAbs);
      if (!isDiskPathAllowed(absTarget)) {
        return { denied: true, diskPath: null };
      }
      return { denied: false, diskPath: absTarget };
    }
    const rel = normUrlPath.startsWith("/") ? normUrlPath.slice(1) : normUrlPath;
    const candidate = path.resolve(absRoot, rel);
    if (!isPathWithin(candidate, absRoot)) {
      return { denied: true, diskPath: null };
    }
    if (!isDiskPathAllowed(candidate)) {
      return { denied: true, diskPath: null };
    }
    return { denied: false, diskPath: candidate };
  }

  // Vite-compatible ModuleGraph
  const urlToNode = new Map();
  const fileToNodes = new Map();
  const moduleGraph = {
    urlToModuleMap: urlToNode,
    fileToModulesMap: fileToNodes,
    getModuleByUrl(url) { return urlToNode.get(url); },
    getModulesByFile(file) { return fileToNodes.get(file); },
    ensureEntryFromUrl(url) {
      let node = urlToNode.get(url);
      if (!node) {
        const res = resolveAllowedDiskPath(url);
        const file = res.diskPath || "";
        node = { url, id: file, file, importers: new Set(), importedModules: new Set(), lastHMRTimestamp: 0 };
        urlToNode.set(url, node);
        if (file) {
          if (!fileToNodes.has(file)) fileToNodes.set(file, new Set());
          fileToNodes.get(file).add(node);
        }
      }
      return node;
    },
    invalidateModule(mod) {
      if (!mod) return;
      wireCache.delete(mod.url);
      mod.lastHMRTimestamp = Date.now();
    },
    invalidateAll() {
      wireCache.clear();
    },
  };

  // Vite-compatible WebSocketServer API
  const ws = {
    clients: wsClients,
    send(payload) {
      const json = typeof payload === "string" ? payload : JSON.stringify(payload);
      const frame = encodeWsTextFrame(json);
      for (const s of wsClients) {
        if (s.destroyed || !s.writable) {
          wsClients.delete(s);
          continue;
        }
        if (s.writableLength > 4 * 1024 * 1024) {
          wsClients.delete(s);
          s.destroy();
          continue;
        }
        try { safeSocketWrite(s, frame); } catch { wsClients.delete(s); }
      }
    },
    on(event, fn) {
      if (!wsListeners.has(event)) wsListeners.set(event, new Set());
      wsListeners.get(event).add(fn);
    },
    off(event, fn) {
      wsListeners.get(event)?.delete(fn);
    },
  };

  const watcher = {
    on(event, fn) {
      if (!watcherListeners.has(event)) watcherListeners.set(event, new Set());
      watcherListeners.get(event).add(fn);
      return this;
    },
    off(event, fn) {
      watcherListeners.get(event)?.delete(fn);
      return this;
    },
    add() {},
    unwatch() {},
  };

  function emitWatch(event, file) {
    for (const fn of watcherListeners.get(event) || []) {
      try { fn(file); } catch {}
    }
  }

  function fileExistsCached(urlPath) {
    const dirUrl = path.posix.dirname(urlPath);
    const leaf = path.posix.basename(urlPath);
    let set = dirCache.get(dirUrl);
    if (!set) {
      const diskDir = dirUrl === "/" ? absRoot : path.join(absRoot, dirUrl.slice(1));
      set = new Set();
      try {
        for (const name of fs.readdirSync(diskDir)) set.add(name);
      } catch {}
      if (dirCache.size >= 4096) dirCache.clear();
      dirCache.set(dirUrl, set);
    }
    return set.has(leaf);
  }

  function applyAliases(spec) {
    for (const a of config.resolve.alias) {
      if (typeof a.find === "string") {
        if (spec === a.find) return a.replacement;
        if (a.find.endsWith("/") && spec.startsWith(a.find)) return a.replacement + spec.slice(a.find.length);
        if (spec.startsWith(a.find + "/")) return a.replacement + spec.slice(a.find.length);
      } else if (a.find instanceof RegExp && a.find.test(spec)) {
        return spec.replace(a.find, a.replacement);
      }
    }
    return spec;
  }

  function findNodeModulePkg(pkgName) {
    if (!isSafePkgRel(pkgName)) return null;
    let dir = absRoot;
    const stopRoot = fsAllowLexical[0] || absRoot;
    while (true) {
      const cand = path.join(dir, "node_modules", pkgName);
      if (isPathWithin(cand, path.join(dir, "node_modules")) && fs.existsSync(cand)) return cand;
      if (!isPathWithin(dir, stopRoot) || path.resolve(dir) === path.resolve(stopRoot)) break;
      const parent = path.dirname(dir);
      if (parent === dir) break;
      dir = parent;
    }
    return null;
  }

  function resolveSpecifierSync(importerUrl, rawSpec) {
    const spec = hasAliases ? applyAliases(rawSpec) : rawSpec;
    if (
      spec.startsWith("http://") || spec.startsWith("https://") || spec.startsWith("//") ||
      spec.startsWith("data:") || spec.startsWith("node:") || spec.startsWith("file:") ||
      spec.startsWith("/@")
    ) {
      return spec;
    }

    if (isBare(spec)) {
      const hit = pkgCache.get(spec);
      if (hit) return hit;
      if (isSafeDepSpec(spec)) {
        const flatCached = depsCache.getCachedUrl(spec);
        if (flatCached) {
          pkgCache.set(spec, flatCached);
          return flatCached;
        }
      }
      const { pkg, subpath } = parseBare(spec);
      if (!pkg || !isSafePkgRel(pkg) || (subpath && !isSafePkgRel(subpath))) {
        return spec;
      }
      const pkgDir = findNodeModulePkg(pkg);
      if (pkgDir) {
        let entry = subpath || "index.js";
        try {
          const pkgJson = fs.readFileSync(path.join(pkgDir, "package.json"));
          entry = core.resolvePkgEntry(pkgJson, subpath);
        } catch {}
        if (!entry || !isSafePkgRel(entry)) {
          return spec;
        }
        const fullTarget = path.resolve(pkgDir, entry);
        if (!isPathWithin(fullTarget, pkgDir) || !isDiskPathAllowed(fullTarget)) {
          return spec;
        }
        const relToRoot = path.relative(absRoot, fullTarget).replace(/\\/g, "/");
        const insideRoot = isPathWithin(fullTarget, absRoot);
        const rawUrl = insideRoot ? "/" + relToRoot : `/@fs/${fullTarget.replace(/\\/g, "/")}`;
        const url = insideRoot ? depsCache.tryCacheSingleFileDep(spec, fullTarget, rawUrl) : rawUrl;
        if (pkgCache.size >= 4096) pkgCache.clear();
        pkgCache.set(spec, url);
        return url;
      }
      const fallback = path.posix.normalize(`/node_modules/${pkg}/${subpath || "index.js"}`);
      if (!fallback.startsWith("/node_modules/")) return spec;
      pkgCache.set(spec, fallback);
      return fallback;
    }

    let base;
    if (path.isAbsolute(spec) && isPathWithin(spec, absRoot)) {
      base = path.posix.normalize("/" + path.relative(absRoot, spec).replace(/\\/g, "/"));
    } else if (spec.startsWith("/")) {
      base = path.posix.normalize(spec);
    } else {
      base = path.posix.normalize(path.posix.join(path.posix.dirname(importerUrl), spec));
    }

    if (ASSET_EXT_RE.test(base) && !base.includes("?")) {
      return `${base}?import`;
    }
    if (fileExistsCached(base)) return base;
    for (const ext of [".ts", ".tsx", ".mts", ".js", ".jsx", ".mjs"]) {
      const c = base + ext;
      if (fileExistsCached(c)) return c;
    }
    for (const idx of ["/index.ts", "/index.tsx", "/index.js", "/index.mjs"]) {
      const c = base + idx;
      if (fileExistsCached(c)) return c;
    }
    return base;
  }

  function stripBase(urlPath) {
    if (config.base.length > 1 && urlPath.startsWith(config.base)) {
      return urlPath.slice(config.base.length - 1) || "/";
    }
    return urlPath;
  }

  function getClientWire() {
    if (!clientWire) {
      const rawClient = core.viteClientBytes().toString("utf8").replace("__BLOOD_VITE_WS_TOKEN__", wsToken);
      clientWire = buildWireResponse("200 OK", "text/javascript; charset=utf-8", Buffer.from(rawClient, "utf8"), extraHeadersStr);
    }
    return clientWire;
  }

  async function transformIndexHtml(url, html) {
    let out = replaceHtmlEnv(html, config.env);
    if (plugins.hasTransformIndexHtml) {
      out = await plugins.transformIndexHtml(out, { path: url, filename: path.join(absRoot, "index.html"), server: viteServer });
    }
    return core.transformHtmlBytes(Buffer.from(out, "utf8")).toString("utf8");
  }

  function handleRequestSync(rawUrl, acceptsHtml) {
    const parsed = validateAndNormalizeUrlPath(rawUrl);
    if (!parsed) return BAD_REQ_WIRE;
    const clean = path.posix.normalize(stripBase(parsed.rawPath));
    const query = parsed.query;

    if (clean === "/@vite/client") {
      return getClientWire();
    }

    if (clean === "/@vite/env") {
      const defines = JSON.stringify(config.define || {});
      const envCode = `const context = typeof globalThis !== "undefined" ? globalThis : (typeof self !== "undefined" ? self : window);\nconst defines = ${defines};\nObject.keys(defines).forEach((key) => {\n  const segments = key.split(".");\n  let target = context;\n  for (let i = 0; i < segments.length; i++) {\n    const seg = segments[i];\n    if (i === segments.length - 1) { target[seg] = defines[key]; }\n    else { target = target[seg] || (target[seg] = {}); }\n  }\n});\n`;
      return buildWireResponse("200 OK", "text/javascript; charset=utf-8", Buffer.from(envCode, "utf8"), extraHeadersStr);
    }

    // Central server.fs.deny + server.fs.allow check BEFORE cache, query modifiers, or disk reads!
    const access = resolveAllowedDiskPath(clean);
    if (access.denied) {
      return FORBIDDEN_WIRE;
    }
    const diskPath = access.diskPath;

    const isRaw = query === "raw" || query.startsWith("raw&") || query.includes("&raw");
    const isUrl = query === "url" || query.startsWith("url&") || query.includes("&url");
    const isDirect = query === "direct" || query.startsWith("direct&") || query.includes("&direct");
    const isInline = query === "inline" || query.startsWith("inline&") || query.includes("&inline");
    const isImport = query === "import" || query.startsWith("import&") || query.includes("&import");
    const cacheable = !isRaw && !isUrl && !isDirect && !isInline && !isImport;

    if (cacheable) {
      const hit = wireCache.get(clean);
      if (hit) return hit;
    }

    if (clean === "/" || clean === "/index.html") {
      try {
        let html = fs.readFileSync(path.join(absRoot, "index.html"), "utf8");
        html = replaceHtmlEnv(html, config.env);
        const body = core.transformHtmlBytes(Buffer.from(html, "utf8"));
        const wire = buildWireResponse("200 OK", "text/html; charset=utf-8", body, extraHeadersStr);
        cacheSet(clean, wire);
        return wire;
      } catch {
        return NOT_FOUND_WIRE;
      }
    }

    if (isUrl || (isImport && ASSET_EXT_RE.test(clean))) {
      return buildWireResponse("200 OK", "text/javascript; charset=utf-8", Buffer.from(`export default ${JSON.stringify(clean)};\n`), extraHeadersStr);
    }

    let raw;
    try {
      raw = fs.readFileSync(diskPath);
    } catch {
      if (config.publicDir && !clean.startsWith("/@fs/")) {
        const pubPath = path.resolve(config.publicDir, clean.slice(1));
        if (isPathWithin(pubPath, config.publicDir) && !isDenied(pubPath)) {
          let realOk = true;
          try {
            const realPub = fs.realpathSync.native(pubPath);
            if ((realPublicDir && !isPathWithin(realPub, realPublicDir)) || isDenied(realPub)) realOk = false;
          } catch {
            realOk = false;
          }
          if (realOk) {
            try {
              const pubBytes = fs.readFileSync(pubPath);
              return buildWireResponse("200 OK", core.contentType(clean), pubBytes, extraHeadersStr);
            } catch {}
          }
        }
      }
      if (acceptsHtml && !clean.includes(".")) {
        try {
          let html = fs.readFileSync(path.join(absRoot, "index.html"), "utf8");
          html = replaceHtmlEnv(html, config.env);
          return buildWireResponse("200 OK", "text/html; charset=utf-8", core.transformHtmlBytes(Buffer.from(html, "utf8")), extraHeadersStr);
        } catch {}
      }
      return NOT_FOUND_WIRE;
    }

    if (isRaw) {
      return buildWireResponse("200 OK", "text/javascript; charset=utf-8", Buffer.from(`export default ${JSON.stringify(raw.toString("utf8"))};\n`), extraHeadersStr);
    }

    if (clean.endsWith(".css") && !isDirect) {
      const body = isInline
        ? core.transformCssInlineBytes(raw)
        : clean.endsWith(".module.css")
          ? core.transformCssModuleBytes(clean, raw)
          : core.transformCssBytes(clean, raw);
      const wire = buildWireResponse("200 OK", "text/javascript; charset=utf-8", body, extraHeadersStr);
      if (cacheable) cacheSet(clean, wire);
      return wire;
    }

    if (clean.endsWith(".json") && !isDirect) {
      let body;
      try {
        body = core.transformJsonBytes(raw);
      } catch {
        return SERVER_ERR_WIRE;
      }
      const wire = buildWireResponse("200 OK", "text/javascript; charset=utf-8", body, extraHeadersStr);
      if (cacheable) cacheSet(clean, wire);
      return wire;
    }

    const isTs = clean.endsWith(".ts") || clean.endsWith(".tsx") || clean.endsWith(".mts");
    const isJsx = clean.endsWith(".jsx") || clean.endsWith(".tsx");
    const isJs = isTs || clean.endsWith(".js") || clean.endsWith(".mjs") || clean.endsWith(".jsx");

    if (isJs) {
      let codeInput = raw;
      if (clean.startsWith("/node_modules/")) {
        const str = raw.toString("utf8");
        const wrapped = wrapCjsModuleIfNeeded(str, clean);
        if (wrapped !== str) codeInput = Buffer.from(wrapped, "utf8");
      }
      if (raw.includes("import.meta.glob")) {
        codeInput = Buffer.from(expandImportMetaGlob(codeInput.toString("utf8"), diskPath, absRoot), "utf8");
      }

      const { codeView, spanCount, spansU32, spanU32Base } = isTs && isJsx
        ? core.transformTsxAndScan(codeInput)
        : isTs
          ? core.stripAndScanTs(codeInput)
          : isJsx
            ? core.scanImportsBin(core.transformJsxBytes(codeInput))
            : core.scanImportsBin(codeInput);

      const codeLen = codeView.length;
      const needsEnv = Buffer.prototype.indexOf.call(codeView, "import.meta.env") !== -1;

      // Validate spans before rewriting
      const validSpans = [];
      let prevEnd = 0;
      for (let i = 0; i < spanCount; i++) {
        const s = spansU32[spanU32Base + i * 2];
        const en = spansU32[spanU32Base + i * 2 + 1];
        if (s >= prevEnd && s <= en && en <= codeLen) {
          validSpans.push([s, en]);
          prevEnd = en;
        }
      }

      if (!hasDefines && !needsEnv) {
        let bodyBuf;
        if (validSpans.length === 0) {
          bodyBuf = Buffer.isBuffer(codeView) ? codeView : Buffer.from(codeView);
        } else {
          const chunks = [];
          let cursor = 0;
          for (const [s, en] of validSpans) {
            if (s > cursor) chunks.push(codeView.subarray(cursor, s));
            const rawSpec = decoder.decode(codeView.subarray(s, en));
            chunks.push(Buffer.from(resolveSpecifierSync(clean, rawSpec), "utf8"));
            cursor = en;
          }
          if (cursor < codeLen) chunks.push(codeView.subarray(cursor, codeLen));
          bodyBuf = Buffer.concat(chunks);
        }
        const wire = buildWireResponse("200 OK", "text/javascript; charset=utf-8", bodyBuf, extraHeadersStr);
        if (cacheable) cacheSet(clean, wire);
        return wire;
      }

      let codeStr;
      if (validSpans.length === 0) {
        codeStr = decoder.decode(codeView);
      } else {
        const parts = [];
        let cursor = 0;
        for (const [s, en] of validSpans) {
          parts.push(decoder.decode(codeView.subarray(cursor, s)));
          const rawSpec = decoder.decode(codeView.subarray(s, en));
          parts.push(resolveSpecifierSync(clean, rawSpec));
          cursor = en;
        }
        parts.push(decoder.decode(codeView.subarray(cursor, codeLen)));
        codeStr = parts.join("");
      }

      if (hasDefines) codeStr = applyJsDefines(codeStr, config.define);
      if (needsEnv) codeStr = envPreamble + codeStr;

      const wire = buildWireResponse("200 OK", "text/javascript; charset=utf-8", Buffer.from(codeStr, "utf8"), extraHeadersStr);
      if (cacheable) cacheSet(clean, wire);
      return wire;
    }

    return buildWireResponse("200 OK", core.contentType(clean), raw, extraHeadersStr);
  }

  async function handleProxyRequest(method, rawUrl, reqHeaders, reqBody) {
    if (!config.server.proxy) return null;
    for (const [prefix, rule] of Object.entries(config.server.proxy)) {
      const matched = prefix.startsWith("^") ? new RegExp(prefix).test(rawUrl) : rawUrl.startsWith(prefix);
      if (!matched) continue;
      const targetBase = typeof rule === "string" ? rule : rule.target;
      const parsedTarget = new URL(targetBase);
      const rewritten = typeof rule === "object" && typeof rule.rewrite === "function" ? rule.rewrite(rawUrl) : rawUrl;
      // Prevent protocol-relative origin override (`//evil.example/...`) or scheme injection!
      if (typeof rewritten !== "string" || !rewritten.startsWith("/") || rewritten.startsWith("//") || rewritten.startsWith("/\\")) {
        return BAD_REQ_WIRE;
      }
      const targetUrl = new URL(rewritten, parsedTarget.origin);
      if (targetUrl.origin !== parsedTarget.origin) {
        return FORBIDDEN_WIRE;
      }
      const outHeaders = {};
      for (const [k, v] of Object.entries(reqHeaders || {})) {
        const lk = k.toLowerCase();
        if (lk === "connection" || lk === "keep-alive" || lk === "transfer-encoding" || lk === "upgrade") continue;
        outHeaders[k] = v;
      }
      if (typeof rule === "object" && rule.changeOrigin) {
        outHeaders.host = targetUrl.host;
      }
      try {
        const init = {
          method,
          headers: outHeaders,
          redirect: "manual",
          signal: AbortSignal.timeout(30000),
        };
        if (reqBody && reqBody.length > 0 && method !== "GET" && method !== "HEAD") {
          init.body = reqBody;
        }
        const proxyRes = await fetch(targetUrl, init);
        const bodyBuf = Buffer.from(await proxyRes.arrayBuffer());
        const ct = proxyRes.headers.get("content-type") || "application/octet-stream";
        let proxyExtra = extraHeadersStr;
        const loc = proxyRes.headers.get("location");
        if (loc && !/[\r\n\0]/.test(loc)) proxyExtra += `Location: ${loc}\r\n`;
        const setCookie = proxyRes.headers.get("set-cookie");
        if (setCookie && !/[\r\n\0]/.test(setCookie)) proxyExtra += `Set-Cookie: ${setCookie}\r\n`;
        return buildWireResponse(`${proxyRes.status} ${proxyRes.statusText || "OK"}`, ct, bodyBuf, proxyExtra);
      } catch {
        return BAD_GATEWAY_WIRE;
      }
    }
    return null;
  }

  async function runConnectMiddlewares(method, rawUrl, reqHeaders) {
    if (middlewares.length === 0) return null;
    for (const mw of middlewares) {
      let ended = false;
      let statusCode = 200;
      const resHeaders = {};
      const chunks = [];
      const req = { method, url: rawUrl, originalUrl: rawUrl, headers: reqHeaders };
      const res = {
        get statusCode() { return statusCode; },
        set statusCode(v) { statusCode = v; },
        setHeader(k, v) { resHeaders[String(k).toLowerCase()] = String(v); },
        getHeader(k) { return resHeaders[String(k).toLowerCase()]; },
        writeHead(code, hdrs) {
          statusCode = code;
          if (hdrs) for (const [k, v] of Object.entries(hdrs)) resHeaders[k.toLowerCase()] = String(v);
          return res;
        },
        write(c) { chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(String(c))); return true; },
        end(c) {
          if (c !== undefined) chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(String(c)));
          ended = true;
        },
      };
      let nextCalled = false;
      await new Promise((resolve, reject) => {
        try {
          const ret = mw(req, res, (err) => {
            if (err) reject(err);
            else { nextCalled = true; resolve(); }
          });
          if (ret && typeof ret.then === "function") {
            ret.then(() => { if (!nextCalled) resolve(); }, reject);
          } else if (ended) {
            resolve();
          }
        } catch (err) {
          reject(err);
        }
      });
      if (ended) {
        const ct = resHeaders["content-type"] || "text/plain; charset=utf-8";
        delete resHeaders["content-type"];
        const extra = sanitizeExtraHeaders(resHeaders) + extraHeadersStr;
        return buildWireResponse(`${statusCode} OK`, ct, Buffer.concat(chunks), extra);
      }
    }
    return null;
  }

  async function handleModuleTransform(rawUrl, acceptsHtml, ssr = false) {
    const parsed = validateAndNormalizeUrlPath(rawUrl);
    if (!parsed) return BAD_REQ_WIRE;
    const urlPath = path.posix.normalize(stripBase(parsed.rawPath));

    if ((urlPath === "/" || urlPath === "/index.html") && plugins.hasTransformIndexHtml) {
      try {
        const html = fs.readFileSync(path.join(absRoot, "index.html"), "utf8");
        const transformed = await transformIndexHtml(rawUrl, html);
        return buildWireResponse("200 OK", "text/html; charset=utf-8", Buffer.from(transformed, "utf8"), extraHeadersStr);
      } catch {
        return NOT_FOUND_WIRE;
      }
    }

    if (plugins.hasResolveId || plugins.hasLoad || plugins.hasTransform) {
      const rawId = urlPath.startsWith("/@id/") ? urlPath.slice(5) : urlPath;
      const resolved = await plugins.resolveId(rawId, undefined, { ssr });
      let id = resolved?.id || null;
      if (!id) {
        const access = resolveAllowedDiskPath(urlPath);
        if (access.denied) return FORBIDDEN_WIRE;
        id = access.diskPath;
      } else if (path.isAbsolute(id) && !isDiskPathAllowed(id)) {
        return FORBIDDEN_WIRE;
      }
      const loaded = await plugins.load(id, { ssr });
      if (loaded) {
        const transformed = await plugins.transform(loaded.code, id, { ssr });
        return buildWireResponse("200 OK", "text/javascript; charset=utf-8", Buffer.from(transformed, "utf8"), extraHeadersStr);
      }
      if (plugins.hasTransform && isDiskPathAllowed(id) && fs.existsSync(id) && fs.statSync(id).isFile()) {
        const orig = fs.readFileSync(id, "utf8");
        const transformed = await plugins.transform(orig, id, { ssr });
        if (transformed !== orig) {
          return buildWireResponse("200 OK", "text/javascript; charset=utf-8", Buffer.from(transformed, "utf8"), extraHeadersStr);
        }
      }
    }

    return handleRequestSync(rawUrl, acceptsHtml);
  }

  async function handleRequestWithPlugins(method, rawUrl, reqHeaders, acceptsHtml, reqBody = null) {
    const mwRes = await runConnectMiddlewares(method, rawUrl, reqHeaders);
    if (mwRes) return mwRes;

    const proxyRes = await handleProxyRequest(method, rawUrl, reqHeaders, reqBody);
    if (proxyRes) return proxyRes;

    return handleModuleTransform(rawUrl, acceptsHtml, false);
  }

  const hasAsyncHandlers =
    Boolean(config.server.proxy) ||
    plugins.hasResolveId ||
    plugins.hasLoad ||
    plugins.hasTransform ||
    plugins.hasTransformIndexHtml;

  const netServer = net.createServer((socket) => {
    socket.setNoDelay(true);
    socket.setTimeout(15000, () => {
      if (!wsClients.has(socket)) socket.destroy();
    });

    let pending = Buffer.alloc(0);
    let processing = false;
    let upgradedToWs = false;

    let awaitingBody = false;

    async function drainPending() {
      if (processing || upgradedToWs || socket.destroyed) return;
      processing = true;
      awaitingBody = false;
      try {
        while (!upgradedToWs && !socket.destroyed && pending.length > 0) {
          const headerEnd = pending.indexOf("\r\n\r\n");
          if (headerEnd === -1) {
            if (pending.length > MAX_PENDING_BYTES) {
              safeSocketWrite(socket, HEADER_TOO_LARGE_WIRE);
              socket.end();
              pending = Buffer.alloc(0);
            }
            return;
          }
          if (headerEnd > MAX_PENDING_BYTES) {
            safeSocketWrite(socket, HEADER_TOO_LARGE_WIRE);
            socket.end();
            pending = Buffer.alloc(0);
            return;
          }

          const headerBlock = pending.subarray(0, headerEnd).toString("utf8");
          const firstLineEnd = headerBlock.indexOf("\r\n");
          const reqLine = firstLineEnd === -1 ? headerBlock : headerBlock.slice(0, firstLineEnd);
          const sp1 = reqLine.indexOf(" ");
          const sp2 = sp1 === -1 ? -1 : reqLine.indexOf(" ", sp1 + 1);
          if (sp1 <= 0 || sp2 <= sp1 + 1) {
            safeSocketWrite(socket, BAD_REQ_WIRE);
            socket.end();
            pending = Buffer.alloc(0);
            return;
          }
          const method = reqLine.slice(0, sp1);
          const rawUrl = reqLine.slice(sp1 + 1, sp2);
          const httpVer = reqLine.slice(sp2 + 1);
          if (httpVer !== "HTTP/1.1" && httpVer !== "HTTP/1.0") {
            safeSocketWrite(socket, BAD_REQ_WIRE);
            socket.end();
            pending = Buffer.alloc(0);
            return;
          }

          const { headers, contentLength, hasTe, badFraming } = parseHttpHeaders(headerBlock);
          if (badFraming || contentLength > MAX_PROXY_BODY) {
            safeSocketWrite(socket, BAD_REQ_WIRE);
            socket.end();
            pending = Buffer.alloc(0);
            return;
          }

          // Enforce Host / server.allowedHosts (CVE-2025-24010) on EVERY request & WS upgrade
          if (!isHostAllowed(headers.host, config.server.allowedHosts)) {
            safeSocketWrite(socket, FORBIDDEN_WIRE);
            socket.end();
            pending = Buffer.alloc(0);
            return;
          }

          // RFC 6455 WebSocket upgrade with CSWSH protection (Host + Origin + timing-safe ?token=)
          const isWsUpgrade =
            headers.upgrade && headers.upgrade.toLowerCase() === "websocket" && headers["sec-websocket-key"];
          if (isWsUpgrade) {
            const origin = headers.origin;
            if (origin) {
              const qIdx = rawUrl.indexOf("?");
              const params = new URLSearchParams(qIdx === -1 ? "" : rawUrl.slice(qIdx + 1));
              const reqToken = params.get("token") || "";
              if (!isOriginAllowed(origin, config.server.cors) || !timingSafeTokenEqual(reqToken, wsToken)) {
                safeSocketWrite(socket, FORBIDDEN_WIRE);
                socket.end();
                pending = Buffer.alloc(0);
                return;
              }
            }
            const { createHash } = await import("node:crypto");
            const accept = createHash("sha1")
              .update(headers["sec-websocket-key"] + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11")
              .digest("base64");
            const hasProto = Boolean(headers["sec-websocket-protocol"] && headers["sec-websocket-protocol"].includes("vite-hmr"));
            upgradedToWs = true;
            pending = Buffer.alloc(0);
            socket.setTimeout(0);
            socket.removeListener("data", onHttpData);
            socket.on("close", () => wsClients.delete(socket));
            socket.on("error", () => wsClients.delete(socket));
            // Minimal RFC 6455 client frame handler (Close=8, Ping=9) so frames never re-enter HTTP!
            socket.on("data", (wsChunk) => {
              if (!wsChunk || wsChunk.length < 2) return;
              const opcode = wsChunk[0] & 0x0f;
              if (opcode === 8) {
                wsClients.delete(socket);
                socket.end();
              } else if (opcode === 9) {
                try { safeSocketWrite(socket, Buffer.from([0x8a, 0x00])); } catch {}
              }
            });
            wsClients.add(socket);
            safeSocketWrite(socket,
              `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n${hasProto ? "Sec-WebSocket-Protocol: vite-hmr\r\n" : ""}\r\n`
            );
            safeSocketWrite(socket, encodeWsTextFrame('{"type":"connected"}'));
            return;
          }

          // Reject ambiguous/chunked bodies cleanly to prevent CL.0/TE smuggling
          if (hasTe) {
            safeSocketWrite(socket, METHOD_NOT_ALLOWED_WIRE);
            socket.end();
            pending = Buffer.alloc(0);
            return;
          }
          const bodyStart = headerEnd + 4;
          if (contentLength > 0) {
            if (!config.server.proxy) {
              safeSocketWrite(socket, METHOD_NOT_ALLOWED_WIRE);
              socket.end();
              pending = Buffer.alloc(0);
              return;
            }
            if (pending.length < bodyStart + contentLength) {
              awaitingBody = true;
              return; // wait for complete body without microtask spin!
            }
          }
          const reqBody = contentLength > 0 ? pending.subarray(bodyStart, bodyStart + contentLength) : null;
          pending = pending.subarray(bodyStart + contentLength);

          const allowedOrigin = isOriginAllowed(headers.origin, config.server.cors);
          const closeConn =
            httpVer === "HTTP/1.0" || Boolean(headers.connection && headers.connection.toLowerCase().includes("close"));

          // OPTIONS preflight
          if (method === "OPTIONS") {
            let optHdr = "HTTP/1.1 204 No Content\r\nContent-Length: 0\r\nVary: Origin, Access-Control-Request-Headers\r\n";
            if (allowedOrigin) {
              optHdr += `Access-Control-Allow-Origin: ${allowedOrigin}\r\nAccess-Control-Allow-Methods: GET, HEAD, PUT, PATCH, POST, DELETE, OPTIONS\r\n`;
              if (headers["access-control-request-headers"] && !/[\r\n\0]/.test(headers["access-control-request-headers"])) {
                optHdr += `Access-Control-Allow-Headers: ${headers["access-control-request-headers"]}\r\n`;
              }
            }
            optHdr += `Connection: ${closeConn ? "close" : "keep-alive"}\r\n\r\n`;
            safeSocketWrite(socket, optHdr);
            if (closeConn) { socket.end(); return; }
            continue;
          }

          if (method !== "GET" && method !== "HEAD" && !config.server.proxy && middlewares.length === 0) {
            safeSocketWrite(socket, METHOD_NOT_ALLOWED_WIRE);
            socket.end();
            pending = Buffer.alloc(0);
            return;
          }

          const acceptHdr = (headers.accept || "").toLowerCase();
          const acceptsHtml = (method === "GET" || method === "HEAD") && acceptHdr.includes("text/html");
          const isHead = method === "HEAD";

          let wire;
          if (!hasAsyncHandlers && middlewares.length === 0) {
            wire = handleRequestSync(rawUrl, acceptsHtml);
          } else {
            wire = await handleRequestWithPlugins(method, rawUrl, headers, acceptsHtml, reqBody);
          }

          if (socket.destroyed) return;
          safeSocketWrite(socket, finalizeWireForRequest(wire, allowedOrigin, isHead, closeConn));
          if (closeConn) {
            socket.end();
            pending = Buffer.alloc(0);
            return;
          }
        }
      } catch {
        if (!socket.destroyed) {
          try { safeSocketWrite(socket, SERVER_ERR_WIRE); } catch {}
          socket.end();
        }
        pending = Buffer.alloc(0);
      } finally {
        processing = false;
        if (!awaitingBody && !upgradedToWs && !socket.destroyed && pending.length > 0 && pending.indexOf("\r\n\r\n") !== -1) {
          queueMicrotask(drainPending);
        }
      }
    }

    function onHttpData(chunk) {
      if (upgradedToWs || socket.destroyed) return;
      if (pending.length + chunk.length > MAX_PENDING_BYTES + MAX_PROXY_BODY) {
        safeSocketWrite(socket, HEADER_TOO_LARGE_WIRE);
        socket.end();
        pending = Buffer.alloc(0);
        return;
      }
      pending = pending.length === 0 ? chunk : Buffer.concat([pending, chunk]);
      void drainPending();
    }

    socket.on("data", onHttpData);
    socket.on("error", () => {});
  });
  netServer.maxConnections = 512;

  let fsWatcher = null;
  function startWatcher() {
    const srcDir = path.join(absRoot, "src");
    const watchRoot = fs.existsSync(srcDir) ? srcDir : absRoot;
    try {
      fsWatcher = fs.watch(watchRoot, { recursive: true }, async (_event, filename) => {
        if (!filename) return;
        const rel = filename.replace(/\\/g, "/");
        if (rel.startsWith("node_modules/") || rel.startsWith(".git/") || rel.startsWith(".blood-vite/")) return;
        const absFile = path.join(watchRoot, rel);
        const url = "/" + path.relative(absRoot, absFile).replace(/\\/g, "/");
        wireCache.delete(url);
        emitWatch("change", absFile);

        const mods = [...(fileToNodes.get(absFile) || [])];
        if (plugins.hasHotUpdate) {
          for (const p of config.plugins) {
            if (typeof p.handleHotUpdate === "function") {
              try {
                await p.handleHotUpdate({ file: absFile, timestamp: Date.now(), modules: mods, server: viteServer, read: () => fs.readFileSync(absFile, "utf8") });
              } catch {}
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
    async transformRequest(url, options = {}) {
      const wire = await handleModuleTransform(url, false, Boolean(options.ssr));
      const statusLine = wire.subarray(0, Math.min(32, wire.length)).toString("latin1");
      if (statusLine.startsWith("HTTP/1.1 403")) {
        throw new Error(`Restricted file access: ${url}`);
      }
      if (statusLine.startsWith("HTTP/1.1 404") || statusLine.startsWith("HTTP/1.1 400")) {
        return null;
      }
      const sep = wire.indexOf("\r\n\r\n");
      const code = sep !== -1 ? wire.subarray(sep + 4).toString("utf8") : "";
      return { code, map: null };
    },
    async ssrLoadModule(url) {
      const res = await viteServer.transformRequest(url, { ssr: true });
      if (!res) throw new Error(`Cannot load SSR module: ${url}`);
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
          if (!inlineConfig.lazy && !hasAsyncHandlers && middlewares.length === 0) {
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
      const netLine = viteServer.resolvedUrls.network.length > 0
        ? `  ➜  Network: ${viteServer.resolvedUrls.network[0]}\n`
        : "";
      process.stdout.write(
        `\n  BLOOD-VITE (WASM) v${version}  ready in ${elapsed} ms\n\n  ➜  Local:   http://localhost:${boundPort}${config.base}\n${netLine}`
      );
    },
    async close() {
      if (fsWatcher) fsWatcher.close();
      for (const s of wsClients) s.destroy();
      await new Promise((resolve) => netServer.close(resolve));
    },
  };

  for (const plugin of config.plugins) {
    if (typeof plugin.configureServer === "function") {
      await plugin.configureServer(viteServer);
    }
  }

  return viteServer;
}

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
