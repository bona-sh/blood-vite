#!/usr/bin/env node
// The npm broker packs the packages from a tag, without building. What is built is not tracked, so
// the tagged commit has to hold it, with the native programs for all systems. No machine can build
// all of those, so they come from the CI run of the commit before:
//
//   gh run download <run> --pattern 'native-*' --dir <folder>
//
//   node scripts/release.mjs stage <folder>   builds the package, takes the native programs from the
//                                             folder, and stages both for that commit
//   node scripts/release.mjs check <folder>   builds the package again, and fails unless this commit
//                                             holds the same files, and the native programs of the
//                                             folder, so that what is tested next is what it holds
//   node scripts/release.mjs unstage          stages their removal, for the commit after it
//
// The wasm of blood-vite-worker is tracked, and built and checked with the rest.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { repoRoot } from "./engine.mjs";

const PACKAGE = "packages/blood-vite";
const WORKER = "packages/blood-vite-worker";
const git = (...args) => execFileSync("git", args, { cwd: repoRoot, encoding: "utf8", maxBuffer: 1 << 28 });
const lines = (text) => text.split("\n").filter(Boolean);
const readJson = (file) => JSON.parse(fs.readFileSync(path.join(repoRoot, file), "utf8"));

const main = readJson(`${PACKAGE}/package.json`);
const platforms = Object.keys(main.optionalDependencies).filter((name) => name.startsWith("blood-vite-")).map((name) => `packages/${name}`);
const ALL = [PACKAGE, ...platforms];

const build = () => {
  for (const args of [["--node"], ["--worker"]]) execFileSync(process.execPath, [path.join(repoRoot, "scripts/build.mjs"), ...args], { cwd: repoRoot, stdio: "inherit" });
};

/** The first bytes of a program say for which system it is. */
function systemOf(file) {
  const head = Buffer.alloc(20);
  const fd = fs.openSync(file, "r");
  fs.readSync(fd, head, 0, 20, 0);
  fs.closeSync(fd);
  if (head.readUInt32LE(0) === 0xfeedfacf && head.readUInt32LE(4) === 0x0100000c) return "darwin-arm64";
  if (head.toString("latin1", 0, 4) === "\x7fELF") return { 0x3e: "linux-x64", 0xb7: "linux-arm64" }[head.readUInt16LE(18)] ?? "another system";
  return "no system";
}

/** Puts what CI has built into the packages: a tar of each, made in the top folder of the repository. */
function takeNative(folder) {
  if (!folder || !fs.existsSync(folder)) throw new Error("name the folder with the native programs that CI has built");
  const tars = fs.readdirSync(folder, { recursive: true }).filter((f) => /native-[\w-]+\.tar$/.test(f)).map((f) => path.resolve(folder, f));
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "bv-release-"));
  try {
    for (const tar of tars) execFileSync("tar", ["-xf", tar, "-C", tmp]);
    for (const dir of platforms) {
      const own = readJson(`${dir}/package.json`);
      if (own.version !== main.version || main.optionalDependencies[own.name] !== main.version) throw new Error(`${own.name} does not have the version of blood-vite, ${main.version}`);
      const from = path.join(tmp, dir);
      const file = path.join(from, "bin/blood-vite");
      if (!fs.existsSync(file)) throw new Error(`no native program for ${own.name} in ${folder}`);
      const system = systemOf(file);
      if (own.name !== `blood-vite-${system}`) throw new Error(`the program for ${own.name} is for ${system}`);
      for (const name of ["bin/blood-vite", "NOTICE.md", "LICENSES.txt"]) {
        fs.mkdirSync(path.dirname(path.join(repoRoot, dir, name)), { recursive: true });
        fs.rmSync(path.join(repoRoot, dir, name), { force: true });
        fs.copyFileSync(path.join(from, name), path.join(repoRoot, dir, name));
      }
      fs.chmodSync(path.join(repoRoot, dir, "bin/blood-vite"), 0o755);
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

const [command, folder] = process.argv.slice(2);
if (command === "stage") {
  build();
  takeNative(folder);
  git("add", "--force", "--all", ...ALL);
  git("add", `${WORKER}/dist`);
  console.log(`staged ${lines(git("ls-files", ...ALL)).length} files. Commit them, merge that to main and tag it, then: node scripts/release.mjs unstage`);
} else if (command === "check") {
  const committed = lines(git("ls-tree", "-r", "--name-only", "HEAD", ...ALL));
  for (const file of [`${PACKAGE}/dist/node/index.js`, ...platforms.map((dir) => `${dir}/bin/blood-vite`)]) {
    if (!committed.includes(file)) throw new Error(`this commit does not hold ${file}. Run: node scripts/release.mjs stage`);
  }
  build();
  takeNative(folder);
  const wrong = [
    ...lines(git("diff", "--name-status", "HEAD", "--", ...ALL, WORKER)),
    ...lines(git("ls-files", "--others", "--", ...ALL)).map((f) => `not committed: ${f}`),
  ];
  if (wrong.length) throw new Error(`this commit does not hold what its source builds to:\n  ${wrong.join("\n  ")}\nRun: node scripts/release.mjs stage`);
  console.log(`the ${committed.length} files of ${ALL.length} packages are what their source builds to`);
} else if (command === "unstage") {
  const built = lines(git("ls-files", "--cached", "--ignored", "--exclude-standard", "--", ...ALL));
  if (built.length) git("rm", "--quiet", "--cached", "--", ...built);
  console.log(`staged the removal of ${built.length} built files`);
} else {
  console.error("usage: node scripts/release.mjs stage <folder>|check <folder>|unstage");
  process.exit(2);
}
