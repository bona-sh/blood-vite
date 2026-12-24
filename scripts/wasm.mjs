// Builds the wasm from Blood so that the same source always gives the same bytes, on every
// machine: with an empty Blood store each time, because what is in one changes the output, and
// with the clang, wasm-ld and wasm-opt below, whatever else is installed.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const BLOOD = "0.0.19";
const WASI_SDK = "35.0";
const BINARYEN = "123";
// As Node names the system, then as each project does, with the SHA-256 of its archive.
const HOSTS = {
  "darwin-arm64": {
    wasiSdk: ["arm64-macos", "257b6c4cf1fa06006418c59e7c53a5ccf7d7020a8f18698ddef5550c17db3109"],
    binaryen: ["arm64-macos", "74428be348c1a09863e7b642a1fa948cabf8ec9561052233d8288e941951725b"],
  },
  "linux-x64": {
    wasiSdk: ["x86_64-linux", "92848e3c1e3ba924d88489232ab916af7e7ff143ae9dd5f0e437ee0ba4e88d72"],
    binaryen: ["x86_64-linux", "e959f2170af4c20c552e9de3a0253704d6a9d2766e8fdb88e4d6ac4bae9388fe"],
  },
  "linux-arm64": {
    wasiSdk: ["arm64-linux", "9f80f1cf1a9fcbcd205a9ac1f0a73b3e979b1f21a91838969429a4fd6401c76d"],
    binaryen: ["aarch64-linux", "4b6bd61ba6cd3b18c993b4657d93426c782f9b91b74be0d38018cd8be1319376"],
  },
};

/** Downloads and unpacks an archive once. Answers the one folder that is in it. */
async function unpacked(url, sha256) {
  const name = path.basename(url, ".tar.gz");
  const dir = path.join(repoRoot, ".engine/tools", name);
  if (!fs.existsSync(dir)) {
    console.log(`> get ${url}`);
    fs.mkdirSync(path.dirname(dir), { recursive: true });
    const tmp = fs.mkdtempSync(`${dir}-`);
    try {
      const response = await fetch(url);
      if (!response.ok) throw new Error(`${url}: ${response.status}`);
      const archive = Buffer.from(await response.arrayBuffer());
      const got = createHash("sha256").update(archive).digest("hex");
      if (got !== sha256) throw new Error(`${url} has the SHA-256 ${got}, expected ${sha256}`);
      execFileSync("tar", ["-xzf", "-", "-C", tmp], { input: archive });
      fs.renameSync(tmp, dir);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }
  const [folder] = fs.readdirSync(dir);
  return path.join(dir, folder);
}

export async function buildWasm(pkg, out) {
  const host = HOSTS[`${process.platform}-${process.arch}`];
  if (!host) throw new Error(`the wasm can be built on ${Object.keys(HOSTS).join(", ")}, not on ${process.platform}-${process.arch}`);
  const version = execFileSync("blood", ["--version"], { encoding: "utf8" });
  if (!version.startsWith(`blood ${BLOOD} `)) throw new Error(`Blood ${BLOOD} is needed, this is ${version.trim()}`);
  const sdk = await unpacked(`https://github.com/WebAssembly/wasi-sdk/releases/download/wasi-sdk-${parseInt(WASI_SDK)}/wasi-sdk-${WASI_SDK}-${host.wasiSdk[0]}.tar.gz`, host.wasiSdk[1]);
  const binaryen = await unpacked(`https://github.com/WebAssembly/binaryen/releases/download/version_${BINARYEN}/binaryen-version_${BINARYEN}-${host.binaryen[0]}.tar.gz`, host.binaryen[1]);

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "blood-vite-wasm-"));
  const run = (cmd, args) => {
    console.log(`> ${[path.basename(cmd), ...args].join(" ")}`);
    // Many of Blood's settings change what it builds, so it gets none of the user's.
    const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("BLOOD_")));
    Object.assign(env, { BLOOD_CC: path.join(sdk, "bin/clang"), BLOOD_WASM_LD: path.join(sdk, "bin/wasm-ld"), BLOOD_CACHE_DIR: path.join(tmp, "cache") });
    execFileSync(cmd, args, { cwd: repoRoot, stdio: "inherit", env });
  };
  try {
    if (!fs.existsSync(path.join(repoRoot, ".blood/pkgs"))) run("blood", ["pkg", "fetch"]); // what package.lock lists
    const raw = path.join(tmp, "raw.wasm");
    run("blood", ["--db", path.join(tmp, "store"), "build", pkg, "--release", "--opt", "3", "--lto", "thin", "--target", "wasm32-unknown-unknown", "--emit", "cdylib", "-o", raw]);
    fs.mkdirSync(path.dirname(out), { recursive: true });
    run(path.join(binaryen, "bin/wasm-opt"), ["--all-features", "-Oz", raw, "-o", out]);
    fs.chmodSync(out, 0o644);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}
