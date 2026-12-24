#!/usr/bin/env node
// What a dev server has to answer to be Vite 8.4.5, recorded from Vite itself. native/docs/contract.md
// explains it; recordings/ holds every answer; this compares any server with them.
//
//   node native/fixtures/contract.mjs -- ./blood-vite dev --port '{port}' --strictPort
//   node native/fixtures/contract.mjs --vite                 real Vite: has to be equal everywhere
//   node native/fixtures/contract.mjs --record               write the recordings again from real Vite
//   node native/fixtures/contract.mjs --only "react-ts load; websocket" -- ...
//   node native/fixtures/contract.mjs --engine native -- ... also fail when Node had any part in it
//   node native/fixtures/contract.mjs --engine fallback -- . also fail when the server did not say it fell back
//   node native/fixtures/contract.mjs --skip map,log -- ...  do not compare these, and say so
//   node native/fixtures/contract.mjs --all -- ...           print all differences, not the first 10 of a scenario
//   node native/fixtures/contract.mjs --save <dir> ...       keep every body, to compare the long ones by hand
//
// The command runs in a fresh copy of the project, `{port}` is replaced in it (quoted, zsh reads it as its own). What is compared:
//   status headers body map messages (WebSocket) log (terminal) other
// Exits 1 on a difference and 2 when nothing was proven.
import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { here, open } from "./harness.mjs";
import { scenarios } from "./scenarios.mjs";

const PARTS = ["status", "headers", "body", "map", "messages", "log", "other"];
const stop = (message) => { console.error(message); process.exit(2); };
const { values: options, positionals } = parseArgs({
  allowPositionals: true,
  options: { vite: { type: "boolean" }, record: { type: "boolean" }, all: { type: "boolean" }, only: { type: "string" }, skip: { type: "string" }, engine: { type: "string" }, save: { type: "string" } },
});
const own = options.vite || options.record;
if (own ? positionals.length : !positionals.length) stop("give either --vite, --record, or -- and a command");
if (options.engine && !["native", "fallback"].includes(options.engine)) stop("--engine is native or fallback");
const command = own ? [process.execPath, "node_modules/vite/bin/vite.js", "--port", "{port}", "--strictPort"] : positionals;
if (!own && !command.some((a) => a.includes("{port}"))) stop("the command does not say where the port goes: '{port}'");
// The project is a copy somewhere else, so a path to the server has to be complete.
if (!own && command[0].includes("/")) command[0] = path.resolve(command[0]);
const skip = new Set(options.skip?.split(",") ?? []);
for (const part of skip) if (!PARTS.includes(part)) stop(`there is no part "${part}", only ${PARTS.join(" ")}`);
const names = options.only?.split(";").map((s) => s.trim()) ?? Object.keys(scenarios);
for (const n of names) if (!scenarios[n]) stop(`no scenario "${n}", only:\n  ${Object.keys(scenarios).join("\n  ")}`);
const fileOf = (n) => path.join(here, "recordings", `${n.replaceAll(" ", "-")}.json`);

// An answer that an earlier step already has is stored as the name of that step.
const pack = (steps) => {
  const seen = new Map();
  return Object.fromEntries(Object.entries(steps).map(([step, { request, ...rest }]) => {
    const text = JSON.stringify(rest);
    const same = seen.get(text);
    if (!same) seen.set(text, step);
    return [step, { ...(request && { request }), ...(same && text.length > 200 ? { sameAs: same } : rest) }];
  }));
};
const unpack = (steps) => Object.fromEntries(Object.entries(steps).map(([step, { sameAs, ...rest }]) => {
  if (sameAs) { const { request, ...same } = steps[sameAs]; Object.assign(rest, same); }
  return [step, rest];
}));

