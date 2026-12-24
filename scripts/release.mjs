#!/usr/bin/env node
// The npm broker packs packages/blood-vite from a tag, without building. What is built is not
// tracked, so the tagged commit has to hold it:
//
//   node scripts/release.mjs stage    builds, and stages the built files for that commit
//   node scripts/release.mjs check    builds, and fails unless this commit holds the same files,
//                                     so that what is tested next is what the commit holds
//   node scripts/release.mjs unstage  stages their removal, for the commit after it
//
// The wasm of blood-vite-worker is tracked, and built and checked with the rest.
import { execFileSync } from "node:child_process";
import path from "node:path";
import { repoRoot } from "./engine.mjs";

const PACKAGE = "packages/blood-vite";
const WORKER = "packages/blood-vite-worker";
const git = (...args) => execFileSync("git", args, { cwd: repoRoot, encoding: "utf8", maxBuffer: 1 << 28 });
const build = () => {
  for (const args of [[], ["--worker"]]) execFileSync(process.execPath, [path.join(repoRoot, "scripts/build.mjs"), ...args], { cwd: repoRoot, stdio: "inherit" });
};
const lines = (text) => text.split("\n").filter(Boolean);

const command = process.argv[2];
if (command === "stage") {
  build();
  git("add", "--force", "--all", PACKAGE);
  git("add", `${WORKER}/dist`);
  console.log(`staged ${lines(git("ls-files", PACKAGE)).length} files. Commit them, merge that to main and tag it, then: node scripts/release.mjs unstage`);
} else if (command === "check") {
  const committed = lines(git("ls-tree", "-r", "--name-only", "HEAD", PACKAGE));
  if (!committed.includes(`${PACKAGE}/dist/node/index.js`)) throw new Error("this commit does not hold the built package. Run: node scripts/release.mjs stage");
  build();
  const wrong = [
    ...lines(git("diff", "--name-status", "HEAD", "--", PACKAGE, WORKER)),
    ...lines(git("ls-files", "--others", "--", PACKAGE)).map((f) => `not committed: ${f}`),
  ];
  if (wrong.length) throw new Error(`this commit does not hold what its source builds to:\n  ${wrong.join("\n  ")}\nRun: node scripts/release.mjs stage`);
  console.log(`the ${committed.length} files of ${PACKAGE} are what its source builds to`);
} else if (command === "unstage") {
  const built = lines(git("ls-files", "--cached", "--ignored", "--exclude-standard", "--", PACKAGE));
  if (built.length) git("rm", "--quiet", "--cached", "--", ...built);
  console.log(`staged the removal of ${built.length} built files`);
} else {
  console.error("usage: node scripts/release.mjs stage|check|unstage");
  process.exit(2);
}
