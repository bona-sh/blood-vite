// What "the same module" means here: equal syntax trees once formatting is removed, or
// equal exported values and side effects when the module is run.
import vm from "node:vm";

/** Removes what may differ between two servers: the project folder, the port, cache-busting queries. */
export const normalizeText = (s, { root, origin } = {}) => {
  if (root) s = s.replaceAll(root, "/ROOT");
  if (origin) s = s.replaceAll(origin, "http://ORIGIN");
  return s.replace(/([?&])[vt]=[0-9a-f]{6,}(&|(?![\w-]))/g, (_, a, b) => (b ? a : ""));
};

const tag = (v) => Object.prototype.toString.call(v).slice(8, -1);

/** Prints a value from any realm. `opaque` is set when it holds functions, whose meaning is not visible. */
export function serialize(value, env = {}, functionsAreFine = false) {
  let opaque = false;
  const stack = [];
  const str = (s) => JSON.stringify(normalizeText(s, env));
  const walk = (v) => {
    if (v === null || v === undefined || typeof v === "boolean") return String(v);
    if (typeof v === "string") return str(v);
    if (typeof v === "number") return Object.is(v, -0) ? "-0" : String(v);
    if (typeof v === "bigint") return `${v}n`;
    if (typeof v === "symbol") return v.toString();
    if (typeof v === "function") {
      if (!functionsAreFine) opaque = true;
      return functionsAreFine ? "[function]" : `[function ${v.name}]`;
    }
    if (stack.includes(v)) return `[circular ${stack.length - stack.indexOf(v)}]`;
    stack.push(v);
    try {
      const kind = tag(v);
      if (kind === "RegExp" || kind === "Date") return `${kind}(${v})`;
      if (kind === "Error") return `Error(${v.name}: ${str(String(v.message))})`;
      if (kind === "Map" || kind === "Set") return `${kind}[${[...v].map(walk).join(", ")}]`;
      if (Array.isArray(v)) return `[${Array.from(v, walk).join(", ")}]`;
      const proto = Object.getPrototypeOf(v);
      const name = proto && kind !== "Module" ? proto.constructor?.name : "";
      return `${name && name !== "Object" ? `${name} ` : ""}{${Object.keys(v).map((k) => `${str(k)}: ${walk(v[k])}`).join(", ")}}`;
    } finally {
      stack.pop();
    }
  };
  const text = walk(value);
  return { text, opaque };
}

const SKIP = new Set(["type", "start", "end", "range", "loc", "raw", "directive", "hashbang", "parent"]);
const KEYED = new Set(["Property", "MethodDefinition", "PropertyDefinition", "AccessorProperty"]);
const isMeta = (n, prop) => n?.type === "MemberExpression" && !n.computed && n.object.type === "MetaProperty" && n.object.meta.name === "import" && n.property.name === prop;

