// Fetches the pinned Vite release, installs it and builds it. engine/ is built from it, and its
// own playground suite is run against blood-vite. Idempotent. Prints the checkout directory.
//
//   node test/conformance/setup.mjs
//
// Set BLOOD_VITE_CONFORMANCE_DIR to reuse an existing checkout of the same commit.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const upstream = JSON.parse(fs.readFileSync(path.join(repoRoot, "engine/upstream.json"), "utf8"));
export const VITE_TAG = upstream.tag;
export const VITE_COMMIT = upstream.commit;

export const checkoutDir =
  process.env.BLOOD_VITE_CONFORMANCE_DIR || path.join(repoRoot, ".conformance", `vite-${VITE_TAG.slice(1)}`);

const run = (cmd, args, cwd) => execFileSync(cmd, args, { cwd, stdio: ["ignore", "inherit", "inherit"], env: { ...process.env, CI: "1" } });

/** Clones and installs, enough to build from. */
export function fetchUpstream() {
  if (!fs.existsSync(path.join(checkoutDir, ".git"))) {
    fs.mkdirSync(path.dirname(checkoutDir), { recursive: true });
    run("git", ["clone", "--quiet", "--depth", "1", "--branch", VITE_TAG, upstream.repository, checkoutDir]);
  }
  const head = execFileSync("git", ["rev-parse", "HEAD"], { cwd: checkoutDir, encoding: "utf8" }).trim();
  if (head !== VITE_COMMIT) {
    throw new Error(`${checkoutDir} is at ${head}, expected ${VITE_TAG} (${VITE_COMMIT})`);
  }
  if (!fs.existsSync(path.join(checkoutDir, "node_modules/.modules.yaml"))) {
    const { packageManager } = JSON.parse(fs.readFileSync(path.join(checkoutDir, "package.json"), "utf8"));
    run("npx", ["--yes", packageManager.split("+")[0], "install", "--frozen-lockfile"], checkoutDir);
  }
  return checkoutDir;
}

/** The same with Vite built, which the control runs of the suites need. */
export function setup() {
  fetchUpstream();
  const bin = path.join("node_modules", ".bin");
  const vite = path.join(checkoutDir, "packages/vite");
  if (!fs.existsSync(path.join(vite, "dist/node/index.js"))) {
    run(path.join(vite, bin, "rolldown"), ["--config", "rolldown.config.ts"], vite);
  }
  const legacy = path.join(checkoutDir, "packages/plugin-legacy");
  if (!fs.existsSync(path.join(legacy, "dist/index.js"))) run(path.join(legacy, bin, "tsdown"), [], legacy);
  return checkoutDir;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) console.log(setup());
