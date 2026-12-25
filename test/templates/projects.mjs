// Creates and caches the projects the suite runs: for every template one copy with Vite, and
// one where the packed blood-vite is installed under the name `vite` instead.
import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { checkoutDir, VITE_TAG } from "../conformance/setup.mjs";
import { assertOurs, hasNative, isNativeCommand, realVites } from "../package.mjs";

const CREATE_VITE = "9.4.2";
// npm ignores anything published after this, so template dependencies never drift.
const NPM_BEFORE = "2026-12-23T00:00:00.000Z";
const PLAYWRIGHT = "1.66.1";
export const VITE_VERSION = VITE_TAG.slice(1);

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
export const cacheDir = path.resolve(process.env.BLOOD_VITE_TEMPLATES_DIR || path.join(repoRoot, ".conformance/templates"));
const pinned = path.join(cacheDir, `create-vite-${CREATE_VITE}-${NPM_BEFORE.slice(0, 10)}`);
const INSTALLED = new Set(["node_modules", "package.json", "package-lock.json"]);

const exec = promisify(execFile);
let npxQueue = Promise.resolve();
const serializedNpx = (args, opts) => {
  const run = npxQueue.then(() => exec("npx", args, opts));
  npxQueue = run.catch(() => {});
  return run;
};
const npm = (args, cwd) => exec("npm", [...args, "--no-audit", "--no-fund", "--loglevel=error"], { cwd, maxBuffer: 1 << 26 });
const remove = (p) => fs.rmSync(p, { recursive: true, force: true, maxRetries: 5 });
const copy = (from, to) => fs.cpSync(from, to, { recursive: true, verbatimSymlinks: true, mode: fs.constants.COPYFILE_FICLONE });
const readJson = (file) => JSON.parse(fs.readFileSync(file, "utf8"));

// Puts the scaffolded files back and drops dev-server caches, so each run is a first start.
function reset(scaffold, project) {
  for (const name of fs.readdirSync(project)) if (!INSTALLED.has(name)) remove(path.join(project, name));
  for (const name of fs.readdirSync(scaffold)) if (!INSTALLED.has(name)) copy(path.join(scaffold, name), path.join(project, name));
  for (const name of [".vite", ".vite-temp", ".blood-vite", ".tmp"]) remove(path.join(project, "node_modules", name));
}

/** `ours`: what dependencies() of package.mjs answers, or nothing for only the copy with Vite. */
export async function prepare(template, ours) {
  const dir = path.join(pinned, template);
  const scaffold = path.join(dir, "scaffold");
  const vite = path.join(dir, "vite");
  const blood = path.join(dir, "blood");
  if (!fs.existsSync(path.join(dir, "ready"))) {
    remove(dir);
    fs.mkdirSync(dir, { recursive: true });
    await serializedNpx(["--yes", `create-vite@${CREATE_VITE}`, "scaffold", "--template", template, "--no-interactive"], { cwd: dir });
    copy(scaffold, vite);
    await npm(["install", `--before=${NPM_BEFORE}`], vite);
    const { version } = readJson(path.join(vite, "node_modules/vite/package.json"));
    if (version !== VITE_VERSION) throw new Error(`${template} installed Vite ${version}, expected ${VITE_VERSION}`);
    fs.writeFileSync(path.join(dir, "ready"), "");
  }
  reset(scaffold, vite);
  if (!ours) return { vite };
  const stamp = path.join(dir, "blood-installed");
  const wanted = Object.values(ours).map((file) => path.basename(file)).join("\n");
  if (!fs.existsSync(stamp) || fs.readFileSync(stamp, "utf8") !== wanted) {
    remove(stamp);
    remove(blood);
    copy(vite, blood);
    await npm(["install", "-D", ...Object.entries(ours).map(([name, file]) => `${name}@${file}`)], blood);
    // At its first start the command puts the native program in its own place.
    await exec(path.join(blood, "node_modules/.bin/vite"), ["--version"], { cwd: blood });
    fs.writeFileSync(stamp, wanted);
  }
  reset(scaffold, blood);
  assertOurs(path.join(blood, "node_modules/vite"));
  if (hasNative && !isNativeCommand(path.join(blood, "node_modules/vite"))) throw new Error("the command `vite` is not the native program");
  const others = realVites(path.join(blood, "node_modules"));
  if (others.length) throw new Error(`real Vite is still installed: ${others.join(", ")}`);
  return { vite, blood };
}

// Playwright from the pinned Vite checkout when it is there, else the same version from npm.
export async function launchBrowser() {
  let dir = path.join(checkoutDir, "node_modules/playwright-chromium");
  if (!fs.existsSync(dir)) {
    const tools = path.join(cacheDir, `playwright-${PLAYWRIGHT}`);
    dir = path.join(tools, "node_modules/playwright-core");
    if (!fs.existsSync(path.join(dir, "package.json"))) {
      fs.mkdirSync(tools, { recursive: true });
      fs.writeFileSync(path.join(tools, "package.json"), '{"private":true}\n');
      await npm(["install", `playwright-core@${PLAYWRIGHT}`], tools);
    }
  }
  const { chromium } = await import(pathToFileURL(path.join(dir, "index.mjs")).href);
  try {
    return await chromium.launch();
  } catch (error) {
    if (!/Executable doesn't exist/.test(error.message)) throw error;
    await exec(process.execPath, [path.join(dir, "cli.js"), "install", "--only-shell", "chromium"], { maxBuffer: 1 << 26 });
    return chromium.launch();
  }
}
