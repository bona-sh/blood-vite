// Vite-compatible PluginContainer, import.meta.glob expansion, and CJS-to-ESM auto-interop.

import fs from "node:fs";
import path from "node:path";
import { NATIVE_HANDLED_PLUGINS } from "./config.mjs";

function escapeHtmlAttr(val) {
  return String(val)
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

const VALID_TAG_RE = /^[a-zA-Z][a-zA-Z0-9-]*$/;
const VALID_ATTR_RE = /^[a-zA-Z_:][a-zA-Z0-9_.:-]*$/;

export class PluginContainer {
  constructor(plugins = []) {
    // Filter out React/JSX Babel plugins that Blood transforms natively (~50x faster!)
    this.plugins = plugins.filter((p) => p && !NATIVE_HANDLED_PLUGINS.has(p.name));
    this.hasResolveId = this.plugins.some((p) => typeof p.resolveId === "function");
    this.hasLoad = this.plugins.some((p) => typeof p.load === "function");
    this.hasTransform = this.plugins.some((p) => typeof p.transform === "function");
    this.hasTransformIndexHtml = this.plugins.some((p) => p.transformIndexHtml);
    this.hasHotUpdate = this.plugins.some((p) => typeof p.handleHotUpdate === "function");
  }

  async resolveId(source, importer, options = { ssr: false }) {
    if (!this.hasResolveId) return null;
    for (const plugin of this.plugins) {
      if (typeof plugin.resolveId !== "function") continue;
      const res = await plugin.resolveId(source, importer, options);
      if (!res) continue;
      if (typeof res === "string") return { id: res };
      if (res.id) return res;
    }
    return null;
  }

  async load(id, options = { ssr: false }) {
    if (!this.hasLoad) return null;
    for (const plugin of this.plugins) {
      if (typeof plugin.load !== "function") continue;
      const res = await plugin.load(id, options);
      if (res != null) return typeof res === "string" ? { code: res } : res;
    }
    return null;
  }

  async transform(code, id, options = { ssr: false }) {
    if (!this.hasTransform) return code;
    let current = code;
    for (const plugin of this.plugins) {
      if (typeof plugin.transform !== "function") continue;
      const res = await plugin.transform(current, id, options);
      if (res == null) continue;
      current = typeof res === "string" ? res : res.code ?? current;
    }
    return current;
  }

  async transformIndexHtml(html, ctx) {
    if (!this.hasTransformIndexHtml) return html;
    let current = html;
    for (const plugin of this.plugins) {
      const hook = plugin.transformIndexHtml;
      if (!hook) continue;
      const fn = typeof hook === "function" ? hook : hook.handler;
      if (typeof fn !== "function") continue;
      const res = await fn(current, ctx);
      if (typeof res === "string") {
        current = res;
      } else if (res && typeof res === "object") {
        if (typeof res.html === "string") current = res.html;
        if (Array.isArray(res.tags)) {
          const headTags = [];
          const bodyTags = [];
          for (const t of res.tags) {
            if (!t || typeof t.tag !== "string" || !VALID_TAG_RE.test(t.tag)) continue;
            const attrs = Object.entries(t.attrs || {})
              .filter(([k, v]) => VALID_ATTR_RE.test(k) && v !== false && v != null)
              .map(([k, v]) => (v === true ? k : `${k}="${escapeHtmlAttr(v)}"`))
              .join(" ");
            const open = attrs ? `<${t.tag} ${attrs}>` : `<${t.tag}>`;
            const rendered = t.tag === "meta" || t.tag === "link"
              ? open
              : `${open}${typeof t.children === "string" ? t.children : ""}</${t.tag}>`;
            if (t.injectTo === "body" || t.injectTo === "body-prepend") bodyTags.push(rendered);
            else headTags.push(rendered);
          }
          if (headTags.length) current = current.replace("</head>", `  ${headTags.join("\n  ")}\n</head>`);
          if (bodyTags.length) current = current.replace("</body>", `  ${bodyTags.join("\n  ")}\n</body>`);
        }
      }
    }
    return current;
  }
}

// Expands Vite's `import.meta.glob("./dir/*.ts", { eager?: true })` safely (collapsed `**` to avoid ReDoS).
function globToRegex(pattern) {
  const collapsed = pattern.replace(/(\*\*\/?)+/g, (m) => (m.endsWith("/") ? "**/" : "**"));
  const escaped = collapsed
    .replace(/[.+^${}()|[\]\\?]/g, "\\$&")
    .replace(/\*\*/g, "__DBLSTAR__")
    .replace(/\*/g, "[^/]*")
    .replace(/__DBLSTAR__/g, ".*");
  return new RegExp(`^${escaped}$`);
}

function walkFiles(dir, baseDir, out = [], depth = 0) {
  if (depth > 32 || out.length >= 4096 || !fs.existsSync(dir)) return out;
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    if (out.length >= 4096) break;
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) {
      if (ent.name === "node_modules" || ent.name === ".git" || ent.name === ".blood-vite") continue;
      walkFiles(full, baseDir, out, depth + 1);
    } else if (ent.isFile()) {
      out.push("./" + path.posix.normalize(path.relative(baseDir, full).replace(/\\/g, "/")));
    }
  }
  return out;
}

