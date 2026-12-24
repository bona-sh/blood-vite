#!/usr/bin/env node
// The working copy: Vite's source at the commit in engine/upstream.json, with our changes on
// top. It lives in .engine/vite, a git repository with one commit per patch in engine/patches.
//
//   node scripts/engine.mjs             create it, or bring it up to date with engine/
//   node scripts/engine.mjs save        write your edits in it back to engine/
//   node scripts/engine.mjs save "Port server/hmr.ts to Blood" [file...]
//                                       the same, with a new patch for the files no patch touches
//                                       yet, or for just the ones named
//   node scripts/engine.mjs discard     throw your edits in it away
//
// New files in packages/vite/src are kept as plain files in engine/src, which mirrors it.
// Everything else, new files elsewhere too, becomes part of the patch that changes that file.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { fetchUpstream, VITE_COMMIT } from "../test/conformance/setup.mjs";

export const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const engineDir = path.join(repoRoot, "engine");
export const workDir = path.join(repoRoot, ".engine/vite");
export const workVite = path.join(workDir, "packages/vite");
const patchDir = path.join(engineDir, "patches");
const ownDir = path.join(engineDir, "src");
const stateFile = path.join(repoRoot, ".engine/state.json");

const IDENTITY = ["-c", "user.name=blood-vite", "-c", "user.email=blood-vite@localhost", "-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", "-c", "core.autocrlf=false", "-c", "core.quotePath=false"];
const git = (args, env = {}) => execFileSync("git", [...IDENTITY, ...args], { cwd: workDir, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 1 << 28, env: { ...process.env, ...env } });

const walk = (dir) => (fs.existsSync(dir) ? fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => path.relative(dir, path.join(e.parentPath, e.name))).sort() : []);
const hash = (file) => (fs.existsSync(file) ? createHash("sha256").update(fs.readFileSync(file)).digest("hex") : null);
const patches = () => fs.readdirSync(patchDir).filter((f) => f.endsWith(".patch")).sort();
const hashes = (dir, names) => Object.fromEntries(names.map((n) => [n, hash(path.join(dir, n))]));
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const readState = () => { try { return JSON.parse(fs.readFileSync(stateFile, "utf8")); } catch { return null; } };

/** Clones `from` without copying the data where the file system can do that. */
export function cloneDir(from, to) {
  fs.rmSync(to, { recursive: true, force: true });
  fs.mkdirSync(path.dirname(to), { recursive: true });
  execFileSync("cp", [process.platform === "darwin" ? "-Rc" : "-a", ...(process.platform === "linux" ? ["--reflink=auto"] : []), from, to], { stdio: "inherit" });
}

const lines = (text) => text.split("\n").filter(Boolean);
const untracked = (...where) => lines(git(["ls-files", "--others", "--exclude-standard", "--", ...where]));

// Our own files in the working copy: those engine/src has, and new ones that are untracked there.
function ownInWork() {
  return untracked("packages/vite/src").map((f) => path.relative("packages/vite/src", f)).sort();
}

// What a patch has to hold. packages/vite/blood is made by writeVersion and build.mjs.
function changedElsewhere() {
  return [...lines(git(["diff", "--name-only", "HEAD"])), ...untracked(":!packages/vite/src", ":!packages/vite/blood")];
}

function edits(state) {
  const own = ownInWork();
  return [
    ...changedElsewhere(),
    ...(git(["rev-parse", "HEAD"]).trim() === state.head ? [] : ["(new commits)"]),
    ...[...new Set([...own, ...Object.keys(state.own)])].filter((f) => state.own[f] !== hash(path.join(workVite, "src", f))).map((f) => `packages/vite/src/${f}`),
  ];
}

const recordState = () => fs.writeFileSync(stateFile, JSON.stringify({ upstream: VITE_COMMIT, head: git(["rev-parse", "HEAD"]).trim(), patches: hashes(patchDir, patches()), own: hashes(ownDir, walk(ownDir)) }, null, 1));

function apply() {
  if (fs.existsSync(path.join(workDir, ".git/rebase-apply"))) git(["am", "--abort"]); // a run that was killed
  git(["reset", "--quiet", "--hard", VITE_COMMIT]);
  git(["clean", "-fdq"]);
  for (const name of patches()) {
    try {
      git(["am", "--quiet", "--committer-date-is-author-date", "--keep-non-patch", path.join(patchDir, name)]);
    } catch (e) {
      const why = `${e.stderr}`.trim();
      git(["am", "--abort"]);
      fs.rmSync(stateFile, { force: true });
      throw new Error(`engine/patches/${name} does not apply to Vite ${VITE_COMMIT.slice(0, 7)}:\n${why}`);
    }
  }
  for (const f of walk(ownDir)) {
    const to = path.join(workVite, "src", f);
    if (git(["ls-files", "--", `packages/vite/src/${f}`])) throw new Error(`engine/src/${f} is a file Vite has: change it with a patch`);
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.copyFileSync(path.join(ownDir, f), to);
  }
  recordState();
}

