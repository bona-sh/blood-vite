// Loaded with --import into every Vitest worker and every Node process a spec starts. Records
// which package served the specs, and refuses a second copy of Vite beside the one under test.
// `vite` resolves to the shim playgrounds.mjs wrote: the package under test with functions that
// leave a record, or with the createServer of null-server.mjs.
// Only a `resolve` hook is used, because with a `load` hook Node before 22.22.3 cannot
// require() an ES module, which express does ("module not been linked").
import fs from "node:fs";
import { registerHooks } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";

const { CONFORMANCE_VITE_DIR, CONFORMANCE_SHIM_DIR, CONFORMANCE_EVIDENCE } = process.env;
const viteDir = pathToFileURL(`${fs.realpathSync(CONFORMANCE_VITE_DIR)}/`).href;
const shimDir = pathToFileURL(`${CONFORMANCE_SHIM_DIR}/`).href;
const entry = `${viteDir}dist/node/index.js`;
const nullServer = new URL("null-server.mjs", import.meta.url).href;

const self = `--import=${import.meta.url}`;
if (!(process.env.NODE_OPTIONS || "").includes(self)) {
  process.env.NODE_OPTIONS = `${process.env.NODE_OPTIONS || ""} ${self}`.trim();
}

const nameOf = (dir) => {
  try { return JSON.parse(fs.readFileSync(new URL("package.json", dir), "utf8")).name; } catch { return ""; }
};
const underTest = nameOf(viteDir);
globalThis.__conformanceEvidence = (event) => {
  const spec = globalThis.__vitest_worker__?.filepath || "";
  fs.appendFileSync(CONFORMANCE_EVIDENCE, JSON.stringify({ spec, event, package: underTest, pid: process.pid }) + "\n");
};

registerHooks({
  resolve(specifier, context, next) {
    // null-server.mjs lives outside the checkout and borrows resolveConfig() from the real one.
    if (specifier === "vite" && context.parentURL === nullServer) return next(entry, context);
    const found = next(specifier, context);
    const at = found.url.indexOf("/dist/node/");
    if (at < 0) return found;
    const dir = `${found.url.slice(0, at)}/`;
    if (dir !== viteDir) {
      if (["vite", "blood-vite"].includes(nameOf(dir))) throw new Error(`a second copy of Vite was asked for: ${fileURLToPath(found.url)}`);
      return found;
    }
    if (found.url === `${viteDir}dist/node/cli.js`) globalThis.__conformanceEvidence("cli");
    const parent = context.parentURL || "";
    if (found.url !== entry || parent.startsWith(viteDir) || parent.startsWith(shimDir)) return found;
    return { url: `${shimDir}vite.mjs`, shortCircuit: true, format: "module" };
  },
});
