// Runs when the package is installed. Puts the native program in the place of bin/blood-vite, so that
// `vite` starts without Node, as esbuild does it. Everything works without this too: bin/blood-vite is
// then a script that starts the program, which costs the start of Node.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { find } from "./native.js";

const here = (name) => fileURLToPath(new URL(name, import.meta.url));
fs.rmSync(here("no-native"), { force: true });
const program = find();
if (program) {
  const place = here("../bin/blood-vite");
  const beside = here("../bin/.blood-vite-new");
  try {
    execFileSync(program, ["--native-version"], { stdio: "ignore", timeout: 60_000 });
    fs.rmSync(beside, { force: true });
    try {
      fs.linkSync(program, beside);
    } catch {
      fs.copyFileSync(program, beside);
      fs.chmodSync(beside, 0o755);
    }
    // In one step, so that there is always a command.
    fs.renameSync(beside, place);
  } catch (error) {
    fs.rmSync(beside, { force: true });
    if (error.syscall?.startsWith("spawn") || error.status || error.signal) {
      fs.writeFileSync(here("no-native"), "");
      console.warn(`[blood-vite] The native program does not run here, so Node serves every project: ${error.message}`);
    }
  }
}
