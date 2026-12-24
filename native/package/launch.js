#!/usr/bin/env node
// `vite` and `blood-vite`, for as long as install.js has not put the native program in the place of
// this file: npm --ignore-scripts, pnpm and Bun without permission for the script, or a system without
// a native program. It becomes the native program, or it is Vite's own command line.
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { find } from "../blood/native.js";

const program = process.env.BLOOD_VITE_ENGINE === "node" ? null : find();
if (!program) await import("./vite.js");
else {
  // The native server gives a project it cannot serve to this Node.
  const env = { ...process.env, BLOOD_VITE_PACKAGE: fileURLToPath(new URL("..", import.meta.url)).slice(0, -1), BLOOD_VITE_NODE: process.execPath };
  const args = process.argv.slice(2);
  // eslint-disable-next-line n/no-unsupported-features/node-builtins -- Node 22.15 and later
  if (process.execve) process.execve(program, [program, ...args], env);
  const child = spawn(program, args, { env, stdio: "inherit" });
  child.on("error", (error) => {
    console.error(`[blood-vite] The native program could not be started: ${error.message}. Set BLOOD_VITE_ENGINE=node to do without it.`);
    process.exit(1);
  });
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(signal, () => child.kill(signal));
  child.on("exit", (code, signal) => {
    if (!signal) process.exit(code);
    process.removeAllListeners(signal);
    process.kill(process.pid, signal);
  });
}
