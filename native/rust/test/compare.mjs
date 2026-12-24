#!/usr/bin/env node
// Compares what Blood gets from native/rust with what Vite 8.4.5 gets from the same tools in
// Node. Nothing is said to be equal that was not given by both.
//
//   npm ci --prefix native/rust/test          once: Vite, es-module-lexer, React
//   native/rust/build.sh
//   (cd native/rust/blood && blood build probe.main --release -o ../target/probe)
//   node native/rust/test/compare.mjs         all, or: transform read tree resolve css bundle
//
// CORPUS=dir points to the unpacked packages of test/transform (its .conformance/transform-corpus);
// without it only the fixtures are transformed.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { isDeepStrictEqual } from "node:util";

const here = path.dirname(fileURLToPath(import.meta.url));
const probe = path.resolve(process.env.PROBE || path.join(here, "../target/probe"));
const require = createRequire(path.join(here, "package.json"));
const requireFromVite = createRequire(fs.realpathSync(path.join(here, "node_modules/vite/package.json")));
const vite = await import(pathToFileURL(path.join(here, "node_modules/vite/dist/node/index.js")).href);
const { parseSync } = await import(pathToFileURL(requireFromVite.resolve("rolldown/utils")).href);
const lexer = await import(pathToFileURL(require.resolve("es-module-lexer")).href);
const lightningcss = requireFromVite("lightningcss");
await lexer.init();

const NONE = 0xffffffff;
const only = process.argv.slice(2);
const wants = (name) => !only.length || only.includes(name);
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "bv-native-")));
process.on("exit", () => fs.rmSync(tmp, { recursive: true, force: true }));

function run(jobs) {
  const full = jobs.map((j) => ({ op: j.op, options: j.options ?? "{}", name: j.name, source: j.source ?? "", lang: j.lang ?? 0, refresh: j.refresh ?? true, map: j.map ?? "" }));
  const [from, to] = [path.join(tmp, "jobs.json"), path.join(tmp, "results.json")];
  fs.writeFileSync(from, JSON.stringify(full));
  execFileSync(probe, [from, to], { stdio: "inherit", cwd: tmp });
  const results = JSON.parse(fs.readFileSync(to, "utf8"));
  if (results.length !== jobs.length) throw new Error(`${jobs.length} jobs, ${results.length} results`);
  return results;
}

let failed = 0;
function report(name, checks, note = "") {
  const bad = checks.filter((c) => !c.ok);
  console.log(`${bad.length ? "FAIL" : "ok  "} ${name}: ${checks.length - bad.length} of ${checks.length}${note ? ` (${note})` : ""}`);
  for (const c of bad.slice(0, Number(process.env.SHOW || 5))) console.log(`     ${c.id}\n       ${c.why}`);
  if (!checks.length) throw new Error(`${name} compared nothing`);
  failed += bad.length;
}
const short = (v) => (typeof v === "string" ? v : JSON.stringify(v))?.slice(0, 400);
/** The first place where two values differ. */
function difference(a, b, at = "") {
  if (a && b && typeof a === "object" && typeof b === "object") {
    for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) if (!isDeepStrictEqual(a[k], b[k])) return difference(a[k], b[k], `${at}.${k}`);
  }
  if (typeof a === "string" && typeof b === "string") {
    let i = 0;
    while (a[i] === b[i]) i++;
    [a, b, at] = [a.slice(Math.max(0, i - 40)), b.slice(Math.max(0, i - 40)), `${at}[${i}]`];
  }
  return `at ${at}\n       ours   ${short(a)}\n       theirs ${short(b)}`;
}
const check = (id, ours, theirs) => {
  const ok = isDeepStrictEqual(ours, theirs);
  return { id, ok, why: ok ? "" : difference(ours, theirs) };
};

// ---------------------------------------------------------------- sources

