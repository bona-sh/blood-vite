#!/usr/bin/env node
// Differential test of the modules a dev server serves: every case is requested from real
// Vite and from blood-vite over HTTP, and the two answers must mean the same.
//
//   node test/transform/run.mjs                      compare blood-vite with baseline.json
//   node test/transform/run.mjs --update             record newly passing cases
//   node test/transform/run.mjs --control            check the suite itself (see below)
//   node test/transform/run.mjs jsx/ corpus/zod      only cases whose id contains one of these
//   node test/transform/run.mjs --show jsx/fragment  print both served modules
//   node test/transform/run.mjs --failures           one line per failing case
//   node test/transform/run.mjs --native             the native program, see below
//   BLOOD_VITE_DIR=/some/node_modules/vite node ...  test another copy of blood-vite
//
// blood-vite is tested the way a project gets it: packed and installed as `vite`. A run counts
// only when that package answered and used Blood.
//
// Two modules are the same when both parse as ES modules, export equal values and have equal
// effects when run, together with everything they import. Cases marked `ast` cannot be run (or
// show nothing when run); there both must have equal syntax trees (positions, quotes and
// parentheses removed). `exact` cases need both checks. `fn` cases export functions, compared
// by name, whose results are exported too.
//
// --control runs a second real Vite (must pass everything, by both checks where both apply),
// a server that answers nothing (must pass nothing) and one that serves files untouched.
//
// Without --native it is the Node engine that is tested. With it the command `vite` runs in the folder
// of the cases, one case at a time, and what comes back is compared with Vite as above. Only cases
// without a config or with one that the native program reads take part. It gives the project to Node at
// the first file that it does not know, so after such a case it is started again, and the case counts
// for Node. native.json holds which cases are which; a case that changes sides fails the run.
//
// Case files are fixtures/*.cases: `=== name.ext flags` starts a case, `--- path` adds a file
// next to it. Flags: ast, exact, fn, names (CSS module
// class names must be the same too), error (must be refused; the `ok` file beside it must be served),
// direct (requested as a stylesheet), crlf, bom, config=, query=, via= (see serve.mjs).
import { fork, spawn, execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath, pathToFileURL } from "node:url";

if (!vm.SourceTextModule) {
  const again = spawn(process.execPath, ["--experimental-vm-modules", "--no-warnings", ...process.argv.slice(1)], { stdio: ["inherit", "inherit", "inherit", "ipc"] });
  for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(sig, () => again.kill(sig));
  process.exit(await new Promise((ok) => again.once("exit", (code) => ok(code ?? 1))));
}
// The parent above holds the other end; when it is killed, stop too.
process.once("disconnect", () => process.exit(130));
process.channel?.unref();
const { assertOurs, bloodEvidence, installAsVite, NATIVE_PACKAGE, nativeProgram } = await import("../package.mjs");
const { startCommand } = await import("../native.mjs");
const { checkoutDir, VITE_TAG } = await import("../conformance/setup.mjs");
const { diffTrees, evaluate, isJs, normalizeCss, toTree } = await import("./compare.mjs");

const VITE_VERSION = VITE_TAG.slice(1);
const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "../..");
const baselineFile = path.join(here, "baseline.json");
const nativeFile = path.join(here, "native.json");
const args = process.argv.slice(2);
const flags = new Set(args.filter((a) => a.startsWith("--")));
const filters = args.filter((a) => !a.startsWith("--"));
const unknown = [...flags].filter((f) => !["--update", "--control", "--show", "--failures", "--native"].includes(f));
if (unknown.length) {
  console.error(`unknown flag: ${unknown.join(" ")}\nflags: --update --control --show --failures --native`);
  process.exit(2);
}
const inScope = (id) => !filters.length || filters.some((f) => id.includes(f));
const PARALLEL = 12;
const TIMEOUT = 5000;

const viteDir = path.join(checkoutDir, "packages/vite");
if (!fs.existsSync(path.join(viteDir, "dist/node/index.js"))) {
  console.error(`Vite ${VITE_VERSION} not found in ${checkoutDir}. Run: node test/conformance/setup.mjs`);
  process.exit(2);
}
const requireFromVite = createRequire(path.join(fs.realpathSync(viteDir), "package.json"));
const { parseSync } = await import(pathToFileURL(requireFromVite.resolve("rolldown/utils")).href);
const lightningcss = requireFromVite("lightningcss");

