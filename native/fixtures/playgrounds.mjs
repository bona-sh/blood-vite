#!/usr/bin/env node
// Which of Vite's playgrounds work without any JavaScript of the project: runs them with real Vite
// and a config from which plugins and functions were removed, and writes playgrounds.json.
// `engine` is what has to serve the spec with its config as it is. native/docs/contract.md explains it.
//
//   node native/fixtures/playgrounds.mjs            all
//   node native/fixtures/playgrounds.mjs css json   only show these
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { checkFilters, runPlaygrounds, stop, takeTurn } from "../../test/conformance/playgrounds.mjs";
import { setup } from "../../test/conformance/setup.mjs";
import { here } from "./harness.mjs";

const filters = process.argv.slice(2);
const checkout = setup();
checkFilters(checkout, filters);
await takeTurn();
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bv-json-config-"));
process.on("exit", () => fs.rmSync(dir, { recursive: true, force: true }));
const log = path.join(dir, "log.jsonl");
fs.writeFileSync(log, "");
process.env.JSON_CONFIG_LOG = log;

const { specs, events } = await runPlaygrounds("serve", checkout, { package: "vite", server: path.join(here, "json-config-server.mjs"), timeout: 5000 }, filters);
const counted = new Set(JSON.parse(fs.readFileSync(path.join(here, "../../test/conformance/counted.json"), "utf8")));
const servers = {};
for (const line of fs.readFileSync(log, "utf8").split("\n").filter(Boolean)) {
  const { spec, event, ...rest } = JSON.parse(line);
  if (!spec) continue; // started by a program that a spec has started
  (servers[path.relative(path.join(checkout, "playground"), spec)] ??= []).push(rest);
}
// What a program that runs a server in another process can offer to a spec.
const REMOTE = /^(listen|close|restart|resolvedUrls|config|config\.(base|webSocketToken|server|root|logger))$/;

// Configs that lose nothing for the server when their code is taken out, but that only Node can read.
const CODE_IN_CONFIG = {
  "cli-module/__tests__/cli-module.spec.ts": "the config runs code: globalThis.__test_url = URL",
  "css-lightningcss/__tests__/css-lightningcss.spec.ts": "the config calls a function of its own that makes a plugin for the build",
};

const result = {};
for (const { file, message, tests } of specs) {
  const seen = {};
  const failed = [];
  let total = 0;
  for (const t of tests) {
    let id = `${file} > ${t.fullName}`;
    seen[id] = (seen[id] || 0) + 1;
    if (seen[id] > 1) id += ` #${seen[id]}`;
    if (!counted.has(id)) continue;
    total++;
    if (t.status !== "passed") failed.push(t.fullName);
  }
  for (const id of counted) if (id.startsWith(`${file} > `) && !tests.some((t) => id.startsWith(`${file} > ${t.fullName}`))) { total++; failed.push(id.slice(file.length + 3)); }
  if (!total) continue;
  const own = servers[file] ?? [];
  const unique = (key) => [...new Set(own.flatMap((s) => s[key] ?? []))];
  const plugins = [...new Map(own.flatMap((s) => s.plugins ?? []).map((p) => [p.name, p])).values()];
  const row = {
    counted: total,
    passed: total - failed.length,
    plugins: plugins.filter((p) => p.apply !== "build").map((p) => p.name),
    functions: unique("removed").filter((r) => !/^(build|preview|worker\.rolldownOptions)\b|RegExp, kept/.test(r)),
    regexps: unique("removed").filter((r) => /^(?!build|preview|worker\.rolldownOptions).*RegExp, kept/.test(r)).map((r) => r.split(" ")[0]),
    tools: unique("tools"),
    reads: unique("reads").filter((r) => !REMOTE.test(r) && r !== "environments" && r !== "environments.client"),
    ...(own.some((s) => s.middlewareMode) && { middlewareMode: true }),
    ...(own.some((s) => s.ssr) && { ssr: true }),
    ...(!own.length && { startedBy: events.some((e) => e.event === "cli") ? "the command line" : "nobody" }),
  };
  const why = [
    ...(row.middlewareMode ? ["middleware mode: the server runs inside a Node program"] : []),
    ...(row.ssr && !row.middlewareMode ? ["modules run in Node"] : []),
    ...(row.reads.length ? [`the spec uses ${row.reads.join(", ")}`] : []),
    ...(row.tools.length ? [`needs ${row.tools.join(", ")}`] : []),
    ...(failed.length ? [`${failed.length} fail without ${[...row.plugins.map((p) => `plugin ${p}`), ...row.functions].join(", ") || `the code of the project (${message.split("\n")[0].slice(0, 80)})`}`] : []),
  ];
  // Passing without them is luck: the server cannot know that the page does not need them.
  if (!why.length && row.plugins.length) why.push(`passes, but the config has plugin ${row.plugins.join(", ")}`);
  if (!why.length && row.functions.length) why.push(`passes, but the config has functions: ${row.functions.join(", ")}`);
  const withoutJavaScript = !why.length;
  if (withoutJavaScript && CODE_IN_CONFIG[file]) why.push(CODE_IN_CONFIG[file]);
  for (const key of ["plugins", "functions", "regexps", "tools", "reads"]) if (!row[key].length) delete row[key];
  result[file] = { ...row, withoutJavaScript, engine: why.length ? "fallback" : "native", ...(why.length && { why: why.join("; ") }), ...(failed.length && failed.length < total && { failed }) };
}
if (!Object.keys(result).length) stop("no counted tests ran");
const sorted = Object.fromEntries(Object.entries(result).sort(([a], [b]) => (a < b ? -1 : 1)));
if (!filters.length) fs.writeFileSync(path.join(here, "playgrounds.json"), JSON.stringify(sorted, null, 1) + "\n");
let sum = 0;
const native = Object.values(sorted).filter((r) => r.engine === "native");
let all = 0;
let reduced = 0; // tests that a server in another process can pass without the code of the project
for (const [file, r] of Object.entries(sorted)) {
  all += r.counted;
  if (r.withoutJavaScript) sum += r.counted;
  if (!r.middlewareMode && !r.ssr && !r.tools && !r.reads) reduced += r.passed;
  console.log(`${r.engine.padEnd(8)} ${String(r.passed).padStart(3)}/${String(r.counted).padEnd(3)} ${file}${r.why ? `\n              ${r.why.slice(0, 260)}` : ""}`);
}
console.log(`\n${sum} of ${all} counted tests are in specs that need no JavaScript of the project.`);
console.log(`${native.reduce((n, r) => n + r.counted, 0)} of them, in ${native.length} specs, also have a config that can be read without Node.`);
console.log(`${reduced} counted tests pass when it is taken away, in specs that need no other JavaScript and no server object.`);
