#!/usr/bin/env node
// Checks scripts/engine.mjs and scripts/release.mjs in a copy of this repository: that no edit
// in the working copy gets lost, and that a commit whose built files are not what its source
// builds to cannot be released. Takes a minute or two, it builds the package
// six times.
//
//   node test/scripts.test.mjs
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { setup } from "./conformance/setup.mjs";
import { repoRoot } from "./package.mjs";

const checkout = setup();
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "bv-scripts-")));
const repo = path.join(tmp, "repo");
process.on("exit", () => fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 3 }));
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(signal, () => process.exit(130));

const env = { ...process.env, BLOOD_VITE_CONFORMANCE_DIR: checkout };
const run = (command, ...args) => {
  const { status, stdout, stderr } = spawnSync(command, args, { cwd: repo, encoding: "utf8", maxBuffer: 1 << 28, env });
  return { ok: status === 0, output: stdout + stderr };
};
const git = (...args) => {
  const { ok, output } = run("git", "-c", "user.name=t", "-c", "user.email=t@localhost", "-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", ...args);
  assert.ok(ok, output);
  return output;
};
const script = (name, ...args) => run(process.execPath, `scripts/${name}.mjs`, ...args);
const works = ({ ok, output }) => { assert.ok(ok, output); return output; };
const fails = ({ ok, output }) => { assert.ok(!ok, output); return output; };
const read = (file) => fs.readFileSync(path.join(repo, file), "utf8");
const edit = (file, from, to) => {
  const text = read(file);
  assert.ok(text.includes(from), `${file} has no ${from}`);
  fs.writeFileSync(path.join(repo, file), text.replace(from, to));
};

let failures = 0;
function check(name, body) {
  try {
    body();
    console.log(`  ok   ${name}`);
  } catch (e) {
    failures++;
    console.log(`  FAIL ${name}\n${String(e.stack).slice(0, 3000)}`);
  }
}

fs.mkdirSync(repo);
const files = spawnSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", ":!assets"], { cwd: repoRoot, encoding: "utf8" }).stdout.split("\0").filter((f) => f && fs.existsSync(path.join(repoRoot, f)));
for (const file of files) fs.cpSync(path.join(repoRoot, file), path.join(repo, file));
if (fs.existsSync(path.join(repoRoot, ".engine/tools"))) { // to download them once
  fs.mkdirSync(path.join(repo, ".engine"));
  fs.symlinkSync(path.join(repoRoot, ".engine/tools"), path.join(repo, ".engine/tools"));
}
git("init", "--quiet");
git("add", ".");
git("commit", "--quiet", "-m", "start");

const vite = ".engine/vite/packages/vite";
check("a patch is written back as it was", () => {
  works(script("engine"));
  edit(`${vite}/src/node/server/hmr.ts`, "\n", "\n\n");
  works(script("engine", "save"));
  assert.match(git("status", "--short"), /^ M engine\/patches\/0002[^\n]*\n$/);
  git("checkout", "--quiet", "engine");
  works(script("engine"));
  assert.equal(git("status", "--short"), "");
});