const needsBlood = !flags.has("--control");
const bloodDir = needsBlood ? path.resolve(process.env.BLOOD_VITE_DIR || installAsVite()) : "";
if (needsBlood) assertOurs(bloodDir);
const ENTRIES = {
  vite: path.join(viteDir, "dist/node/index.js"),
  blood: path.join(bloodDir, "dist/node/index.js"),
};

// ---------------------------------------------------------------- cases

const GENERATED = {
  largeJson: () => JSON.stringify(Object.fromEntries(Array.from({ length: 600 }, (_, i) => [`key${i}`, { id: i, name: `row "${i}"`, tags: ["a", null, i % 2 === 0] }]))),
};

function parseFiles(text, marker) {
  const parts = [];
  for (const line of text.split("\n")) {
    if (line.startsWith(marker)) parts.push({ head: line.slice(marker.length).trim(), lines: [] });
    else if (parts.length) parts.at(-1).lines.push(line);
  }
  return parts;
}

function loadCases() {
  const cases = [];
  for (const file of fs.readdirSync(path.join(here, "fixtures")).filter((f) => f.endsWith(".cases")).sort()) {
    const group = file.slice(0, -6);
    for (const { head, lines } of parseFiles(fs.readFileSync(path.join(here, "fixtures", file), "utf8"), "=== ")) {
      const [name, ...words] = head.split(/\s+/);
      const opts = Object.fromEntries(words.map((w) => (w.includes("=") ? [w.slice(0, w.indexOf("=")), w.slice(w.indexOf("=") + 1)] : [w, true])));
      const at = lines.findIndex((l) => l.startsWith("--- "));
      let main = (at < 0 ? lines : lines.slice(0, at)).join("\n").replace(/\n+$/, "\n");
      if (opts.generate) main = GENERATED[opts.generate]();
      if (main === "\n") main = "";
      if (opts.crlf) main = main.replace(/\n/g, "\r\n");
      if (opts.bom) main = `\uFEFF${main}`;
      const ext = name.slice(name.indexOf("."));
      const dir = `/cases/${group}/${name.replaceAll(".", "-")}`;
      const extra = at < 0 ? [] : parseFiles(lines.slice(at).join("\n"), "--- ").map((f) => [`${dir}/${f.head}`, f.lines.join("\n").replace(/\n+$/, "\n")]);
      const files = [[`${dir}/main${ext}`, main], ...extra];
      const cssSource = files.filter(([f]) => f.endsWith(".css")).map(([, s]) => s).join("\n");
      const ok = extra.find(([f]) => /\/ok\.\w+$/.test(f));
      cases.push({ id: `${group}/${name}`, group, config: "default", ...opts, files, cssSource, url: `${dir}/main${ext}${opts.query || ""}`, okUrl: ok && ok[0] + (opts.query || "") });
    }
  }
  const twice = cases.find((c, i) => cases.findIndex((d) => d.id === c.id) !== i);
  if (twice) throw new Error(`two cases are named ${twice.id}`);
  return cases;
}

// Published TypeScript, TSX and JavaScript sources, pinned by version and hash.
async function loadCorpus() {
  const cache = process.env.BLOOD_VITE_TRANSFORM_CORPUS || path.join(repoRoot, ".conformance/transform-corpus");
  const cases = [];
  const pins = JSON.parse(fs.readFileSync(path.join(here, "corpus.json"), "utf8"));
  await Promise.all(pins.map(async (pin) => {
    pin.dir = path.join(cache, `${pin.name.replace("/", "__")}-${pin.version}`);
    if (fs.existsSync(pin.dir)) return;
    const url = `https://registry.npmjs.org/${pin.name}/-/${pin.name.split("/").at(-1)}-${pin.version}.tgz`;
    const res = await fetch(url);
    if (!res.ok) throw new Error(`${url}: ${res.status}`);
    const bytes = Buffer.from(await res.arrayBuffer());
    const integrity = `sha512-${createHash("sha512").update(bytes).digest("base64")}`;
    if (integrity !== pin.integrity) throw new Error(`${url}: hash ${integrity} is not the pinned one`);
    const tmp = `${pin.dir}.${process.pid}`;
    fs.mkdirSync(tmp, { recursive: true });
    fs.writeFileSync(`${tmp}.tgz`, bytes);
    execFileSync("tar", ["-xzf", `${tmp}.tgz`, "-C", tmp, "--strip-components", "1"]);
    fs.rmSync(`${tmp}.tgz`);
    try { fs.renameSync(tmp, pin.dir); } catch { fs.rmSync(tmp, { recursive: true, force: true }); }
  }));
  for (const pin of pins) {
    const files = fs.readdirSync(pin.dir, { recursive: true }).map(String)
      .filter((f) => new RegExp(pin.files).test(f) && !(pin.skip && new RegExp(pin.skip).test(f)) && !/\.d\.[mc]?ts$/.test(f)).sort();
    if (files.length !== pin.count) throw new Error(`${pin.name}: expected ${pin.count} files, found ${files.length}`);
    const base = `/corpus/${pin.name.replace("/", "__")}`;
    for (const f of files) {
      cases.push({ id: `corpus/${pin.name}/${f}`, group: `corpus/${pin.name}`, config: "default", ast: true, corpus: true, files: [[`${base}/${f}`, fs.readFileSync(path.join(pin.dir, f), "utf8")]], url: `${base}/${f}` });
    }
  }
  return cases;
}

