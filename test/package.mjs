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

/** The built native program for this system, or the one that BLOOD_VITE_NATIVE names. */
export function nativeProgram() {
  const file = path.resolve(process.env.BLOOD_VITE_NATIVE || path.join(repoRoot, `packages/blood-vite-${process.platform}-${process.arch}/bin/blood-vite`));
  if (!fs.existsSync(file)) throw new Error(`${file} is not there. Run: node scripts/build.mjs --native`);
  return file;
}

/** The package with the native program for this system. There is none for some, and then Node serves everything. */
export const NATIVE_PACKAGE = `blood-vite-${process.platform}-${process.arch}`;
export const nativeDir = path.join(repoRoot, "packages", NATIVE_PACKAGE);
export const hasNative = fs.existsSync(path.join(nativeDir, "package.json"));

/** Packs it, or answers null when there is none for this system. */
export function packNative() {
  if (!hasNative) return null;
  if (!fs.existsSync(path.join(nativeDir, "bin/blood-vite"))) throw new Error(`${nativeDir} is not built. Run: node scripts/build.mjs --native`);
  return pack(nativeDir);
}

/** Packs the package. The file name holds a hash of the contents. */
export function pack(packageDir = path.join(repoRoot, "packages/blood-vite")) {
  if (path.basename(packageDir) === PACKAGE && !fs.existsSync(path.join(packageDir, "dist/node/index.js"))) throw new Error("packages/blood-vite is not built. Run: node scripts/build.mjs");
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

/**
 * What to install to have both. From npm the second comes with the first, for which it has to be
 * published, so here it is named.
 */
export const dependencies = () => ({ vite: `file:${pack()}`, ...(hasNative && { [NATIVE_PACKAGE]: `file:${packNative()}` }) });

/** A project where `vite` is the packed blood-vite, cached per tarball. Answers node_modules/vite. */
export function installAsVite(wanted = dependencies()) {
  const dir = path.join(cache, "installed", Object.values(wanted).map((file) => path.basename(file, ".tgz")).join("+"));
  const vite = path.join(dir, "node_modules/vite");
  if (!fs.existsSync(path.join(dir, "ready"))) {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ private: true, type: "module", dependencies: wanted }));
    execFileSync("npm", ["install", "--no-audit", "--no-fund", "--loglevel=error"], { cwd: dir, stdio: ["ignore", "ignore", "inherit"] });
    assertOurs(vite);
    fs.writeFileSync(path.join(dir, "ready"), "");
  }
  return fs.realpathSync(vite);
}

/** A copy of the Vite checkout whose packages/vite holds nothing but the packed blood-vite, `withNative` also the native program. */
export function checkoutWithOurs(checkout, withNative = false) {
  const dir = path.join(cache, "under-test");
  const vite = path.join(dir, "packages/vite");
  const from = `${fs.realpathSync(checkout)} ${execFileSync("git", ["rev-parse", "HEAD"], { cwd: checkout, encoding: "utf8" })}`;
  const stamp = path.join(dir, ".git/copied-from");
  if (!fs.existsSync(stamp) || fs.readFileSync(stamp, "utf8") !== from) {
    cloneDir(checkout, dir);
    fs.writeFileSync(stamp, from);
  }
  const tarball = pack();
  // The program goes where npm puts it when the package is not at the top.
  const native = path.join(vite, "node_modules", NATIVE_PACKAGE);
  fs.rmSync(native, { recursive: true, force: true });
  if (withNative) {
    fs.mkdirSync(native);
    execFileSync("tar", ["-xzf", packNative(), "-C", native, "--strip-components", "1"]);
  }
  for (const name of fs.readdirSync(vite)) if (name !== "node_modules") fs.rmSync(path.join(vite, name), { recursive: true, force: true });
  fs.rmSync(path.join(vite, "node_modules/.vite"), { recursive: true, force: true });
  execFileSync("tar", ["-xzf", tarball, "-C", vite, "--strip-components", "1"]);
  assertOurs(vite);
  return fs.realpathSync(dir);
}

export function assertOurs(dir) {
  const { name, version } = readJson(path.join(dir, "package.json"));
  if (name !== PACKAGE || version !== VERSION) throw new Error(`${dir} is ${name}@${version}, expected ${PACKAGE}@${VERSION}`);
  if (!fs.existsSync(path.join(dir, "blood/engine.wasm"))) throw new Error(`${dir} has no Blood engine`);
  // Started as a command, which also needs the permission to run it.
  const says = execFileSync(path.join(dir, "bin/vite.js"), ["--version"], { encoding: "utf8" });
  if (!says.startsWith(`${PACKAGE}/${VERSION} `)) throw new Error(`${dir} is not ${PACKAGE}@${VERSION}, it says ${says}`);
}

/** Is the command of an installed copy the native program itself, and not the script that starts it? */
export function isNativeCommand(dir) {
  const head = Buffer.alloc(4);
  const fd = fs.openSync(path.join(dir, "bin/blood-vite"), "r");
  fs.readSync(fd, head, 0, 4, 0);
  fs.closeSync(fd);
  return head.toString("latin1") !== "#!/u";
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