check("new files are listed, saved and come back, wherever they are", () => {
  const added = [`${vite}/src/node/new.ts`, `${vite}/new.txt`, ".engine/vite/playground/new é.txt"];
  for (const file of added) fs.writeFileSync(path.join(repo, file), "new\n");
  const listed = works(script("engine"));
  for (const file of added) assert.ok(listed.includes(file.replace(".engine/vite/", "")), listed);
  assert.match(fails(script("engine", "save")), /No patch touches these files yet:[^]*new\.txt/);
  works(script("engine", "save", "Add files", "packages/vite/new.txt"));
  assert.match(works(script("engine")), /kept your edits:\n {2}playground\/new é\.txt\n\//);
  works(script("engine", "save", "Add another file"));
  assert.doesNotMatch(works(script("engine")), /kept/);
  fs.rmSync(path.join(repo, ".engine/vite"), { recursive: true });
  works(script("engine"));
  for (const file of added) assert.equal(read(file), "new\n");
  // A change to a new file goes to the patch that added it.
  fs.writeFileSync(path.join(repo, added[1]), "newer\n");
  works(script("engine", "save"));
  assert.equal(fs.readdirSync(path.join(repo, "engine/patches")).filter((f) => /Add-/.test(f)).length, 2);
  git("checkout", "--quiet", "engine");
  git("clean", "-fdq", "engine");
});

check("edits are not thrown away for another release of Vite, only by discard", () => {
  works(script("engine", "discard"));
  const file = path.join(repo, ".engine/vite/playground/mine.txt");
  fs.writeFileSync(file, "mine\n");
  const state = read(".engine/state.json");
  fs.writeFileSync(path.join(repo, ".engine/state.json"), state.replace(/"upstream": "\w+"/, '"upstream": "0"'));
  assert.match(fails(script("engine")), /Both engine\/ and the working copy changed[^]*playground\/mine\.txt/);
  assert.ok(fs.existsSync(file));
  works(script("engine", "discard"));
  assert.ok(!fs.existsSync(file));
  assert.doesNotMatch(works(script("engine")), /kept/);
});

// The native programs of all systems, as CI hands them over. These only have the first bytes of one.
const natives = path.join(tmp, "natives");
const heads = { "darwin-arm64": "cffaedfe0c000001000000000200000000000000", "linux-arm64": "7f454c460201010000000000000000000300b700", "linux-x64": "7f454c4602010100000000000000000003003e00" };
const makeNatives = (program = (system) => Buffer.from(`${heads[system]}00`, "hex")) => {
  for (const system of Object.keys(heads)) {
    const dir = `packages/blood-vite-${system}`;
    const top = path.join(tmp, "made", dir);
    fs.mkdirSync(path.join(top, "bin"), { recursive: true });
    fs.writeFileSync(path.join(top, "bin/blood-vite"), program(system));
    for (const name of ["NOTICE.md", "LICENSES.txt"]) fs.writeFileSync(path.join(top, name), "x\n");
    fs.mkdirSync(path.join(natives, `native-${system}`), { recursive: true });
    works(run("tar", "-cf", path.join(natives, `native-${system}/native-${system}.tar`), "-C", path.join(tmp, "made"), dir));
  }
};
makeNatives();

const wasm = "packages/blood-vite/blood/engine.wasm";
check("release: a commit with what its source builds to passes", () => {
  works(script("release", "stage", natives));
  git("commit", "--quiet", "-m", "release");
  works(script("release", "check", natives));
  assert.equal(git("status", "--short"), "");
});

check("release: an engine from other Blood source does not", () => {
  edit("engine/blood/src/hmr.blood", "N_SELF_ACCEPTING: u32 = 2", "N_SELF_ACCEPTING: u32 = 8");
  git("commit", "--quiet", "-am", "newer source, old engine");
  const output = fails(script("release", "check", natives));
  assert.ok(output.includes(`M\t${wasm}\n`), output);
  assert.ok(!output.includes("dist/node"), output);
});

check("release: nor does a native program that is not what CI has built", () => {
  git("reset", "--quiet", "--hard", "HEAD~1");
  works(script("release", "check", natives));
  makeNatives((system) => Buffer.from(`${heads[system]}${system === "linux-x64" ? "01" : "00"}`, "hex"));
  const output = fails(script("release", "check", natives));
  assert.ok(output.includes("M\tpackages/blood-vite-linux-x64/bin/blood-vite\n"), output);
  assert.ok(!output.includes("linux-arm64"), output);
  makeNatives((system) => Buffer.from(`${heads["linux-x64"]}00`, "hex"));
  assert.match(fails(script("release", "stage", natives)), /the program for blood-vite-darwin-arm64 is for linux-x64/);
});

check("release: and the commit after it holds nothing that is built", () => {
  git("reset", "--quiet", "--hard");
  works(script("release", "unstage"));
  assert.equal(git("ls-files", "packages/*/bin/*", "packages/blood-vite/dist"), "");
});

console.log(failures ? `\n${failures} FAILED` : "\nThe scripts keep every edit and refuse a wrong release.");
process.exit(failures ? 1 : 0);