// Vite looks here for what to bundle, so that no case starts that again.
function pageWithDependencies(cases, files) {
  const have = new Set(files.map(([f]) => f));
  const pkgExports = new Map();
  for (const [f, text] of files) {
    if (/^\/node_modules\/(?:@[^/]+\/)?[^/]+\/package\.json$/.test(f)) {
      try { pkgExports.set(f.slice(14, -13), JSON.parse(text).exports); } catch {}
    }
  }
  const names = new Set(["react", "react/jsx-dev-runtime"]);
  for (const [, source] of cases.flatMap((c) => c.files)) {
    for (const [, spec] of source.matchAll(/(?:from|import|import\()\s*['"]([@\w][^'"\n]*)['"]/g)) {
      const file = `/node_modules/${spec}`;
      const pkg = spec.split("/").slice(0, spec.startsWith("@") ? 2 : 1).join("/");
      const sub = `./${spec.slice(pkg.length + 1)}`;
      if (["", ".js", "/index.js", "/package.json"].some((e) => have.has(file + e)) || (!spec.endsWith(".css") && spec.length > pkg.length && pkgExports.get(pkg)?.[sub])) names.add(spec);
    }
  }
  return [["/index.html", '<script type="module" src="/dependencies.js"></script>'], ["/dependencies.js", [...names].map((n) => `import(${JSON.stringify(n)})\n`).join("")]];
}

/** Empty packages for everything the corpus imports but the project does not have. */
function corpusStubs(cases) {
  const have = new Set(cases.flatMap((c) => c.files.map(([f]) => f)));
  const out = new Map();
  for (const c of cases) {
    const [file, source] = c.files[0];
    for (const [, spec] of source.matchAll(/(?:from|import|import\()\s*['"]([^'"\n]+)['"]/g)) {
      if (spec.startsWith(".")) {
        // A relative file outside the pinned selection.
        const target = path.posix.join(path.posix.dirname(file), spec);
        const stem = target.replace(/\.[cm]?jsx?$/, "");
        if (![target, stem].some((t) => ["", ".ts", ".tsx", ".js", ".mjs", "/index.ts", "/index.tsx", "/index.js"].some((e) => have.has(t + e)))) {
          if (!out.has(target)) out.set(/\.\w+$/.test(target) ? target : `${target}.js`, target.endsWith(".json") ? "{}" : "export {}\n");
        }
      } else if (spec[0] === "#") {
        const dir = file.split("/").slice(0, 3).join("/");
        const imports = { ...JSON.parse(out.get(`${dir}/package.json`) || "{}").imports, [spec]: "./stub.js" };
        out.set(`${dir}/package.json`, JSON.stringify({ type: "module", imports }));
        out.set(`${dir}/stub.js`, "export {}\n");
      } else if (/^[@\w]/.test(spec) && !spec.startsWith("node:")) {
        const name = spec.split("/").slice(0, spec[0] === "@" ? 2 : 1).join("/");
        if (name === "react" && !/^react\/(compiler)/.test(spec)) continue;
        out.set(`/node_modules/${name}/package.json`, JSON.stringify({ name, version: "1.0.0", type: "module" }));
        out.set(`/node_modules/${name}/index.js`, "export {}\n");
        if (spec !== name) out.set(`/node_modules/${spec}${/\.\w+$/.test(spec) ? "" : ".js"}`, "export {}\n");
      }
    }
  }
  return [...out];
}

// ---------------------------------------------------------------- servers

const tmpRoot = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "bv-transform-")));
const evidence = { vite: bloodEvidence(path.join(tmpRoot, "vite.blood")), blood: bloodEvidence(path.join(tmpRoot, "blood.blood")) };
const children = new Set();
const cleanUp = () => {
  for (const c of children) c.kill("SIGKILL");
  fs.rmSync(tmpRoot, { recursive: true, force: true, maxRetries: 3 });
};
process.on("exit", cleanUp);
for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(sig, () => process.exit(130));

