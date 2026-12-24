#!/usr/bin/env node
// Runs the `build` project of Vite's playground suite with blood-vite: every playground is built
// with it, served by its preview command or as it is, and checked in a browser. All must pass.
// Not at the same time as run.mjs: the playgrounds use fixed ports.
//
//   node test/conformance/build.mjs [playground...]
import { spawnSync } from "node:child_process";
import path from "node:path";
import { checkoutWithOurs } from "../package.mjs";
import { setup } from "./setup.mjs";

const cwd = checkoutWithOurs(setup());
const filters = process.argv.slice(2).map((name) => `playground/${name}/`);
const { status } = spawnSync(process.execPath, [path.join(cwd, "node_modules/vitest/vitest.mjs"), "run", "-c", "vitest.config.e2e.ts", "--project", "build", ...filters], { cwd, stdio: "inherit" });
process.exit(status ?? 1);
