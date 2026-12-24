#!/usr/bin/env node
// Builds packages/blood-vite: gets Vite's source at the commit in engine/upstream.json, applies
// engine/patches and engine/src (see engine.mjs), builds the Blood engine, Vite's bundles and its
// type declarations, and puts the package together. Also builds the wasm of blood-vite-worker.
//
//   node scripts/build.mjs            everything
//   node scripts/build.mjs --fast     no type declarations, for trying out an edit
//   node scripts/build.mjs --worker   only packages/blood-vite-worker
//
// Edits in the working copy (.engine/vite) that are not saved yet are built too, and listed.
// Needs git, Node, blood, clang, wasm-ld (or BLOOD_WASM_LD) and wasm-opt.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { prepare, repoRoot, workDir, workVite } from "./engine.mjs";

const flags = process.argv.slice(2);
const unknown = flags.filter((f) => !["--fast", "--worker"].includes(f));
if (unknown.length) throw new Error(`unknown flag: ${unknown.join(" ")}`);

const run = (cmd, args, cwd = repoRoot, env = {}) => {
  console.log(`> ${[path.basename(cmd), ...args].join(" ")}`);
  execFileSync(cmd, args, { cwd, stdio: "inherit", env: { ...process.env, ...env } });
};

const wasmLd = [
  process.env.BLOOD_WASM_LD,
  "/opt/homebrew/bin/wasm-ld",
  "/opt/homebrew/opt/lld/bin/wasm-ld",
].find((p) => p && fs.existsSync(p)) || "wasm-ld";

function buildWasm(pkg, out) {
  const raw = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "blood-vite-wasm-")), "raw.wasm");
  try {
    run("blood", ["build", pkg, "--release", "--opt", "3", "--lto", "thin", "--target", "wasm32-unknown-unknown", "--emit", "cdylib", "-o", raw], repoRoot, { BLOOD_WASM_LD: wasmLd });
    fs.mkdirSync(path.dirname(out), { recursive: true });
    run("wasm-opt", ["--all-features", "-Oz", raw, "-o", out]);
    fs.chmodSync(out, 0o644);
  } finally {
    fs.rmSync(path.dirname(raw), { recursive: true, force: true });
  }
}

if (flags.includes("--worker")) {
  buildWasm("vite_wasm", path.join(repoRoot, "packages/blood-vite-worker/dist/blood_vite.wasm"));
  process.exit(0);
}

const edited = prepare();
if (edited.length) console.log(`Building edits that are not saved in engine/ yet:\n  ${edited.join("\n  ")}`);

buildWasm("vite_engine", path.join(workVite, "blood/engine.wasm"));

const bin = (name) => [workVite, workDir].map((d) => path.join(d, "node_modules/.bin", name)).find((f) => fs.existsSync(f)) || name;
const license = fs.readFileSync(path.join(workVite, "LICENSE.md"));
fs.rmSync(path.join(workVite, "dist"), { recursive: true, force: true });
run(bin("rolldown"), ["--config", "rolldown.config.ts"], workVite);
const builtLicense = fs.readFileSync(path.join(workVite, "LICENSE.md")); // lists what was bundled
fs.writeFileSync(path.join(workVite, "LICENSE.md"), license);
if (!flags.includes("--fast")) {
  run(bin("rolldown"), ["--config", "rolldown.dts.config.ts"], workVite);
  run(bin("tsc"), ["--project", "tsconfig.check.json"], workVite);
}

// ---------------------------------------------------------------- the package

const pkgDir = path.join(repoRoot, "packages/blood-vite");
const manifest = JSON.parse(fs.readFileSync(path.join(pkgDir, "package.json"), "utf8"));
const upstream = JSON.parse(fs.readFileSync(path.join(workVite, "package.json"), "utf8"));
for (const field of ["type", "imports", "exports", "dependencies", "peerDependencies", "peerDependenciesMeta", "optionalDependencies", "engines"]) {
  if (!isDeepStrictEqual(manifest[field], upstream[field])) throw new Error(`packages/blood-vite/package.json: "${field}" is not the same as in Vite ${upstream.version}`);
}
if (!manifest.version.startsWith(`${upstream.version}0`)) throw new Error(`packages/blood-vite/package.json: version ${manifest.version} does not start with ${upstream.version}0`);

const KEEP = new Set(["package.json", "README.md", "LICENSE", "NOTICE.md"]);
for (const name of fs.readdirSync(pkgDir)) if (!KEEP.has(name)) fs.rmSync(path.join(pkgDir, name), { recursive: true, force: true });
for (const name of ["bin", "dist", "misc", "types", "client.d.ts"]) fs.cpSync(path.join(workVite, name), path.join(pkgDir, name), { recursive: true });
fs.mkdirSync(path.join(pkgDir, "blood"));
fs.copyFileSync(path.join(workVite, "blood/engine.wasm"), path.join(pkgDir, "blood/engine.wasm"));
fs.writeFileSync(path.join(pkgDir, "LICENSE-vite.md"), builtLicense);

// Vite's files import `vite/module-runner`, which only works in a folder called vite.
const runner = path.join(pkgDir, "dist/node/module-runner.js");
for (const entry of fs.readdirSync(path.join(pkgDir, "dist"), { recursive: true, withFileTypes: true })) {
  if (!/\.(js|mjs|d\.ts)$/.test(entry.name)) continue;
  const file = path.join(entry.parentPath, entry.name);
  const code = fs.readFileSync(file, "utf8");
  const relative = path.relative(entry.parentPath, runner).split(path.sep).join("/");
  const fixed = code.replace(/(\bfrom\s*|\bimport\s*\(?\s*)(["'])vite\/module-runner\2/g, `$1$2${relative.startsWith(".") ? "" : "./"}${relative}$2`);
  if (fixed !== code) fs.writeFileSync(file, fixed);
  const left = /(\bfrom\s*|\bimport\s*\(?\s*)(["'])vite(\/[^"']*)?\2/.exec(fixed.replace(/\/\*[^]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, ""));
  if (left) throw new Error(`${path.relative(repoRoot, file)} imports Vite by name: ${left[0]}`);
}
console.log(`built ${path.relative(repoRoot, pkgDir)} ${manifest.version}, engine.wasm ${(fs.statSync(path.join(pkgDir, "blood/engine.wasm")).size / 1024).toFixed(1)} KB`);