class ServerLost extends Error {}

class Target {
  constructor(name, label, cases, discover = false) {
    this.name = name;
    this.discover = discover;
    this.roots = {};
    this.lost = 0;
    const shared = parseFiles(fs.readFileSync(path.join(here, "fixtures/shared.files"), "utf8"), "--- ").map((f) => [`/${f.head}`, `${f.lines.join("\n").replace(/\n+$/, "")}\n`]);
    for (const config of new Set(cases.map((c) => c.config))) {
      const root = (this.roots[config] = path.join(tmpRoot, label, config));
      const mine = cases.filter((c) => c.config === config);
      const files = [...shared, ...corpusStubs(mine.filter((c) => c.corpus)), ...mine.flatMap((c) => c.files)];
      if (discover) files.push(...pageWithDependencies(mine, files));
      for (const [f, text] of files) {
        fs.mkdirSync(path.dirname(root + f), { recursive: true });
        fs.writeFileSync(root + f, text);
      }
    }
  }

  async start() {
    const child = fork(path.join(here, "serve.mjs"), {
      stdio: ["ignore", "ignore", "pipe", "ipc"],
      execArgv: ["--no-warnings"],
      env: { ...process.env, NODE_ENV: undefined, BLOOD_EVIDENCE: evidence[this.name]?.file, TRANSFORM_SERVE: JSON.stringify({ target: this.name, entry: ENTRIES[this.name], roots: this.roots, discover: this.discover }) },
    });
    children.add(child);
    this.child = child;
    this.calls = new Map();
    let stderr = "";
    child.stderr.on("data", (d) => { stderr = (stderr + d).slice(-4000); });
    const calls = this.calls;
    await new Promise((ok, no) => {
      const timer = setTimeout(() => no(new Error(`${this.name} did not start in 20 s\n${stderr}`)), 20000);
      child.once("exit", () => {
        clearTimeout(timer);
        children.delete(child);
        for (const call of calls.values()) call.no(new ServerLost("the server process exited"));
        no(new Error(`${this.name} exited while starting\n${stderr}`));
      });
      child.on("message", (m) => {
        if (m.ready) {
          clearTimeout(timer);
          this.origins = m.origins;
          this.errors = m.errors;
          ok();
        } else {
          const call = calls.get(m.id);
          calls.delete(m.id);
          if (call) "error" in m ? call.no(new Error(m.error)) : call.ok(m.value);
        }
      });
    });
  }

  /** Replaces a hung or dead child; requests that were waiting on it share one restart. */
  restart(child) {
    if (child !== this.child) return this.restarting;
    this.lost++;
    this.child = null;
    child.kill("SIGKILL");
    return (this.restarting = this.start());
  }

  async guarded(work) {
    if (this.restarting) await this.restarting;
    const child = this.child;
    let timer;
    try {
      return await Promise.race([work(), new Promise((_, no) => { timer = setTimeout(() => no(new ServerLost(`no answer in ${TIMEOUT / 1000} s`)), TIMEOUT); })]);
    } catch (e) {
      if (e instanceof ServerLost || /ECONNREFUSED|ECONNRESET|socket|terminated/i.test(`${e.cause?.code} ${e.cause?.message} ${e.message}`)) {
        await this.restart(child);
        const lost = e instanceof ServerLost ? e : new ServerLost("the server dropped the connection");
        lost.by = this;
        throw lost;
      }
      throw e;
    } finally {
      clearTimeout(timer);
    }
  }

  fetch(config, url, accept = "*/*") {
    if (this.errors[config]) throw new Error(this.errors[config]);
    return this.guarded(async () => {
      const res = await fetch(this.origins[config] + url, { headers: { accept, "sec-fetch-dest": accept === "*/*" ? "script" : "style" }, redirect: "manual" });
      return { status: res.status, mime: res.headers.get("content-type") || "", text: new TextDecoder("utf-8", { ignoreBOM: true }).decode(await res.arrayBuffer()) };
    });
  }

  call(via, config, url) {
    return this.guarded(() => new Promise((ok, no) => {
      const id = Math.random();
      this.calls.set(id, { ok, no });
      this.child.send({ id, via, config, url });
    }));
  }

  env(config) {
    return { root: this.roots[config], origin: this.origins[config] };
  }