const fixtures = path.resolve(here, "../../../test/transform/fixtures");
function parts(text, marker) {
  const out = [];
  for (const line of text.split("\n")) {
    if (line.startsWith(marker)) out.push({ head: line.slice(marker.length).trim(), lines: [] });
    else if (out.length) out.at(-1).lines.push(line);
  }
  return out;
}
const write = (file, text) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
};
const root = path.join(tmp, "project");
const sources = [];
for (const { head, lines } of parts(fs.readFileSync(path.join(fixtures, "shared.files"), "utf8"), "--- ")) write(path.join(root, head), lines.join("\n"));
for (const file of fs.readdirSync(fixtures).filter((f) => f.endsWith(".cases"))) {
  for (const { head, lines } of parts(fs.readFileSync(path.join(fixtures, file), "utf8"), "=== ")) {
    const [name, ...flags] = head.split(/\s+/);
    const dir = path.join(root, "cases", file.slice(0, -6), name.replaceAll(".", "-"));
    const at = lines.findIndex((l) => l.startsWith("--- "));
    let main = (at < 0 ? lines : lines.slice(0, at)).join("\n").replace(/\n+$/, "\n");
    if (flags.includes("crlf")) main = main.replace(/\n/g, "\r\n");
    if (flags.includes("bom")) main = `\uFEFF${main}`;
    for (const f of at < 0 ? [] : parts(lines.slice(at).join("\n"), "--- ")) {
      const extra = f.lines.join("\n");
      write(path.join(dir, f.head), extra);
      sources.push({ id: `${file.slice(0, -6)}/${name}/${f.head}`, file: path.join(dir, f.head), code: extra });
    }
    const target = path.join(dir, `main${name.slice(name.indexOf("."))}`);
    write(target, main);
    sources.push({ id: `${file.slice(0, -6)}/${name}`, file: target, code: main, flags });
  }
}
if (process.env.CORPUS) {
  for (const dir of fs.readdirSync(process.env.CORPUS)) {
    for (const f of fs.readdirSync(path.join(process.env.CORPUS, dir), { recursive: true }).map(String).sort()) {
      if (!/\.([cm]?[jt]sx?)$/.test(f) || /\.d\.[cm]?ts$|\.min\.|(^|\/)(dist|build|test|tests|__tests__)\//.test(f)) continue;
      const file = path.join(process.env.CORPUS, dir, f);
      if (!fs.statSync(file).isFile()) continue;
      const code = fs.readFileSync(file, "utf8");
      const copy = path.join(root, "corpus", dir, f);
      write(copy, code);
      sources.push({ id: `corpus/${dir}/${f}`, file: copy, code });
    }
  }
}
const scripts = sources.filter((s) => /\.[cm]?[jt]sx?$/.test(s.file));

// ---------------------------------------------------------------- transform

// The `oxc` options Vite resolves in development: see resolveConfig in Vite's config.ts.
const OPTIONS = {
  vite: { jsx: { development: true } },
  react: { jsx: { development: true, runtime: "automatic", importSource: "react", refresh: true } },
  classic: { jsx: { development: true, runtime: "classic", pragma: "h", pragmaFrag: "Frag" } },
  importSource: { jsx: { development: true, runtime: "automatic", importSource: "custom-jsx" } },
  production: { jsx: { development: false } },
  es2019: { jsx: { development: true }, target: "es2019" },
  targets: { jsx: { development: true }, target: ["chrome87", "safari14"] },
  define: { jsx: { development: true }, define: { __VERSION__: '"1.2.3"', "import.meta.env.MODE": '"x"' } },
  inlineTsconfig: { jsx: { development: true }, tsconfig: { compilerOptions: { experimentalDecorators: true, target: "ES2020", verbatimModuleSyntax: true } } },
  noTsconfig: { jsx: { development: true }, tsconfig: false },
};
const LANGS = { js: 1, cjs: 1, mjs: 1, jsx: 2, ts: 3, cts: 3, mts: 3, tsx: 4 };
const langOf = (file) => LANGS[path.extname(file).slice(1)];

let transformed = [];
if (wants("transform") || wants("read")) {
  const jobs = [];
  const theirs = [];
  for (const [name, options] of Object.entries(OPTIONS)) {
    for (const s of scripts) {
      // The whole corpus with the options that projects have, the fixtures with all.
      if (s.id.startsWith("corpus/") && name !== "vite" && name !== "react") continue;
      jobs.push({ op: "transform", id: `${name} ${s.id}`, options: JSON.stringify({ ...options, cwd: tmp }), name: s.file, source: s.code, lang: langOf(s.file) });
      try {
        const r = await vite.transformWithOxc(s.code, s.file, { ...structuredClone(options), cwd: tmp });
        theirs.push({ code: r.code, map: JSON.parse(JSON.stringify(r.map)), files: r.tsconfigFilePaths, warnings: r.warnings.map((w) => w.message) });
      } catch (e) {
        theirs.push({ errors: e.errors?.map((x) => ({ message: x.message, code: x.code, id: x.id, loc: x.loc && { ...x.loc }, frame: x.frame, pos: x.pos })) ?? String(e) });
      }
    }
  }
  const ours = run(jobs).map((r) => {
    const problems = r.problems ? JSON.parse(r.problems) : [];
    if (r.status !== "ok") return { errors: problems.filter((p) => p.severity === "error").map((p) => ({ message: p.message, code: p.code, id: p.id, loc: p.loc, frame: p.frame, pos: p.pos })) };
    return { code: r.code, map: JSON.parse(r.map), files: r.files, warnings: problems.filter((p) => p.severity === "warning").map((p) => p.message), raw: r };
  });
  transformed = ours.flatMap((o, i) => (o.raw ? [{ id: jobs[i].id, code: o.code, result: o.raw }] : []));
  if (wants("transform")) {
    const good = jobs.map((_, i) => i).filter((i) => !theirs[i].errors && !ours[i].errors);
    const bad = jobs.map((_, i) => i).filter((i) => theirs[i].errors || ours[i].errors);
    report("transform, code", good.map((i) => check(jobs[i].id, ours[i].code, theirs[i].code)));
    report("transform, source map", good.map((i) => check(jobs[i].id, ours[i].map, theirs[i].map)), `${good.filter((i) => theirs[i].map.mappings).length} with mappings`);
    report("transform, tsconfig files and warnings", good.map((i) => check(jobs[i].id, [ours[i].files, ours[i].warnings], [theirs[i].files, theirs[i].warnings])), `${good.filter((i) => theirs[i].files.length).length} with files, ${good.filter((i) => theirs[i].warnings.length).length} with warnings`);
    report("transform, errors (message, code, place, frame)", bad.map((i) => check(jobs[i].id, ours[i].errors, theirs[i].errors)));
  }
}

// ---------------------------------------------------------------- read

if (wants("read")) {
  // Vite strips the BOM before it lexes.
  const plain = scripts.filter((s) => /\.[cm]?js$/.test(s.file)).map((s) => ({ ...s, code: s.code.replace(/^\uFEFF/, "") }));
  const results = run(plain.map((s) => ({ op: "read", name: s.file, source: s.code, lang: 1 })));
  const all = [...transformed, ...plain.map((s, i) => ({ id: `as it is: ${s.id}`, code: s.code, result: results[i] }))];
  const edge = {
    phases: `import source s from './a.wasm'; import defer * as d from './b.js'; import.source('./c.wasm'); import.defer('./d.js')`,
    attributes: `import a from './a.json' with { type: 'json' };\nexport * from './b.css' with { type: "css" }\nimport('./c.json', { with: { type: 'json' } })`,
    escapes: `import a from './\\u0061.js'; import '\\x2e/b.js'; import('./c\\u{64}.js')`,
    templates: "import(`./x.js`); import(`./${a}/b-${c}.js`); import('./a' + b); import(/* @vite-ignore */ url)",
    names: `import d, { a, b as c, default as e, 'a-b' as f } from 'x'; import g, * as h from 'y'; export { a as z, b, default } from 'q'; export * as ns from 'r'; export * from 's'`,
    exports: `export const a = 1, { b, c: [d, ...e] } = x; export function f() {} export class G {} export default class H {}\nlet i, j; export { i, j as k, j as 'a b' }`,
    importedExports: `import { a, b as c } from 'm'; import d from 'n'; export { a, c as e, d }`,
    meta: `import.meta.env.MODE; import.meta?.hot?.accept(); import . meta . url; import.meta['env']; f(import.meta); if (import.meta.hot) { import(import.meta.url) }`,
    noModule: `const a = require('x')`,
    unicode: `const s = 'é😀'; import a from './é😀.js'; export const ñ = import.meta.url`,
    comments: `import /* a */ x /* b */ from /* c */ 'x' /* d */;\nexport /* e */ { x } /* f */ from /* g */ 'y'`,
    strings: `const a = "import 'no'", b = \`import('no') \${import('yes')}\`, c = /import('no')/; // import 'no'`,
    typeofs: `x.import('no'); ({ import: 1 }).import; class A { import() {} }`,
  };
  const names = Object.keys(edge);
  const edges = run(names.map((n) => ({ op: "read", name: `/${n}.js`, source: edge[n], lang: 1 })));
  names.forEach((n, i) => all.push({ id: `edge ${n}`, code: edge[n], result: edges[i] }));

  const checks = [];
  const refused = [];
  for (const { id, code, result } of all) {
    let theirs;
    try {
      theirs = lexer.parse(code);
    } catch (e) {
      refused.push(check(id, result.status, "Refused"));
      continue;
    }
    if (result.status !== "ok") {
      refused.push({ id, ok: false, why: `es-module-lexer reads it, oxc does not: ${short(result.problems)}` });
      continue;
    }
    // Bytes to UTF-16 units.
    const bytes = Buffer.from(code);
    const ascii = bytes.length === code.length;
    const at = (n) => (n === NONE ? -1 : ascii ? n : bytes.subarray(0, n).toString().length);
    const imports = result.imports.map((i) => ({
      type: { Static: "static", Dynamic: "dynamic", Meta: "import-meta", Star: "reexport-star" }[i.kind],
      phase: { Evaluation: null, Source: "source", Defer: "defer" }[i.phase],
      specifier: i.specifier ?? null, start: at(i.start), end: at(i.end), importStart: at(i.statementStart), importEnd: at(i.statementEnd),
      attributesStart: at(i.attributesStart), glob: i.glob,
    }));
    const exports = result.exports.map((e) => ({
      type: { Own: "direct", Reexport: "reexport", Star: "reexport-all" }[e.kind],
      name: e.name ?? null, start: at(e.start), end: at(e.end), exportStart: at(e.statementStart), from: e.from === NONE ? null : e.from,
      ...(e.kind === "Own" ? { local: e.local ?? null } : e.kind === "Reexport" ? { local: e.local ?? null } : {}),
    }));
    checks.push(check(id, [imports, exports, result.isModule], [
      theirs[0].map((i) => ({ type: i.type, phase: i.phase ?? null, specifier: i.specifier ?? null, start: i.start, end: i.end, importStart: i.importStart, importEnd: i.importEnd, attributesStart: i.attributesStart ?? -1, glob: i.glob ?? false })),
      theirs[1].map((e) => ({ type: e.type, name: e.name ?? null, start: e.start, end: e.end, exportStart: e.exportStart, from: e.importIndex ?? null, ...(e.type === "direct" ? { local: e.localName ?? null } : e.type === "reexport" ? { local: e.importName ?? null } : {}) })),
      theirs[3],
    ]));
  }
  // es-module-lexer does not see the export in `@decorator export class A {}`.
  const known = checks.filter((c) => !c.ok && /decorators\//.test(c.id));
  report("read, against es-module-lexer", checks.filter((c) => !known.includes(c)), `and ${known.length} exports after a decorator that only oxc sees`);
  report("read, sources one of the two refuses", refused);
}

// ---------------------------------------------------------------- tree

if (wants("tree")) {
  const list = scripts.filter((s) => !s.id.startsWith("corpus/"));
  list.push({ id: "a config", file: "/vite.config.ts", code: `import { defineConfig } from 'vite'\nimport react from '@vitejs/plugin-react'\nexport default defineConfig(({ mode }) => ({ plugins: [react({ include: /\\.[jt]sx$/u })], server: { port: 3_000 as number }, big: 10n, é: '😀' } satisfies object))\n` });
  const results = run(list.map((s) => ({ op: "tree", name: s.file, source: s.code, lang: langOf(s.file) })));
  const names = ["", "js", "jsx", "ts", "tsx"];
  report("tree, against parseSync", list.map((s, i) => {
    const theirs = parseSync(s.file, s.code, { lang: names[langOf(s.file)], preserveParens: false });
    const r = results[i];
    if (r.status !== "ok") return check(s.id, "refused", theirs.errors.length ? "refused" : "a tree");
    const bytes = Buffer.from(s.code);
    const ascii = bytes.length === s.code.length;
    const tree = JSON.parse(r.json, (k, v) => ((k === "start" || k === "end") && typeof v === "number" && !ascii ? bytes.subarray(0, v).toString().length : v));
    // JSON cannot hold a regular expression or a bigint; the npm package puts them back from
    // `regex` and `bigint`, which are compared.
    const plain = JSON.parse(JSON.stringify(theirs.program, (_, v) => (typeof v === "bigint" || v instanceof RegExp ? null : v)));
    return check(s.id, tree, plain);
  }));
}

// ---------------------------------------------------------------- resolve

const RESOLVE = (over = {}, rest = {}) => ({
  resolveOptions: {
    isBuild: false, isBundled: false, isProduction: false, asSrc: true, preferRelative: false, root, scan: false,
    mainFields: ["browser", "module", "jsnext:main", "jsnext", "main"], conditions: ["module", "browser", "development|production"],
    externalConditions: ["node", "module-sync"], extensions: [".mjs", ".js", ".mts", ".ts", ".jsx", ".tsx", ".json"],
    tryIndex: true, preserveSymlinks: false, tsconfigPaths: false, ...over,
  },
  environmentConsumer: "client", environmentName: "client", builtins: [], external: [], noExternal: [], dedupe: [], ...rest,
});

if (wants("resolve")) {
  const pkg = (name, json, files = {}) => {
    write(path.join(root, "node_modules", name, "package.json"), JSON.stringify({ name, version: "1.0.0", ...json }));
    for (const [f, text] of Object.entries(files)) write(path.join(root, "node_modules", name, f), text);
  };
  pkg("r-exports", { type: "module", exports: { ".": { development: "./dev.js", production: "./prod.js" }, "./sub/*": "./lib/*.js", "./only-require": { require: "./cjs.cjs" } } }, { "dev.js": "", "prod.js": "", "lib/a.js": "", "cjs.cjs": "" });
  pkg("r-main", { main: "./lib/index" }, { "lib/index.js": "", "deep.js": "" });
  pkg("r-module", { main: "./main.js", module: "./module.js" }, { "main.js": "", "module.js": "" });
  pkg("r-browser", { main: "./main.js", browser: { "./main.js": "./browser.js", fs: false, "./x.js": "./y.js" }, sideEffects: false }, { "main.js": "", "browser.js": "", "x.js": "", "y.js": "" });
  pkg("r-peer", { main: "./main.js", peerDependencies: { "not-there": "*" }, peerDependenciesMeta: { "not-there": { optional: true } } }, { "main.js": "" });
  pkg("@r/scoped", { sideEffects: ["*.css"] }, { "index.js": "", "a.css": "" });
  fs.symlinkSync(path.join(root, "node_modules/r-main"), path.join(root, "node_modules/r-link"));
  write(path.join(root, "package.json"), JSON.stringify({ name: "project", type: "module", imports: { "#a": "./src/a.ts", "#dir/*": "./src/dir/*", "#noext": "./src/b", "#pkg": "r-module", "#cond": { browser: "./src/a.ts", default: "./src/b.tsx" }, "#a?q": "./src/b.tsx" } }));
  for (const f of ["src/a.ts", "src/b.tsx", "src/dir/index.js", "src/dir/x.js", "src/é.js", "src/c.json", "src/main.ts", "abs.js", "index.html"]) write(path.join(root, f), "");
  const main = path.join(root, "src/main.ts");
  const nm = (f) => path.join(root, "node_modules", f);
  const asks = [
    ...["./a", "./a.ts", "./a.js", "./b", "./b.jsx", "./dir", "./dir/x", "./c.json", "./c", "./é.js", "./nope", "../abs", "/abs.js", "/src/a.ts?x=1", "./a.ts?raw", "./a.ts#h", ".", "/@fs" + main, "/@fs/nope.js", "file://" + main,
      "r-exports", "r-exports/sub/a", "r-exports/sub/nope", "r-exports/only-require", "r-exports/lib/a.js", "r-main", "r-main/deep", "r-main/deep.js", "r-main/lib", "r-module", "r-browser", "r-browser/x.js", "r-peer", "@r/scoped", "@r/scoped/a.css", "r-link", "not-there", "fs", "node:fs", "node:fs/promises", "path",
      "#a", "#dir/x.js", "#dir/x", "#noext", "#pkg", "#cond", "#a?q", "#a?z", "#nope", "https://x.y/z.js", "//x.y/z.js", "data:text/javascript,1", "virtual:x", "\0x", "react", "react/runtime", "__vite-browser-external"].map((id) => [id, main]),
    ["./src/a.ts", undefined], ["r-module", undefined], ["not-there", nm("r-peer/main.js")], ["not-there/sub", nm("r-peer/main.js")], ["fs", nm("r-browser/main.js")], ["./x.js", nm("r-browser/main.js")], ["./a", path.join(root, "src/nope.ts")], ["src/a.ts", path.join(root, "index.html")], ["r-module", path.join(root, "index.html")],
  ];
  const variants = { default: [{}, {}], production: [{ isProduction: true }, {}], scan: [{ asSrc: false, scan: true }, {}], require: [{ asSrc: false, isRequire: true }, {}], relative: [{ preferRelative: true }, {}], symlinks: [{ preserveSymlinks: true }, {}], dedupe: [{}, { dedupe: ["r-module"] }] };
  for (const [name, [over, rest]] of Object.entries(variants)) {
    const server = await vite.createServer({ root, configFile: false, logLevel: "silent", mode: over.isProduction ? "production" : "development", server: { middlewareMode: true, ws: false, watch: null }, optimizeDeps: { noDiscovery: true, include: [] }, resolve: { dedupe: rest.dedupe, preserveSymlinks: over.preserveSymlinks } });
    const resolveId = vite.createIdResolver(server.config, { ...over, isProduction: over.isProduction ?? false });
    const results = run(asks.map(([id, importer]) => ({ op: "resolve", options: JSON.stringify(RESOLVE(over, { ...rest, disableCache: true })), name: id, source: importer ?? "" })));
    const checks = [];
    for (const [i, [id, importer]] of asks.entries()) {
      // Vite's resolver treats \0 ids as resolved before the plugin sees them.
      let theirs;
      try { theirs = (await resolveId(server.environments.client, id, importer)) ?? "nothing"; } catch (e) { theirs = "error"; }
      const r = results[i];
      checks.push(check(`${name}: ${JSON.stringify(id)} from ${importer ?? "nowhere"}`, r.status === "ok" ? r.code : r.status === "none" ? "nothing" : "error", theirs));
    }
    await server.close();
    const count = (s) => results.filter((r) => r.status === s).length;
    report(`resolve, ${name}`, checks, `${count("ok")} found, ${count("none")} not, ${results.length - count("ok") - count("none")} errors`);
  }
  const loads = run(["__vite-browser-external", "__vite-browser-external:fs", "__vite-optional-peer-dep:not-there:r-peer", "/x.js"].map((name) => ({ op: "load", options: JSON.stringify(RESOLVE()), name })));
  const server = await vite.createServer({ root, configFile: false, logLevel: "silent", server: { middlewareMode: true, ws: false, watch: null }, optimizeDeps: { noDiscovery: true, include: [] } });
  const theirs = [];
  for (const id of ["__vite-browser-external", "__vite-browser-external:fs", "__vite-optional-peer-dep:not-there:r-peer"]) {
    const loaded = await server.environments.client.pluginContainer.load(id);
    theirs.push(typeof loaded === "string" ? loaded : loaded?.code);
  }
  await server.close();
  report("load of made-up modules", [...theirs.map((t, i) => check(String(i), loads[i].code, t)), check("a real file", loads[3].status, "none")]);
}

// ---------------------------------------------------------------- css

if (wants("css")) {
  const css = {
    plain: `.a { color: red; & .b { color: rgb(0 0 0 / 50%) } }`,
    modules: `:global(.g) .a { color: red } .b { composes: a; composes: x from './x.css'; animation: spin 1s } @keyframes spin { to { rotate: 1turn } }`,
    urls: `@import './other.css' screen; .a { background: url(./a.png) }`,
    broken: `.a { color: red`,
    invalid: `.a { colr red; } .b { color: }`,
    refused: `@media (min-width: { .a { color: red } }`,
    unicode: `.é::after { content: '😀' }`,
  };
  const options = {
    none: {}, modules: { cssModules: true }, pattern: { cssModules: { pattern: "[name]__[local]", dashedIdents: true } }, minify: { minify: true }, deps: { analyzeDependencies: true }, keep: { analyzeDependencies: { preserveImports: true } },
    old: { targets: { chrome: 80 << 16, safari: (13 << 16) | (1 << 8) } }, map: { sourceMap: true }, recover: { errorRecovery: true },
  };
  const list = Object.entries(css).flatMap(([c, code]) => Object.entries(options).map(([o, opts]) => ({ id: `${c}, ${o}`, code, opts })));
  // The npm package writes `"sourceRoot": null`, the crate leaves it out.
  const withoutRoot = ({ sourceRoot, ...map }) => (sourceRoot === null ? map : { sourceRoot, ...map });
  const ours = run(list.map((j) => ({ op: "css", options: JSON.stringify({ projectRoot: root, ...j.opts }), name: "src/a.module.css", source: j.code })));
  report("css, against lightningcss", list.map((j, i) => {
    const r = ours[i];
    const found = r.json ? JSON.parse(r.json) : {};
    const problems = r.problems ? JSON.parse(r.problems) : [];
    let theirs;
    try {
      const t = lightningcss.transform({ projectRoot: root, filename: "src/a.module.css", code: Buffer.from(j.code), ...j.opts });
      theirs = { code: t.code.toString(), map: t.map ? withoutRoot(JSON.parse(t.map.toString())) : null, exports: t.exports || null, dependencies: t.dependencies || null, warnings: t.warnings.map((w) => [w.message, w.loc.line, w.loc.column]) };
    } catch (e) {
      theirs = { error: [e.message, e.loc?.line, e.loc?.column] };
    }
    if (r.status !== "ok") return check(j.id, { error: [problems[0].message, problems[0].loc?.line, problems[0].loc?.column] }, theirs);
    return check(j.id, { code: r.code, map: r.map ? JSON.parse(r.map) : null, exports: found.exports ?? null, dependencies: found.dependencies ?? null, warnings: problems.map((p) => [p.message, p.loc?.line, p.loc?.column]) }, theirs);
  }));
}

// ---------------------------------------------------------------- bundle

if (wants("bundle")) {
  // Vite pre-bundles React for a project; the hook in blood/probe/hook.blood does the same.
  const app = path.join(tmp, "app");
  write(path.join(app, "package.json"), '{ "name": "app", "type": "module" }');
  write(path.join(app, "index.html"), '<script type="module" src="/main.js"></script>');
  write(path.join(app, "main.js"), "");
  fs.symlinkSync(path.join(here, "node_modules"), path.join(app, "node_modules"));
  const include = ["react", "react-dom", "react-dom/client", "react/jsx-dev-runtime", "react/jsx-runtime"];
  const server = await vite.createServer({ root: app, configFile: false, logLevel: "silent", cacheDir: path.join(tmp, "cache"), server: { middlewareMode: true, ws: false, watch: null }, optimizeDeps: { noDiscovery: true, include, force: true } });
  await server.environments.client.depsOptimizer.init?.();
  const metadata = server.environments.client.depsOptimizer.metadata;
  await server.close();
  const dir = path.join(tmp, "cache/deps");
  const input = Object.values(metadata.optimized).map((d) => ({ name: d.id.replace(/[/:]/g, "_").replace(/\s*>\s*/g, "___"), import: d.src }));
  const options = {
    cwd: process.cwd(), input, platform: "browser", dir, format: "esm", sourcemap: "Hidden", entryFilenames: "[name].js", logLevel: "silent",
    transform: { target: ["chrome111", "edge111", "firefox114", "safari16.4", "ios16.4"], define: { "process.env.NODE_ENV": '"development"' } },
    resolve: { extensions: [".tsx", ".ts", ".jsx", ".js", ".css", ".json"] }, moduleTypes: { ".css": "js" },
  };
  const resolvers = [RESOLVE({ root: app, asSrc: false, scan: true }), RESOLVE({ root: app, asSrc: false, scan: true, isRequire: true })];
  const [r] = run([{ op: "bundle", options: JSON.stringify(options), name: resolvers.map((o) => JSON.stringify(o)).join("\n") }]);
  if (r.status !== "ok") throw new Error(`bundle: ${r.status} ${r.problems}`);
  const files = JSON.parse(r.json);
  const theirs = fs.readdirSync(dir).filter((f) => f.endsWith(".js")).sort();
  report("bundle of React, the files", [check("names", files.filter((f) => f.type === "chunk").map((f) => f.fileName).sort(), theirs)]);
  report("bundle of React, the code", theirs.map((f) => check(f, files.find((o) => o.fileName === f)?.code, fs.readFileSync(path.join(dir, f), "utf8"))));
}

console.log(failed ? `${failed} differences` : "no differences");
process.exitCode = failed ? 1 : 0;
