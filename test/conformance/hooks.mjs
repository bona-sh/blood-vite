// Loaded with --import into every Vitest worker and every Node process a spec starts. Makes
// `vite` resolve to the shim run.mjs wrote: real Vite with the target's own exports on top.
// Only a `resolve` hook is used, because with a `load` hook Node before 22.22.3 cannot
// require() an ES module, which express does ("module not been linked").
import fs from "node:fs";
import { registerHooks } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";

const { CONFORMANCE_VITE_ENTRY, CONFORMANCE_TARGET_DIR, CONFORMANCE_SHIM_DIR, CONFORMANCE_EVIDENCE } = process.env;
const viteEntry = pathToFileURL(CONFORMANCE_VITE_ENTRY).href;
const viteDist = new URL(".", viteEntry).href;
const targetDir = pathToFileURL(`${CONFORMANCE_TARGET_DIR}/`).href;
const shimDir = pathToFileURL(`${CONFORMANCE_SHIM_DIR}/`).href;
const names = new Set(["vite", viteEntry, fileURLToPath(viteEntry)]);

const self = `--import=${import.meta.url}`;
if (!(process.env.NODE_OPTIONS || "").includes(self)) {
  process.env.NODE_OPTIONS = `${process.env.NODE_OPTIONS || ""} ${self}`.trim();
}

globalThis.__conformanceEvidence = (event) => {
  const spec = globalThis.__vitest_worker__?.filepath || "";
  fs.appendFileSync(CONFORMANCE_EVIDENCE, JSON.stringify({ spec, event }) + "\n");
};

registerHooks({
  resolve(specifier, context, next) {
    const parent = context.parentURL || "";
    if (!names.has(specifier) || parent.startsWith(viteDist) || parent.startsWith(shimDir)) return next(specifier, context);
    // The target may use real Vite, but not to serve: that would test Vite against itself.
    return { url: `${shimDir}${parent.startsWith(targetDir) ? "for-target" : "vite"}.mjs`, shortCircuit: true, format: "module" };
  },
});