  /** The served module as { code }, or { why } when it is not a JavaScript module. */
  async module(c, url) {
    if (c.via === "transformRequest" || c.via === "ssrTransform") {
      const code = await this.call(c.via, c.config, url);
      return typeof code === "string" ? { code } : { why: "transformRequest returned nothing" };
    }
    const r = await this.fetch(c.config, url);
    if (r.status !== 200) return { status: r.status, why: `HTTP ${r.status}` };
    if (!isJs(r.mime)) return { status: 200, why: `served as ${r.mime || "no type"}` };
    return { code: r.text };
  }

  async run(c, url, code) {
    // A page loads the client first, and the client's env module installs `define` globals.
    const before = c.config === "define" ? /import\s*["']([^"']*env[^"']*)["']/.exec((await this.fetch(c.config, "/@vite/client")).text)?.[1] : undefined;
    return evaluate({
      before,
      origin: this.env(c.config).origin, url, code, env: this.env(c.config), lightningcss, cssSource: c.names ? "" : c.cssSource,
      load: async (p) => {
        const r = await this.fetch(c.config, p);
        if (r.status !== 200) throw new Error(`import of ${p}: HTTP ${r.status}`);
        if (!isJs(r.mime)) throw new Error(`import of ${p}: served as ${r.mime || "no type"}`);
        return r.text;
      },
    });
  }
}

// Configs that the native program can read, as files.
const NATIVE_CONFIGS = {
  default: null,
  define: `export default { define: { __VERSION__: JSON.stringify("1.2.3"), __FLAG__: true, __OBJ__: { a: 5 } } }\n`,
};

/** The command `vite`, in one folder for each config. */
class Command extends Target {
  constructor(cases) {
    super("command", "native", cases, true);
    this.running = {};
    this.wrong = [];
    this.starts = 0;
    for (const [config, root] of Object.entries(this.roots)) if (NATIVE_CONFIGS[config]) fs.writeFileSync(path.join(root, "vite.config.js"), NATIVE_CONFIGS[config]);
  }

  async start(config) {
    this.starts++;
    return (this.running[config] = await startCommand(path.join(bloodDir, "../.bin/vite"), this.roots[config], { native: path.join(bloodDir, "..", NATIVE_PACKAGE, "bin/blood-vite") }));
  }

  // While the project goes to Node the answer is 503 or nothing. A page asks again, and so does this.
  async fetch(config, url, accept = "*/*") {
    const { origin } = this.running[config] ?? (await this.start(config));
    const until = Date.now() + 15_000;
    for (;;) {
      try {
        const res = await fetch(origin + url, { headers: { accept, "sec-fetch-dest": accept === "*/*" ? "script" : "style", connection: "close" }, redirect: "manual", signal: AbortSignal.timeout(10_000) });
        const text = new TextDecoder("utf-8", { ignoreBOM: true }).decode(await res.arrayBuffer());
        if (res.status !== 503) return { status: res.status, mime: res.headers.get("content-type") || "", text };
      } catch (e) {
        if (!/ECONNREFUSED|ECONNRESET|EPIPE|UND_ERR_SOCKET|other side closed|socket|terminated/i.test(`${e.cause?.code} ${e.cause?.message} ${e.message}`)) throw e;
      }
      if (Date.now() > until) throw new Error("no answer in 15 s");
      await new Promise((ok) => setTimeout(ok, 20));
    }
  }

  env(config) {
    return { root: this.roots[config], origin: this.running[config]?.origin };
  }

  async stop(config) {
    const server = this.running[config];
    if (!server) return;
    const { wrong } = server.who();
    if (wrong) this.wrong.push(wrong);
    await server.stop();
    delete this.running[config];
  }

  /** Who served what came since the last call: "native", or why it was Node. */
  async servedBy(config) {
    if (!this.running[config]) return "native"; // the case needed no answer
    const given = this.running[config].events().find((e) => e.event === "fallback");
    if (!given) return "native";
    await this.stop(config);
    return given.reason;
  }
}

// ---------------------------------------------------------------- judging

class BrokenCase extends Error {}
const line = (e) => `${e?.name ?? "Error"}: ${String(e?.message ?? e).split("\n")[0]}`;
const attempt = async (f) => {
  try { return { value: await f() }; } catch (e) { if (e instanceof ServerLost) throw e; return { why: line(e) }; }
};
const parses = (code) => {
  try { new vm.SourceTextModule(code); return null; } catch (e) { return `does not parse: ${e.message}`; }
};
const firstDiff = (a, b) => {
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  const from = Math.max(0, i - 25);
  return `want ...${a.slice(from, i + 60)} got ...${b.slice(from, i + 60)}`.replaceAll("\n", " ");
};