// The version people get to see, which src/node/constants.ts imports.
function writeVersion() {
  const { version } = JSON.parse(fs.readFileSync(path.join(repoRoot, "packages/blood-vite/package.json"), "utf8"));
  fs.mkdirSync(path.join(workVite, "blood"), { recursive: true });
  fs.writeFileSync(path.join(workVite, "blood/version.json"), JSON.stringify({ version }));
}

/** Makes the working copy match engine/. Answers the files edited in it, which are then kept. */
export function prepare() {
  const state = readState();
  const edited = state && fs.existsSync(path.join(workDir, ".git")) ? edits(state) : [];
  const conflict = () => new Error(`Both engine/ and the working copy changed. Edited in ${workDir}:\n  ${edited.join("\n  ")}\nCopy your edits elsewhere and run: node scripts/engine.mjs discard`);
  if (state && state.upstream !== VITE_COMMIT && edited.length) throw conflict();
  if (!state || state.upstream !== VITE_COMMIT || !fs.existsSync(path.join(workDir, ".git"))) {
    fs.rmSync(stateFile, { force: true });
    cloneDir(fetchUpstream(), workDir);
    fs.rmSync(path.join(workVite, "dist"), { recursive: true, force: true });
    apply();
    writeVersion();
    return [];
  }
  const current = same(state.patches, hashes(patchDir, patches())) && same(state.own, hashes(ownDir, walk(ownDir)));
  if (edited.length && !current) throw conflict();
  if (!current) apply();
  writeVersion();
  return edited;
}

function save(message, only) {
  const state = readState();
  if (!state) throw new Error("There is no working copy yet. Run: node scripts/engine.mjs");
  if (!same(state.patches, hashes(patchDir, patches())) || !same(state.own, hashes(ownDir, walk(ownDir)))) {
    throw new Error("engine/ changed since the working copy was made, saving would undo that");
  }
  const fresh = [];
  for (const file of changedElsewhere()) {
    const owner = git(["log", "-1", "--format=%H", `${VITE_COMMIT}..HEAD`, "--", file]).trim();
    if (owner) git(["commit", "--quiet", "--no-verify", `--fixup=${owner}`, "--", file]);
    else fresh.push(file);
  }
  const wanted = only.length ? fresh.filter((f) => only.some((o) => f.endsWith(o))) : fresh;
  if (message && !wanted.length) throw new Error("There is no change that needs a new patch");
  if (message) git(["add", "--", ...wanted]); // for the new ones
  if (message) git(["commit", "--quiet", "--no-verify", "-m", message, "--", ...wanted]);
  else if (fresh.length) {
    throw new Error(`No patch touches these files yet:\n  ${fresh.join("\n  ")}\nName the new patch: node scripts/engine.mjs save "Port ... to Blood"`);
  }
  git(["rebase", "--quiet", "--autostash", "-i", "--autosquash", "--committer-date-is-author-date", VITE_COMMIT], { GIT_SEQUENCE_EDITOR: "true", GIT_EDITOR: "true" });
  for (const f of patches()) fs.rmSync(path.join(patchDir, f));
  git(["format-patch", "--quiet", "--zero-commit", "--no-numbered", "--no-signature", "--no-stat", "--output-directory", patchDir, `${VITE_COMMIT}..HEAD`]);
  const own = ownInWork();
  for (const f of walk(ownDir)) if (!own.includes(f)) fs.rmSync(path.join(ownDir, f));
  for (const f of own) {
    fs.mkdirSync(path.dirname(path.join(ownDir, f)), { recursive: true });
    fs.copyFileSync(path.join(workVite, "src", f), path.join(ownDir, f));
  }
  recordState();
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [command, message, ...only] = process.argv.slice(2);
  try {
    if (command === "save") save(message, only);
    else if (command === "discard") apply();
    else if (command) throw new Error(`unknown command: ${command}`);
    else {
      const edited = prepare();
      if (edited.length) console.log(`kept your edits:\n  ${edited.join("\n  ")}`);
    }
    console.log(command === "save" ? `saved to engine/: ${patches().join(", ")}` : workDir);
  } catch (e) {
    console.error(e.message);
    process.exit(1);
  }
}