const partOf = (key) => (PARTS.includes(key) ? key : "other");
const show = (value) => (value === undefined ? "(nothing)" : typeof value === "string" ? value : JSON.stringify(value));
/** Where two texts part, as a line with what is around it. */
function firstDifference(want, got) {
  const [a, b] = [show(want).split("\n"), show(got).split("\n")];
  const line = a.findIndex((l, i) => l !== b[i]);
  const at = line < 0 ? a.length : line;
  const [x, y] = [a[at] ?? "(end)", b[at] ?? "(end)"];
  let column = 0;
  while (column < x.length && x[column] === y[column]) column++;
  const cut = (s) => (column > 60 ? "..." : "") + s.slice(Math.max(0, column - 60), column + 140);
  return `${a.length > 1 || b.length > 1 ? `line ${at + 1}\n` : "\n"}      Vite: ${cut(x)}\n      here: ${cut(y)}`;
}
function compare(want, got) {
  const found = [];
  for (const key of new Set([...Object.keys(want), ...Object.keys(got)])) {
    if (key === "headers") {
      for (const h of new Set([...Object.keys(want.headers ?? {}), ...Object.keys(got.headers ?? {})])) {
        if (want.headers?.[h] !== got.headers?.[h]) found.push(["headers", `${h} ${firstDifference(want.headers?.[h], got.headers?.[h])}`]);
      }
    } else if (JSON.stringify(want[key]) !== JSON.stringify(got[key])) found.push([partOf(key), firstDifference(want[key], got[key])]);
  }
  return found;
}

let failed = 0;
let proven = 0;
const totals = {};
for (const n of names) {
  const { app, overlay, prepare, run } = scenarios[n];
  const file = fileOf(n);
  const recording = options.record ? null : unpack(JSON.parse(fs.readFileSync(file, "utf8")));
  let t;
  let broke;
  try {
    t = await open({ app, overlay, prepare, command, expected: recording, save: options.save && path.resolve(options.save, n.replaceAll(" ", "-")) });
    await run(t);
  } catch (error) {
    broke = error;
  }
  const { steps, problems, processes, engine } = t ? await t.close() : { steps: {}, problems: [], processes: [], engine: [] };
  if (options.record) {
    if (broke || problems.length) stop(`"${n}" was not recorded: ${broke?.stack ?? problems.join("\n")}`);
    fs.writeFileSync(file, JSON.stringify(pack(steps), null, 1) + "\n");
    console.log(`recorded ${Object.keys(steps).length} steps of "${n}"`);
    continue;
  }
  const differences = [];
  const missed = Object.keys(recording).filter((step) => !steps[step]);
  if (missed.length) {
    failed += missed.length;
    differences.push(`${missed.length} steps were not reached: ${missed.slice(0, 5).join(", ")}${missed.length > 5 ? ", ..." : ""}`);
  }
  const more = Object.keys(steps).filter((step) => !recording[step]);
  if (more.length) {
    failed += more.length;
    differences.push(`${more.length} steps Vite has not: ${more.slice(0, 5).join(", ")}${more.length > 5 ? ", ..." : ""}`);
  }
  for (const [step, want] of Object.entries(recording)) {
    if (!steps[step]) continue;
    let equal = true;
    for (const [part, text] of compare(want, steps[step])) {
      if (skip.has(part)) continue;
      equal = false;
      totals[part] = (totals[part] || 0) + 1;
      differences.push(`${step}\n    ${part}: ${text}`);
    }
    if (equal) proven++;
    else failed++;
  }
  for (const problem of problems) { failed++; differences.push(problem); }
  if (broke) { failed++; differences.push(`stopped: ${broke.message}`); }
  // Who did the work is asked from the system first, and from the server second.
  const node = processes.filter((p) => /(^|\/)node$/.test(p.comm));
  const fell = engine.find((e) => e.event === "fallback");
  const wrong = [];
  if (options.engine === "native") {
    if (node.length) wrong.push(`Node was running (pid ${node.map((p) => p.pid).join(" ")})`);
    if (fell) wrong.push(`it fell back: ${fell.reason}`);
    if (!engine.some((e) => e.event === "listen" && e.engine === "native")) wrong.push("the server did not report that the native engine listens");
  } else if (options.engine === "fallback" && (!fell?.reason || !node.length)) wrong.push("it did not fall back, or gave no reason");
  if (wrong.length) { failed++; differences.push(`engine: ${wrong.join("; ")}`); }

  console.log(`${differences.length ? "differs" : "equal  "} ${n} (${Object.keys(recording).length} steps)`);
  for (const d of options.all ? differences : differences.slice(0, 10)) console.log(`  ${d}`);
  if (!options.all && differences.length > 10) console.log(`  ... and ${differences.length - 10} more, see them with --all`);
}
if (options.record) process.exit(0);
if (skip.size) console.log(`not compared: ${[...skip].join(" ")}`);
console.log(`${proven} steps are equal to Vite's, ${failed} are not. ${Object.entries(totals).map(([p, c]) => `${p}: ${c}`).join(", ")}`);
if (!proven) process.exit(2);
process.exit(failed ? 1 : 0);