/** Turns served code into a tree without positions, quotes, parentheses or preamble placement. */
export function toTree(code, parseSync, env) {
  const { program, errors } = parseSync("served.js", code, { lang: "js", sourceType: "module", preserveParens: false, showSemanticErrors: true });
  if (errors.length) throw new SyntaxError(errors[0].message);
  const uses = { env: false, hot: false };
  const strip = (n, inTag = false) => {
    if (Array.isArray(n)) return n.filter((x) => x?.type !== "EmptyStatement").map((x) => strip(x));
    if (n === null || typeof n !== "object") return typeof n === "bigint" ? `${n}n` : n;
    if (n.type === "Literal") {
      if (n.regex) return { type: "RegExp", pattern: n.regex.pattern, flags: [...n.regex.flags].sort().join("") };
      if (n.bigint) return { type: "BigInt", value: String(n.bigint) };
      return { type: "Literal", value: typeof n.value === "string" ? normalizeText(n.value, env) : Object.is(n.value, -0) ? "-0" : n.value === Infinity ? "Infinity" : n.value };
    }
    if (n.type === "TemplateElement") return { type: n.type, cooked: n.value.cooked == null ? null : normalizeText(n.value.cooked, env), ...(inTag && { raw: n.value.raw }) };
    if (n.type === "TaggedTemplateExpression") {
      return { type: n.type, tag: strip(n.tag), quasis: n.quasi.quasis.map((q) => strip(q, true)), expressions: strip(n.quasi.expressions) };
    }
    if (isMeta(n, "env")) uses.env = true;
    if (isMeta(n, "hot")) uses.hot = true;
    const out = { type: n.type };
    for (const k of Object.keys(n)) if (!SKIP.has(k)) out[k] = strip(n[k]);
    if (KEYED.has(n.type) && !n.computed && (n.key.type === "Identifier" || typeof n.key.value === "string")) {
      const name = n.key.name ?? n.key.value;
      out.key = { type: "Key", name };
      if (name !== "__proto__") delete out.shorthand;
    }
    return out;
  };

  // `import.meta.hot = ...` and `import.meta.env = ...` matter only to modules that read them.
  let hotName, hot, metaEnv;
  const rest = [];
  for (const n of program.body) {
    if (n.type === "ExportNamedDeclaration" && !n.source && !n.declaration && !n.specifiers.length) continue; // `export {}`
    if (n.type === "ImportDeclaration" && n.source.value === "/@vite/client") {
      const spec = n.specifiers.find((s) => s.imported?.name === "createHotContext");
      if (spec) {
        hotName = spec.local.name;
        if (n.specifiers.length > 1) rest.push({ ...n, specifiers: n.specifiers.filter((s) => s !== spec) });
        continue;
      }
    }
    const a = n.type === "ExpressionStatement" && n.expression.type === "AssignmentExpression" && n.expression;
    if (a && isMeta(a.left, "hot") && a.right.callee?.name === hotName && hotName) hot = strip(a.right.arguments);
    else if (a && isMeta(a.left, "env")) metaEnv = strip(a.right);
    else rest.push(n);
  }
  uses.env = uses.hot = false;
  const body = strip(rest);
  if (metaEnv?.properties) metaEnv.properties.sort((x, y) => (x.key?.name < y.key?.name ? -1 : 1));
  return { body, hot: uses.hot ? hot ?? null : undefined, env: uses.env ? metaEnv ?? null : undefined };
}

/** First difference between two trees, or null. */
export function diffTrees(want, got, where = "") {
  if (Object.is(want, got)) return null;
  const show = (x) => (x === undefined ? "nothing" : JSON.stringify(x).slice(0, 160));
  if (want === null || got === null || typeof want !== "object" || typeof got !== "object" || Array.isArray(want) !== Array.isArray(got) || want.type !== got.type) {
    return `${where || "module"}: want ${show(want)}, got ${show(got)}`;
  }
  for (const k of new Set([...Object.keys(want), ...Object.keys(got)])) {
    const d = diffTrees(want[k], got[k], `${where}${Array.isArray(want) ? `[${k}]` : `${where ? "." : ""}${k}`}`);
    if (d) return d;
  }
  return null;
}

