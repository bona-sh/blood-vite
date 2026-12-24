#!/usr/bin/env node
// Runs Vite's own unit tests on our working copy of its source, plus ours in
// engine/src/node/__tests__. All of them must pass. Needs node scripts/build.mjs first.
//
//   node test/unit.mjs            all of them
//   node test/unit.mjs blood hmr  only files whose path contains one of these
//   node test/unit.mjs --vite     on Vite's own source instead, to see what fails there too
//
// The tests of create-vite are left out: they need it to be built, and nothing in it is ours.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { prepare, workDir, workVite } from "../scripts/engine.mjs";
import { checkoutDir, setup } from "./conformance/setup.mjs";

const args = process.argv.slice(2);
const onVite = args.includes("--vite");
const filters = args.filter((a) => a !== "--vite");
if (onVite) setup();
else {
  prepare();
  if (!["blood/engine.wasm", "dist/node/index.js"].every((f) => fs.existsSync(path.join(workVite, f)))) {
    console.error("The engine is not built. Run: node scripts/build.mjs");
    process.exit(2);
  }
}
const cwd = onVite ? checkoutDir : workDir;
const { status } = spawnSync(process.execPath, [path.join(cwd, "node_modules/vitest/vitest.mjs"), "run", "--exclude", "packages/create-vite/**", ...filters], { cwd, stdio: "inherit" });
process.exit(status ?? 1);