export function expandImportMetaGlob(code, importerDiskPath, allowedRoot = null) {
  if (!code.includes("import.meta.glob")) return code;
  const importerDir = path.dirname(path.resolve(importerDiskPath));
  if (allowedRoot) {
    const rel = path.relative(path.resolve(allowedRoot), importerDir);
    if (rel === ".." || rel.startsWith(".." + path.sep) || path.isAbsolute(rel)) {
      return code;
    }
  }
  const allFiles = walkFiles(importerDir, importerDir);
  let eagerCounter = 0;
  const eagerImports = [];

  const replaced = code.replace(
    /import\.meta\.glob\(\s*(['"`])([^'"`]+)\1(?:\s*,\s*(\{[^}]*\}))?\s*\)/g,
    (_match, _q, pattern, optsStr) => {
      if (pattern.length > 256) return "{}";
      const normalized = pattern.startsWith("./") ? pattern : "./" + pattern;
      const re = globToRegex(normalized);
      const matched = allFiles.filter((f) => re.test(f)).sort();
      const isEager = Boolean(optsStr && /eager\s*:\s*true/.test(optsStr));
      if (isEager) {
        const entries = matched.map((f) => {
          const ident = `__glob_eager_${eagerCounter++}`;
          eagerImports.push(`import * as ${ident} from ${JSON.stringify(f)};`);
          return `  ${JSON.stringify(f)}: ${ident}`;
        });
        return `{\n${entries.join(",\n")}\n}`;
      }
      const entries = matched.map((f) => `  ${JSON.stringify(f)}: () => import(${JSON.stringify(f)})`);
      return `{\n${entries.join(",\n")}\n}`;
    }
  );

  return eagerImports.length > 0 ? `${eagerImports.join("\n")}\n${replaced}` : replaced;
}

const JS_RESERVED = new Set([
  "default", "__esModule", "__cjs_module", "__cjs_exports", "__cjs_default",
  "break", "case", "catch", "class", "const", "continue", "debugger", "delete",
  "do", "else", "enum", "export", "extends", "false", "finally", "for", "function",
  "if", "import", "in", "instanceof", "new", "null", "return", "super", "switch",
  "this", "throw", "true", "try", "typeof", "var", "void", "while", "with", "yield",
  "let", "static", "implements", "interface", "package", "private", "protected", "public", "await",
]);

// Lightweight CJS-to-ESM wrapper for CommonJS packages under node_modules
export function wrapCjsModuleIfNeeded(code, urlPath) {
  if (!urlPath.startsWith("/node_modules/")) return code;
  if (/(^|\n)\s*(import|export)[\s{*]/.test(code)) return code;
  if (!code.includes("module.exports") && !code.includes("exports.")) return code;

  const namedKeys = new Set();
  for (const m of code.matchAll(/\bexports\.([A-Za-z_$][A-Za-z0-9_$]*)\s*=/g)) {
    if (!JS_RESERVED.has(m[1])) namedKeys.add(m[1]);
  }
  const namedExports = [...namedKeys]
    .map((k) => `export const ${k} = __cjs_exports.${k};`)
    .join("\n");

  return `const __cjs_module = { exports: {} };\nconst __cjs_exports = __cjs_module.exports;\n(function(module, exports) {\n${code}\n})(__cjs_module, __cjs_exports);\nconst __cjs_default = __cjs_module.exports && __cjs_module.exports.__esModule ? __cjs_module.exports.default : __cjs_module.exports;\nexport default __cjs_default;\n${namedExports}\n`;
}
