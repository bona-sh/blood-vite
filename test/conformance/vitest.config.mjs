// Vite's own e2e config, with the hooks added. Lives in the checkout at run time.
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const checkout = process.env.CONFORMANCE_CHECKOUT;
const base = (await import(pathToFileURL(path.join(checkout, "vitest.config.e2e.ts")).href)).default;
const project = base.test.projects.find((p) => p.test.name === process.env.CONFORMANCE_PROJECT);
const setupUtils = path.join(checkout, "playground/vitestSetupUtils.ts");

// The control that must fail everything has no command line, see null-bin.mjs.
const swapBin = {
  name: "conformance:bin",
  enforce: "pre",
  transform(code, id) {
    if (id.split("?")[0] !== setupUtils || !process.env.CONFORMANCE_TARGET_BIN) return;
    const out = code.replace(/export const viteBinPath = path\.posix\.join\([\s\S]*?\n\)/, `export const viteBinPath = ${JSON.stringify(process.env.CONFORMANCE_TARGET_BIN)}`);
    if (out === code) throw new Error("viteBinPath not found in vitestSetupUtils.ts");
    return out;
  },
};

const timeout = Number(process.env.CONFORMANCE_TIMEOUT) || base.test.testTimeout;

// playgrounds.mjs holds the other end of stdin. When it dies, even by SIGKILL, take the workers down too.
process.stdin.on("end", () => process.kill(-process.pid, "SIGKILL")).resume().unref();

export default {
  ...base,
  root: checkout,
  test: {
    ...base.test,
    testTimeout: timeout,
    hookTimeout: timeout,
    // The cache would hand the CLI path of one target (see swapBin) to the next one.
    fsModuleCache: false,
    projects: [
      {
        extends: true,
        plugins: [swapBin],
        test: { ...project.test, execArgv: [`--import=${pathToFileURL(path.join(here, "hooks.mjs")).href}`] },
      },
    ],
  },
};
