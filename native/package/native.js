// Where the native program is, for launch.js and install.js.
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

const require = createRequire(import.meta.url);
const read = (file) => JSON.parse(fs.readFileSync(file, "utf8"));

/** The file of the package for this system, or null when it is not installed or cannot be run from there. */
export function find() {
  // Yarn's Plug'n'Play: the native server does not have it, and a program in a zip cannot be run.
  if (process.versions.pnp) return null;
  try {
    const manifest = require.resolve(`blood-vite-${process.platform}-${process.arch}/package.json`);
    const file = path.join(path.dirname(manifest), "bin/blood-vite");
    // Written by install.js when the program does not run here, as with a C library that is too old.
    if (fs.existsSync(new URL("no-native", import.meta.url))) return null;
    return read(manifest).version === read(new URL("../package.json", import.meta.url)).version && fs.existsSync(file) ? file : null;
  } catch {
    return null;
  }
}
