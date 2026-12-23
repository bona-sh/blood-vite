#!/usr/bin/env node
// Builds Native + WASM artifacts and stages publishable npm packages.

import { execSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const distDir = path.join(root, "packages/blood-vite/dist");
const darwinBinDir = path.join(root, "packages/darwin-arm64/bin");
fs.mkdirSync(distDir, { recursive: true });
fs.mkdirSync(darwinBinDir, { recursive: true });

function run(cmd, env = process.env) {
  console.log(`> ${cmd}`);
  execSync(cmd, { cwd: root, stdio: "inherit", env });
}

run("blood test && blood check");
run("blood build main --release --opt 3 --lto thin -o packages/blood-vite/dist/blood-vite");

// Copy native binary into @blood-vite/darwin-arm64 if on darwin-arm64
if (process.platform === "darwin" && process.arch === "arm64") {
  fs.copyFileSync(path.join(distDir, "blood-vite"), path.join(darwinBinDir, "blood-vite"));
  fs.chmodSync(path.join(darwinBinDir, "blood-vite"), 0o755);
}

const wasmLd =
  process.env.BLOOD_WASM_LD ||
  `${process.env.HOME}/.rustup/toolchains/stable-aarch64-apple-darwin/lib/rustlib/aarch64-apple-darwin/bin/gcc-ld/wasm-ld`;

run(
  "blood build vite_wasm --release --opt 3 --lto thin --target wasm32-unknown-unknown --emit cdylib -o packages/blood-vite/dist/blood_vite.raw.wasm",
  { ...process.env, BLOOD_WASM_LD: wasmLd }
);
run("wasm-opt --all-features -Oz packages/blood-vite/dist/blood_vite.raw.wasm -o packages/blood-vite/dist/blood_vite.wasm");
fs.unlinkSync(path.join(distDir, "blood_vite.raw.wasm"));

console.log("\nPackage sizes:");
run("ls -lh packages/blood-vite/dist/ packages/darwin-arm64/bin/");
console.log("\nDry-run npm pack for packages/blood-vite:");
execSync("npm pack --dry-run", { cwd: path.join(root, "packages/blood-vite"), stdio: "inherit" });
console.log("\nDry-run npm pack for packages/darwin-arm64:");
execSync("npm pack --dry-run", { cwd: path.join(root, "packages/darwin-arm64"), stdio: "inherit" });
