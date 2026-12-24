// packages/blood-vite the way npm hands it to a project: packed, and installed in the place of
// Vite. The suites test this, not the files in packages/, so they also test what gets published.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { cloneDir } from "../scripts/engine.mjs";

export const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const packageDir = path.join(repoRoot, "packages/blood-vite");
const cache = path.join(repoRoot, ".conformance");

const readJson = (file) => JSON.parse(fs.readFileSync(file, "utf8"));
export const { name: PACKAGE, version: VERSION } = readJson(path.join(packageDir, "package.json"));

/** Packs the package. The file name holds a hash of the contents. */
export function pack() {
  if (!fs.existsSync(path.join(packageDir, "dist/node/index.js"))) throw new Error("packages/blood-vite is not built. Run: node scripts/build.mjs");
  const out = path.join(cache, "tarballs");
  fs.mkdirSync(out, { recursive: true });
  const tmp = fs.mkdtempSync(path.join(out, "pack-"));
  try {
    execFileSync("npm", ["pack", packageDir, "--pack-destination", tmp, "--loglevel=error"], { cwd: tmp, stdio: ["ignore", "ignore", "inherit"] });
    const [file] = fs.readdirSync(tmp);
    const hash = createHash("sha256").update(fs.readFileSync(path.join(tmp, file))).digest("hex").slice(0, 12);
    const tarball = path.join(out, file.replace(/\.tgz$/, `-${hash}.tgz`));
    fs.renameSync(path.join(tmp, file), tarball);
    return tarball;
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

/** A project where `vite` is the packed blood-vite, cached per tarball. Answers node_modules/vite. */
export function installAsVite(tarball = pack()) {
  const dir = path.join(cache, "installed", path.basename(tarball, ".tgz"));
  const vite = path.join(dir, "node_modules/vite");
  if (!fs.existsSync(path.join(dir, "ready"))) {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ private: true, type: "module", dependencies: { vite: `file:${tarball}` } }));
    execFileSync("npm", ["install", "--no-audit", "--no-fund", "--loglevel=error"], { cwd: dir, stdio: ["ignore", "ignore", "inherit"] });
    assertOurs(vite);
    fs.writeFileSync(path.join(dir, "ready"), "");
  }
  return fs.realpathSync(vite);
}

/** A copy of the Vite checkout whose packages/vite holds nothing but the packed blood-vite. */
export function checkoutWithOurs(checkout) {
  const dir = path.join(cache, "under-test");
  const vite = path.join(dir, "packages/vite");
  const from = `${fs.realpathSync(checkout)} ${execFileSync("git", ["rev-parse", "HEAD"], { cwd: checkout, encoding: "utf8" })}`;
  const stamp = path.join(dir, ".git/copied-from");
  if (!fs.existsSync(stamp) || fs.readFileSync(stamp, "utf8") !== from) {
    cloneDir(checkout, dir);
    fs.writeFileSync(stamp, from);
  }
  const tarball = pack();
  for (const name of fs.readdirSync(vite)) if (name !== "node_modules") fs.rmSync(path.join(vite, name), { recursive: true, force: true });
  fs.rmSync(path.join(vite, "node_modules/.vite"), { recursive: true, force: true });
  execFileSync("tar", ["-xzf", tarball, "-C", vite, "--strip-components", "1"]);
  assertOurs(vite);
  return dir;
}

export function assertOurs(dir) {
  const { name, version } = readJson(path.join(dir, "package.json"));
  if (name !== PACKAGE || version !== VERSION) throw new Error(`${dir} is ${name}@${version}, expected ${PACKAGE}@${VERSION}`);
  if (!fs.existsSync(path.join(dir, "blood/engine.wasm"))) throw new Error(`${dir} has no Blood engine`);
  // Started as a command, which also needs the permission to run it.
  const says = execFileSync(path.join(dir, "bin/vite.js"), ["--version"], { encoding: "utf8" });
  if (!says.startsWith(`${PACKAGE}/${VERSION} `)) throw new Error(`${dir} is not ${PACKAGE}@${VERSION}, it says ${says}`);
}

/** Every folder under node_modules that is a package called vite, links not followed. */
export function realVites(nodeModules) {
  const found = [];
  const visit = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const sub = path.join(dir, entry.name);
      if (entry.name.startsWith("@") || [".pnpm", ".bun"].includes(entry.name)) visit(sub);
      else {
        if (entry.name === "vite" && fs.existsSync(path.join(sub, "package.json")) && readJson(path.join(sub, "package.json")).name === "vite") found.push(sub);
        if (fs.existsSync(path.join(sub, "node_modules"))) visit(path.join(sub, "node_modules"));
      }
    }
  };
  visit(nodeModules);
  return found;
}

/** What Blood was used for, per process: a file for BLOOD_EVIDENCE and a way to read it. */
export function bloodEvidence(file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "bv-evidence-")), "blood.txt")) {
  fs.writeFileSync(file, "");
  return {
    file,
    read() {
      const pids = new Map();
      for (const line of fs.readFileSync(file, "utf8").split("\n").filter(Boolean)) {
        const [pid, what] = line.split(" ");
        pids.set(Number(pid), [...(pids.get(Number(pid)) ?? []), what]);
      }
      return pids;
    },
    remove: () => fs.rmSync(file, { force: true }),
  };
}