/** Returns { pass, by, why }. `strict` demands every check that applies, not just one. */
async function judge(c, vite, other, strict) {
  if (c.error) {
    const want = await vite.module(c, c.url);
    if (!want.why) throw new BrokenCase("real Vite accepts it");
    const got = await other.module(c, c.url);
    if (!(got.status >= 400)) return { pass: false, why: `real Vite refuses this (${want.why}), it was served` };
    if (got.status !== want.status) return { pass: false, why: `want HTTP ${want.status}, got ${got.status}` };
    return judge({ ...c, error: false, url: c.okUrl }, vite, other, strict);
  }
  if (c.direct) {
    const [w, g] = await Promise.all([vite, other].map((t) => t.fetch(c.config, c.url, "text/css,*/*;q=0.1")));
    if (w.status !== 200 || !w.mime.startsWith("text/css")) throw new BrokenCase(`real Vite: ${w.status} ${w.mime}`);
    if (g.status !== 200 || !g.mime.startsWith("text/css")) return { pass: false, why: `HTTP ${g.status} ${g.mime}` };
    const [a, b] = [normalizeCss(w.text, lightningcss, vite.env(c.config)), normalizeCss(g.text, lightningcss, other.env(c.config))];
    return a === b ? { pass: true, by: "value" } : { pass: false, why: firstDiff(a, b) };
  }
  if (c.via === "ssrLoad") {
    const want = await attempt(() => vite.call(c.via, c.config, c.url));
    if (want.why) throw new BrokenCase(want.why);
    const got = await attempt(() => other.call(c.via, c.config, c.url));
    if (got.why) return { pass: false, why: got.why };
    return got.value === want.value ? { pass: true, by: "value" } : { pass: false, why: firstDiff(want.value, got.value) };
  }

  const want = await attempt(() => vite.module(c, c.url));
  const check = c.ast ? () => null : parses; // V8 lags behind on decorators and `using`; toTree parses every case
  const wantWhy = want.why || want.value.why || check(want.value.code);
  if (wantWhy) throw new BrokenCase(wantWhy);
  const got = await attempt(() => other.module(c, c.url));
  const gotWhy = got.why || got.value.why || check(got.value.code);
  if (gotWhy) return { pass: false, why: gotWhy };

  if (!c.ast && c.via !== "ssrTransform") {
    const w = await attempt(() => vite.run(c, c.url, want.value.code));
    if (w.why) throw new BrokenCase(w.why);
    if (w.value.opaque && !c.fn) throw new BrokenCase("exports a function: export a value, or mark it `fn` or `ast`");
    if (w.value.empty) throw new BrokenCase("has no exports and no effects: mark it `ast`");
    const g = await attempt(() => other.run(c, c.url, got.value.code));
    const valueWhy = g.why || (g.value.text === w.value.text ? null : firstDiff(w.value.text, g.value.text));
    // Equal text proves nothing when it does not run the same: what it imports is wrong.
    if (valueWhy) return { pass: false, why: valueWhy };
    if (!strict && !c.exact) return { pass: true, by: "value" };
  }
  const w = await attempt(() => toTree(want.value.code, parseSync, vite.env(c.config)));
  if (w.why) throw new BrokenCase(w.why);
  const g = await attempt(() => toTree(got.value.code, parseSync, other.env(c.config)));
  const treeWhy = g.why || diffTrees(w.value, g.value);
  return treeWhy ? { pass: false, why: treeWhy } : { pass: true, by: "ast" };
}

async function compare(cases, name, { strict = false, vite } = {}) {
  const other = new Target(name, `${name}-under-test`, cases);
  await other.start();
  const results = new Map();
  const broken = [];
  const one = async (c, last) => {
    try {
      results.set(c.id, await judge(c, vite, other, strict));
    } catch (e) {
      if (e instanceof ServerLost) {
        if (last && e.by === vite) broken.push(`${c.id}: real Vite: ${e.message}`);
        else if (last) results.set(c.id, { pass: false, why: `${e.message} (server hung or crashed)` });
        else return c;
      } else if (e instanceof BrokenCase) broken.push(`${c.id}: ${e.message}`);
      else results.set(c.id, { pass: false, why: line(e) });
    }
  };
  const queue = [...cases];
  const again = [];
  await Promise.all(Array.from({ length: PARALLEL }, async () => {
    for (let c; (c = queue.shift()); ) if (await one(c, false)) again.push(c);
  }));
  // A hang also takes down whatever ran beside it, so those cases get a second go alone.
  for (const c of again) await one(c, true);
  other.child?.kill("SIGKILL");
  if (broken.length) {
    console.error(`${broken.length} cases are broken: real Vite itself does not do what they say\n  ${broken.join("\n  ")}`);
    process.exit(2);
  }
  return { results, lost: other.lost };
}

