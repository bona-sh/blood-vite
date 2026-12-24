#!/usr/bin/env node
// The native program has @vitejs/plugin-react built in, for the builds of it that it knows by their
// hash (`known_react` in native/server/src/conf/config.blood). For each of them: is what the browser
// gets the same as from Vite with that build? And does a build with one more byte go to Node?
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { startCommand } from "./native.mjs";
import { dependencies, NATIVE_PACKAGE, repoRoot } from "./package.mjs";
import { cacheDir, prepare } from "./templates/projects.mjs";

const source = fs.readFileSync(path.join(repoRoot, "native/server/src/conf/config.blood"), "utf8");
const versions = [...source.matchAll(/^\s*\/\/ (6\.\d+\.\d+)(?: to (6\.\d+\.\d+))?\n\s*"[0-9a-f]{64} [0-9a-f]{64}"$/gm)].flatMap(([, a, b]) => (b ? [a, b] : [a]));
if (versions.length < 13) throw new Error(`only found ${versions}`);

const projects = await prepare("react-ts", dependencies());
const native = path.join(projects.blood, "node_modules", NATIVE_PACKAGE, "bin/blood-vite");
const cache = path.join(cacheDir, "plugin-react");
fs.mkdirSync(cache, { recursive: true });
const pluginOf = (dir) => path.join(dir, "node_modules/@vitejs/plugin-react");
const own = path.join(cache, "own");
if (!fs.existsSync(own)) fs.cpSync(pluginOf(projects.vite), own, { recursive: true });

function put(from) {
  for (const dir of Object.values(projects)) {
    fs.rmSync(pluginOf(dir), { recursive: true, force: true });
    fs.cpSync(from, pluginOf(dir), { recursive: true });
  }
}
function download(version) {
  const dir = path.join(cache, version);
  if (fs.existsSync(path.join(dir, "package.json"))) return dir;
  const tmp = fs.mkdtempSync(path.join(cache, "pack-"));
  execFileSync("npm", ["pack", `@vitejs/plugin-react@${version}`, "--pack-destination", tmp, "--loglevel=error"], { stdio: ["ignore", "ignore", "inherit"] });
  execFileSync("tar", ["-xzf", path.join(tmp, fs.readdirSync(tmp)[0]), "-C", tmp]);
  fs.renameSync(path.join(tmp, "package"), dir);
  fs.rmSync(tmp, { recursive: true, force: true });
  return dir;
}

const MORE = {
  "src/state.ts": "import { useState } from 'react'\nexport const useCount = () => useState(0)\n",
  "src/Mixed.tsx": "import { createContext, memo } from 'react'\nexport const Context = createContext(0)\nconst Inner = memo(() => <i>1</i>)\nexport default function Mixed() { return <Context value={1}><Inner /></Context> }\n",
  "src/plain.js": "export const a = 1\n",
  "src/old.jsx": "export default class Old { render() { return <><b key=\"1\" {...this} /></> } }\n",
};
const PATHS = ["/", "/src/main.tsx", "/src/App.tsx", "/@react-refresh", ...Object.keys(MORE).map((f) => `/${f}`)];

/** Without what is different at each start, and with the source map as text. */
const plain = (root, text) => text
  .replace(/base64,([\w+/=]+)/, (_, map) => Buffer.from(map, "base64"))
  // In Vite these come in the order in which the files were read.
  .replace(/(?:const \w+ = __vite__cjsImport\w+\["\w+"\]; ?)+/g, (all) => all.split(";").map((s) => s.trim()).sort().join(";"))
  .replaceAll(root, "<root>").replace(/([?&])([vt])=[\w-]+/g, "$1$2=0");

async function answers(dir) {
  for (const [name, text] of Object.entries(MORE)) fs.writeFileSync(path.join(dir, name), text);
  fs.rmSync(path.join(dir, "node_modules/.vite"), { recursive: true, force: true });
  const server = await startCommand(path.join(dir, "node_modules/.bin/vite"), dir, { args: ["--port", "5400"], native });
  try {
    const got = {};
    for (const p of PATHS) {
      const r = await fetch(new URL(p, server.url), { headers: { accept: p === "/" ? "text/html" : "*/*" } });
      got[p] = `${r.status} ${plain(fs.realpathSync(dir), await r.text())}`;
    }
    return { got, who: server.who() };
  } finally { await server.stop(); }
}

let failed = 0;
const say = (ok, what) => { if (!ok) failed++; console.log(`${ok ? "ok  " : "FAIL"} ${what}`); };
try {
  for (const version of versions) {
    put(download(version));
    const theirs = await answers(projects.vite);
    const ours = await answers(projects.blood);
    const other = PATHS.filter((p) => ours.got[p] !== theirs.got[p]);
    const refresh = theirs.got["/src/App.tsx"].includes("RefreshRuntime") && theirs.got["/@react-refresh"].startsWith("200");
    const wrong = other.length ? `${other.join(" ")} differ` : !refresh ? "Vite did not use the plugin" : ours.who.wrong ?? (ours.who.node && `went to Node because of ${ours.who.node}`);
    say(!wrong, `plugin-react ${version}${wrong ? `: ${wrong}` : ""}`);
    if (other.length) console.log(`--- Vite\n${theirs.got[other[0]].slice(0, 3000)}\n--- ours\n${ours.got[other[0]].slice(0, 3000)}`);
  }
  // One that somebody has patched
  for (const file of ["index.js", "refresh-runtime.js"]) {
    const at = path.join(pluginOf(projects.blood), "dist", file);
    const before = fs.readFileSync(at);
    fs.appendFileSync(at, "\n");
    const { who } = await answers(projects.blood);
    fs.writeFileSync(at, before);
    say(!who.wrong && /plugin-react/.test(who.node ?? ""), `a changed ${file} goes to Node: ${who.wrong ?? who.node}`);
  }
} finally { put(own); }
console.log(failed ? `${failed} failed` : `With each of ${versions.length} builds of @vitejs/plugin-react the native program answers as Vite does.`);
process.exit(failed ? 1 : 0);
