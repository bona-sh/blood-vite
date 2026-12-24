#!/usr/bin/env node
// What the native tools cost when Blood calls them, and what the same work costs in Vite's Node.
//   (cd native/rust/blood && blood build bench.main --release -o ../target/bench)
//   CORPUS=dir node native/rust/test/bench.mjs [ROUNDS]
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const bench = path.join(here, "../target/bench");
const rounds = Number(process.argv[2] || 20);
const vite = await import(pathToFileURL(path.join(here, "node_modules/vite/dist/node/index.js")).href);
const lexer = await import(pathToFileURL(createRequire(path.join(here, "package.json")).resolve("es-module-lexer")).href);
const { transformSync, TsconfigCache } = await import(pathToFileURL(createRequire(fs.realpathSync(path.join(here, "node_modules/vite/package.json"))).resolve("rolldown/utils")).href);
await lexer.init();
if (!process.env.CORPUS) throw new Error("set CORPUS to the unpacked packages of test/transform");

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "bv-bench-")));
process.on("exit", () => fs.rmSync(tmp, { recursive: true, force: true }));
const root = path.join(tmp, "app");
fs.mkdirSync(root);
fs.writeFileSync(path.join(root, "main.js"), "");
fs.symlinkSync(path.join(here, "node_modules"), path.join(root, "node_modules"));

const oxc = { cwd: "/", sourcemap: true, jsx: { development: true, runtime: "automatic", importSource: "react", refresh: true } };
const files = fs.readdirSync(process.env.CORPUS, { recursive: true }).map(String).sort()
  .filter((f) => /\/src\/.*\.tsx?$/.test(f) && !/\.d\.ts$|\.test|__tests__|(^|\/)tests\//.test(f)).map((f) => path.join(process.env.CORPUS, f));
const sources = files.map((name) => ({ name, text: fs.readFileSync(name, "utf8") }));
const cache = new TsconfigCache();
const lang = (f) => path.extname(f).slice(1);
const good = sources.filter((s) => !transformSync(s.name, s.text, { ...oxc, lang: lang(s.name) }, cache).errors.length);
fs.writeFileSync(path.join(tmp, "files.txt"), good.map((s) => s.name).join("\n"));

const best = (work) => {
  let ns = Infinity;
  for (let i = 0; i < rounds; i++) {
    const from = process.hrtime.bigint();
    work();
    ns = Math.min(ns, Number(process.hrtime.bigint() - from));
  }
  return ns;
};
const outputs = good.map((s) => transformSync(s.name, s.text, { ...oxc, lang: lang(s.name) }, cache).code);
const theirs = {
  "transform, map and read, per file": best(() => { for (const s of good) { const r = transformSync(s.name, s.text, { ...oxc, lang: lang(s.name) }, cache); lexer.parse(r.code); r.map.mappings; } }) / good.length,
  "read, per file": best(() => outputs.forEach((c) => lexer.parse(c))) / good.length,
};

const ours = execFileSync(bench, ["all", path.join(tmp, "files.txt"), root, String(rounds)]).toString().trim().split("\n").map((l) => JSON.parse(l));
const us = (ns) => (ns === undefined ? "" : ns < 1 ? "under 1 ns" : `${(ns / 1000).toFixed(ns < 10000 ? 2 : 1)} us`);
const bytes = ours.pop().ns;
console.log(`${good.length} files, ${(bytes / 1024 / good.length).toFixed(1)} KB on average; best of ${rounds}; load ${os.loadavg()[0].toFixed(1)}`);
for (const { name, ns } of ours) console.log(`${name.padEnd(56)}${us(ns).padStart(12)}   ${theirs[name] ? `in Node ${us(theirs[name])}` : ""}`);

const time = (args) => {
  const r = spawnSync("/usr/bin/time", ["-l", bench, ...args], { encoding: "utf8" });
  return Number(/(\d+)\s+maximum resident/.exec(r.stderr)?.[1]) / 1048576;
};
const starts = Array.from({ length: 30 }, () => { const from = process.hrtime.bigint(); execFileSync(bench, ["start"]); return Number(process.hrtime.bigint() - from) / 1e6; }).sort((a, b) => a - b);
console.log(`a process that only checks the version: ${starts[15].toFixed(1)} ms (median of 30, with the cost of starting it from Node), ${time(["start"]).toFixed(1)} MB`);
for (const n of [1, 10, 50]) console.log(`peak memory after ${n * good.length} transforms on one thread: ${time(["memory", path.join(tmp, "files.txt"), root, String(n)]).toFixed(1)} MB`);
console.log(`program: ${(fs.statSync(bench).size / 1048576).toFixed(1)} MB`);