// ---------------------------------------------------------------- main

const t0 = Date.now();
const cases = [...loadCases(), ...(await loadCorpus())].filter((c) => inScope(c.id));
if (!cases.length) {
  console.error(`no case matches ${filters.join(" ")}`);
  process.exit(2);
}
const pct = (n, of) => `${n} of ${of} (${((100 * n) / of).toFixed(1)}%)`;
const seconds = () => `${((Date.now() - t0) / 1000).toFixed(1)} s`;
if (flags.has("--native")) process.exit(await nativeRun());
const vite = new Target("vite", "vite", cases);
await vite.start();
if (Object.keys(vite.errors).length) throw new Error(`real Vite does not start: ${JSON.stringify(vite.errors)}`);

if (flags.has("--show")) {
  const blood = new Target("blood", "blood-under-test", cases);
  await blood.start();
  for (const c of cases.slice(0, 5)) {
    for (const t of [vite, blood]) {
      const m = await attempt(() => (c.direct ? t.fetch(c.config, c.url, "text/css").then((r) => ({ code: r.text })) : c.via === "ssrLoad" ? t.call(c.via, c.config, c.url).then((code) => ({ code })) : t.module(c, c.url)));
      const code = (m.value?.code ?? "").replace(/\n*\/\/# sourceMappingURL=.*/g, "");
      const ran = m.value?.code && !c.ast && !c.direct && !c.error && !c.via?.startsWith("ssr") ? await attempt(() => t.run(c, c.url, m.value.code)) : null;
      console.log(`\n######## ${c.id} from ${t.name}  ${m.why || m.value?.why || ""}\n${code}${ran ? `\n---- run: ${ran.why || ran.value.text}` : ""}`);
    }
  }
  process.exit(0);
}

if (flags.has("--control")) {
  let bad = false;
  for (const [name, note] of [["vite", "must be all"], ["null", "must be none"], ["static", "files served untouched"]]) {
    const { results } = await compare(cases, name, { vite, strict: name === "vite" });
    const failed = [...results].filter(([, r]) => !r.pass);
    console.log(`${name.padEnd(7)} ${pct(results.size - failed.length, results.size)}  ${note}`);
    if (name === "vite" && failed.length) bad = !console.log(`  ${failed.map(([id, r]) => `${id}: ${r.why}`).join("\n  ")}`);
    if (name === "null" && failed.length !== results.size) bad = !console.log(`  passes with no server: ${[...results].filter(([, r]) => r.pass).map(([id]) => id).join(", ")}`);
  }
  console.log(seconds());
  process.exit(bad ? 1 : 0);
}

const { results, lost: restarts } = await compare(cases, "blood", { vite });
const [inVite, inBlood] = [evidence.vite, evidence.blood].map((e) => [...e.read().values()].flat());
if (inVite.length || !inBlood.includes("scan")) {
  console.error(inVite.length ? "Blood ran in real Vite, which has none" : "blood-vite answered without using Blood");
  process.exit(2);
}
const passed = new Set(cases.map((c) => c.id).filter((id) => results.get(id).pass));
const baseline = fs.existsSync(baselineFile) ? JSON.parse(fs.readFileSync(baselineFile, "utf8")) : [];
const lost = baseline.filter((id) => inScope(id) && !passed.has(id));
const gained = [...passed].filter((id) => !baseline.includes(id));

const groups = {};
for (const c of cases) {
  const g = (groups[c.group] ??= { passed: 0, total: 0, why: "" });
  const r = results.get(c.id);
  g.total++;
  if (r.pass) g.passed++;
  else g.why ||= `${path.basename(c.id)}: ${r.why}`;
}
for (const [name, g] of Object.entries(groups)) console.log(`${String(g.passed).padStart(4)}/${String(g.total).padEnd(4)} ${name.padEnd(32)} ${g.why.slice(0, 120)}`);
if (flags.has("--failures")) {
  console.log("");
  for (const [id, r] of [...results].sort()) if (!r.pass) console.log(`${id}\n    ${r.why.slice(0, 300)}`);
}
if (restarts) console.log(`\nblood-vite hung or crashed and was restarted ${restarts} times.`);
const small = cases.filter((c) => !c.corpus);
if (small.length && small.length < cases.length) console.log(`\nsmall cases ${pct(small.filter((c) => passed.has(c.id)).length, small.length)}, corpus files ${pct(cases.filter((c) => c.corpus && passed.has(c.id)).length, cases.length - small.length)}`);
console.log(`${pct(passed.size, cases.length)} mean the same as real Vite ${VITE_VERSION}. ${seconds()}`);

if (flags.has("--update")) {
  fs.writeFileSync(baselineFile, JSON.stringify([...baseline.filter((id) => !inScope(id)), ...passed].sort(), null, 1) + "\n");
  console.log(`baseline.json updated: +${gained.length} -${lost.length}`);
} else {
  if (gained.length) console.log(`${gained.length} newly passing, run with --update to record them.`);
  if (lost.length) {
    console.log(`\n${lost.length} REGRESSED:\n  ${lost.slice(0, 40).map((id) => `${id}: ${results.get(id)?.why ?? "no such case any more"}`).join("\n  ")}`);
    process.exit(1);
  }
}
process.exit(0);

async function nativeRun() {
  const mine = cases.filter((c) => c.config in NATIVE_CONFIGS && !c.via);
  if (!mine.length) throw new Error("none of these cases can be for the native program");
  if (!nativeProgram()) return 2;
  const vite = new Target("vite", "vite", mine, true);
  await vite.start();
  const ours = new Command(mine);
  // The first answer waits for the dependencies, in both.
  for (const config of Object.keys(ours.roots)) for (const t of [vite, ours]) await t.fetch(config, "/dependencies.js");
  const known = fs.existsSync(nativeFile) ? JSON.parse(fs.readFileSync(nativeFile, "utf8")) : {};
  const now = {};
  const why = {};
  for (const c of mine) {
    let r;
    try {
      r = await judge(c, vite, ours, false);
    } catch (e) {
      if (e instanceof BrokenCase) { console.error(`${c.id}: real Vite: ${e.message}`); return 2; }
      r = { pass: false, why: line(e) };
    }
    const by = await ours.servedBy(c.config);
    now[c.id] = `${by === "native" ? "native" : `Node: ${by}`}${r.pass ? "" : ", fails"}`;
    if (!r.pass) why[c.id] = r.why;
  }
  for (const config of Object.keys(ours.roots)) await ours.stop(config);
  const ids = Object.keys(now);
  const count = (list) => `${list.filter((id) => !why[id]).length} of ${list.length} mean the same as in Vite`;
  const native = ids.filter((id) => now[id].startsWith("native"));
  const node = ids.filter((id) => !native.includes(id));
  console.log(`The native program served ${native.length} cases: ${count(native)}`);
  console.log(`It gave ${node.length} to Node: ${count(node)}`);
  const reasons = {};
  for (const id of node) (reasons[now[id].replace(/^Node: |, fails$/g, "")] ??= []).push(id);
  for (const [reason, list] of Object.entries(reasons).sort(([, a], [, b]) => b.length - a.length)) console.log(`  ${String(list.length).padStart(4)} ${reason}`);
  for (const id of ids) if (why[id]) console.log(`  fails, served by ${native.includes(id) ? "the native program" : "Node"}: ${id}: ${why[id].slice(0, 300)}`);
  console.log(`Not asked: ${cases.length - mine.length} cases with a config for Node, or by a function of the server. The program was started ${ours.starts} times. ${seconds()}`);
  if (ours.wrong.length) { console.error(`This run proves nothing:\n  ${[...new Set(ours.wrong)].join("\n  ")}`); return 2; }
  if (flags.has("--update")) {
    fs.writeFileSync(nativeFile, JSON.stringify(Object.fromEntries(Object.entries({ ...(filters.length && known), ...now }).sort(([a], [b]) => (a < b ? -1 : 1))), null, 1) + "\n");
    console.log("native.json updated");
    return 0;
  }
  const other = ids.filter((id) => now[id] !== known[id] && !(known[id] === `${now[id]}, fails`));
  if (other.length) console.log(`\n${other.length} OTHER THAN RECORDED:\n  ${other.slice(0, 40).map((id) => `${id}: ${now[id]}, in native.json ${known[id]}`).join("\n  ")}`);
  return other.length ? 1 : 0;
}
