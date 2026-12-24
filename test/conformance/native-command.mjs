// What native-server.mjs and native-bin.mjs share: the command that a user starts, and a clean
// environment for it, because the native program leaves a Node with preloaded modules to Node.
import fs from "node:fs";
import path from "node:path";

export const command = path.join(process.env.CONFORMANCE_CHECKOUT, "packages/vite/bin/blood-vite");
/** What that command becomes. */
export const program = path.join(process.env.CONFORMANCE_CHECKOUT, `packages/vite/node_modules/blood-vite-${process.platform}-${process.arch}/bin/blood-vite`);
export const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));

export function environment() {
  const { NODE_OPTIONS = "", ...env } = process.env;
  const options = NODE_OPTIONS.split(" ").filter((o) => o && !o.includes("conformance/hooks.mjs")).join(" ");
  return { ...env, ...(options && { NODE_OPTIONS: options }) };
}

let count = 0;
/** A new file for BLOOD_VITE_ENGINE_LOG. */
export function engineLog() {
  const file = path.join(process.env.CONFORMANCE_SHIM_DIR, `engine-${process.pid}-${count++}.jsonl`);
  fs.writeFileSync(file, "");
  return file;
}

const spec = () => globalThis.__vitest_worker__?.filepath || "";
/** `package: undefined` in `event` leaves the name of the package under test. */
export function note(event) {
  const { name } = JSON.parse(fs.readFileSync(path.join(process.env.CONFORMANCE_VITE_DIR, "package.json"), "utf8"));
  fs.appendFileSync(process.env.CONFORMANCE_EVIDENCE, JSON.stringify({ spec: spec(), pid: process.pid, ...event, package: name }) + "\n");
}
