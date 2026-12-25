// The native program: where it is, whether it runs here, and putting it in the place of the command.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url)).slice(0, -1);
const command = path.join(root, "bin/blood-vite");
const answer = path.join(root, "blood/runs-here");
const read = (file) => JSON.parse(fs.readFileSync(file, "utf8"));

/** The program in the package for this system, or null when it is not installed or cannot be run from there. */
export function find() {
  // Yarn's Plug'n'Play: the native server does not have it, and a program in a zip cannot be run.
  if (process.versions.pnp) return null;
  try {
    const manifest = createRequire(import.meta.url).resolve(`blood-vite-${process.platform}-${process.arch}/package.json`);
    const file = path.join(path.dirname(manifest), "bin/blood-vite");
    return read(manifest).version === read(path.join(root, "package.json")).version && fs.existsSync(file) ? file : null;
  } catch {
    return null;
  }
}

/**
 * Tries the program, once, because it may not run here, as with a C library that is too old. When it
 * does, it gets the place of the command. All of this is only to be faster, so nothing here may fail.
 */
export function settle(program) {
  let runs;
  try { runs = fs.readFileSync(answer, "utf8"); } catch {}
  if (runs) return runs === "yes";
  const { error, signal, status, stderr } = spawnSync(program, ["--native-version"], { encoding: "utf8", timeout: 60_000 });
  runs = !error && status === 0;
  try { fs.writeFileSync(answer, runs ? "yes" : "no"); } catch {}
  if (!runs) console.warn(`[blood-vite] The native program does not run here, so Node serves every project: ${error?.message ?? (stderr.trim() || signal || `exit status ${status}`)}`);
  else if (isLinked()) replace(program);
  return runs;
}

/**
 * npm, Yarn and Bun make the command a link to the file, and then the file can be any program. pnpm
 * writes a shell script that gives the file to Node, and it has to stay one for Node.
 */
function isLinked() {
  try {
    const found = ["vite", "blood-vite"].map((name) => fs.lstatSync(path.join(path.dirname(root), ".bin", name), { throwIfNoEntry: false })).filter(Boolean);
    return found.length > 0 && found.every((f) => f.isSymbolicLink());
  } catch {
    return false;
  }
}

function replace(program) {
  const beside = path.join(root, `bin/.new-${process.pid}`);
  try {
    try {
      fs.linkSync(program, beside);
    } catch {
      fs.copyFileSync(program, beside);
      fs.chmodSync(beside, 0o755);
    }
    // In one step, so that there is a command at any moment.
    fs.renameSync(beside, command);
  } catch {
    try { fs.rmSync(beside, { force: true }); } catch {}
  }
}