/** Equal for stylesheets that mean the same. */
export function normalizeCss(css, lightningcss, env) {
  const text = normalizeText(css, env).replace(/\/\*[#@]\s*sourceMappingURL=[^*]*\*\//g, "");
  try {
    return Buffer.from(lightningcss.transform({ filename: "a.css", code: Buffer.from(text), minify: true }).code).toString();
  } catch {
    return text.replace(/\s+/g, " ").trim();
  }
}

const CLIENT = `
const hot = (owner) => new Proxy({ data: {} }, { get: (t, k) => (k in t ? t[k] : (...args) => { __record("hot." + String(k), owner, ...args) }) });
export const createHotContext = hot;
export const updateStyle = (id, css) => __record("style", id, css);
export const removeStyle = (id) => __record("removeStyle", id);
export const injectQuery = (url, q) => url + (url.includes("?") ? "&" : "?") + q;`;

const JS_MIME = /^(text|application)\/(x-)?javascript\b/;
export const isJs = (mime) => JS_MIME.test(mime || "");

/**
 * Runs a module the way a browser would, loading its imports from the same server, and
 * returns its exports plus every recorded effect (styles, HMR calls, `effect(...)`).
 */
export async function evaluate({ origin, url, code, load, env, lightningcss, cssSource, before }) {
  const effects = [];
  const context = vm.createContext({
    URL, URLSearchParams, TextEncoder, TextDecoder, setTimeout, clearTimeout, queueMicrotask, structuredClone, atob, btoa,
    console: { log() {}, warn() {}, error() {}, info() {}, debug() {} },
    effect: (...args) => void effects.push(["effect", ...args]),
    __record: (...args) => void effects.push(args),
  });
  const modules = new Map();
  const get = (href, given) => {
    if (!modules.has(href)) {
      modules.set(href, (async () => {
        if (!href.startsWith(`${origin}/`)) throw new Error(`a browser cannot import ${href.slice(0, 80)}`);
        const path = href.slice(origin.length);
        const source = given ?? (path === "/@vite/client" ? CLIENT : await load(path));
        return new vm.SourceTextModule(source, {
          context,
          identifier: href,
          initializeImportMeta: (meta) => { meta.url = href; },
          importModuleDynamically: async (spec) => ready(await get(new URL(spec, href).href)),
        });
      })());
    }
    return modules.get(href);
  };
  const ready = async (m) => {
    if (m.status === "unlinked") await m.link((spec, from) => get(new URL(spec, from.identifier).href));
    while (m.status === "linking") await new Promise((ok) => setTimeout(ok, 1));
    if (m.status === "linked") await m.evaluate({ timeout: 2000 });
    else if (m.status === "evaluating") await m.evaluate();
    if (m.status === "errored") throw m.error;
    return m;
  };
  let timer;
  const deadline = new Promise((_, no) => { timer = setTimeout(() => no(new Error("module never finished evaluating")), 4000); });
  try {
    if (before) await ready(await get(new URL(before, origin).href));
    const main = await Promise.race([ready(await get(origin + url, code)), deadline]);
    const exported = {};
    for (const k of Object.keys(main.namespace).sort()) exported[k] = main.namespace[k];
    const a = serialize(exported, env);
    const b = serialize(
      effects.map(([kind, id, ...rest]) =>
        kind === "style" ? [kind, moduleId(id, env), normalizeCss(rest[0], lightningcss, env)] : kind === "removeStyle" ? [kind, moduleId(id, env)] : [kind, id, ...rest]),
      env, true);
    let text = `exports ${a.text}\neffects ${b.text}`;

    // Scoped class names may be any names, as long as they are used consistently and are scoped.
    if (cssSource) {
      const names = new Map();
      for (const href of [...modules.keys()].filter((h) => /\.module\.css/.test(h)).sort()) {
        const ns = (await modules.get(href)).namespace;
        const all = { ...ns, ...(typeof ns.default === "object" ? ns.default : {}) };
        for (const k of Object.keys(all).sort()) {
          if (typeof all[k] !== "string") continue;
          for (const token of all[k].split(/\s+/).filter(Boolean)) {
            const plain = new RegExp(`(^|[^\\w-])${token.replace(/[^\w-]/g, "\\$&")}(?![\\w-])`).test(cssSource);
            if (!plain && !names.has(token)) names.set(token, `scoped${names.size}`);
          }
        }
      }
      for (const [token, name] of [...names].sort((x, y) => y[0].length - x[0].length)) text = text.replaceAll(token, name);
    }
    return { text, opaque: a.opaque, empty: Object.keys(exported).length === 0 && effects.length === 0 };
  } finally {
    clearTimeout(timer);
  }
}

// The id a style is registered under is a private key; it only has to name the same file.
const moduleId = (id, env) => normalizeText(String(id), env).replace(/^\/ROOT/, "").replace(/\?.*$/, "");
