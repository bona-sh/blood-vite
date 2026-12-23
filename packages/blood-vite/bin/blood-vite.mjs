#!/usr/bin/env node
// Blood-Vite drop-in CLI for Node.js & WebContainer.
// Automatically uses the verified Native Blood binary (~1.6ms start, ~2.5MB RSS) when available
// and compatible with the resolved Vite config, and seamlessly uses the Blood WASM engine
// (zero npm deps) on WebContainer, `--wasm`, or when JS plugins/proxy/custom security config are active.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const args = process.argv.slice(2);

let root = process.cwd();
let port = undefined;
let host = undefined;
let strictPort = false;
let base = undefined;
let mode = undefined;
let configFile = undefined;
let forceWasm = Boolean(process.versions && process.versions.webcontainer);
let forceNative = false;
let lazy = false;

for (let i = 0; i < args.length; i++) {
  const a = args[i];
  if (a === "-v" || a === "--version") {
    console.log("blood-vite/0.1.1");
    process.exit(0);
  }
  if (a === "-h" || a === "--help") {
    console.log(`blood-vite v0.1.1 — Drop-in Vite dev server rewritten in Blood (Native + WASM)

Usage: blood-vite [dev] [root] [options]

Options:
  --host [host]       Specify hostname (use --host for 0.0.0.0)
  --port, -p <port>   Specify port (default: 5173)
  --strictPort        Exit if specified port is already in use
  --base <path>       Public base path (default: /)
  --mode, -m <mode>   Set env mode (default: development)
  --config, -c <file> Use specified config file
  --lazy              Disable background pre-warm
  --wasm              Force Blood WASM engine (Node & WebContainer)
  --native            Force Native Blood binary
  -v, --version       Display version number
  -h, --help          Display this message`);
    process.exit(0);
  }
  if (a === "dev" || a === "serve") continue;
  if (a === "build" || a === "preview" || a === "optimize") {
    console.error(`blood-vite: "${a}" is not supported — blood-vite only replaces \`vite dev\`. Use Vite for \`vite ${a}\`.`);
    process.exit(1);
  }
  if (a === "--wasm") { forceWasm = true; continue; }
  if (a === "--native") { forceNative = true; continue; }
  if (a === "--lazy") { lazy = true; continue; }
  if (a === "--strictPort" || a === "--strict-port") { strictPort = true; continue; }
  if ((a === "--root" || a === "-r") && args[i + 1]) { root = args[++i]; continue; }
  if ((a === "--port" || a === "-p") && args[i + 1]) { port = Number(args[++i]); continue; }
  if (a === "--host") {
    if (args[i + 1] && !args[i + 1].startsWith("-")) host = args[++i];
    else host = true;
    continue;
  }
  if (a === "--base" && args[i + 1]) { base = args[++i]; continue; }
  if ((a === "--mode" || a === "-m") && args[i + 1]) { mode = args[++i]; continue; }
  if ((a === "--config" || a === "-c") && args[i + 1]) { configFile = args[++i]; continue; }
  if (a === "--no-config") { configFile = false; continue; }
  if (!a.startsWith("-")) { root = a; }
}

function isExecutableRegularFile(filePath, mustStayInsideDir) {
  try {
    const realFile = fs.realpathSync.native(filePath);
    const realDir = fs.realpathSync.native(mustStayInsideDir);
    const rel = path.relative(realDir, realFile);
    if (rel === ".." || rel.startsWith(".." + path.sep) || path.isAbsolute(rel)) {
      return null;
    }
    const st = fs.statSync(realFile);
    if (!st.isFile()) return null;
    if (process.platform !== "win32") {
      fs.accessSync(realFile, fs.constants.X_OK);
    }
    return realFile;
  } catch {
    return null;
  }
}

async function resolveNativeBinary() {
  const pkgRoot = fileURLToPath(new URL("..", import.meta.url));
  const ownPkg = JSON.parse(fs.readFileSync(path.join(pkgRoot, "package.json"), "utf8"));
  const expectedName = `blood-vite-${process.platform}-${process.arch}`;
  const binRel = `bin/blood-vite${process.platform === "win32" ? ".exe" : ""}`;

  // 1. Check version-pinned optional platform package (blood-vite-<platform>-<arch>)
  try {
    const pkgJsonUrl = import.meta.resolve(`${expectedName}/package.json`);
    const pkgJsonPath = fileURLToPath(pkgJsonUrl);
    const pkgDir = path.dirname(pkgJsonPath);
    const platPkg = JSON.parse(fs.readFileSync(pkgJsonPath, "utf8"));
    if (
      platPkg.name === expectedName &&
      platPkg.version === ownPkg.version &&
      (!Array.isArray(platPkg.os) || platPkg.os.includes(process.platform)) &&
      (!Array.isArray(platPkg.cpu) || platPkg.cpu.includes(process.arch))
    ) {
      const verified = isExecutableRegularFile(path.join(pkgDir, binRel), pkgDir);
      if (verified) return verified;
    }
  } catch {}

  // 2. Check bundled dist/blood-vite (source checkout / vendored distribution)
  const localPath = path.join(pkgRoot, "dist", `blood-vite${process.platform === "win32" ? ".exe" : ""}`);
  return isExecutableRegularFile(localPath, pkgRoot);
}

async function startWasm() {
  const { createServer } = await import("../src/wasm-host.mjs");
  const server = await createServer({
    root,
    configFile,
    base,
    mode,
    lazy,
    server: {
      ...(port !== undefined ? { port } : {}),
      ...(host !== undefined ? { host } : {}),
      ...(strictPort ? { strictPort } : {}),
    },
  });
  await server.listen();
  server.printUrls();
}

if (forceWasm) {
  await startWasm();
} else {
  const nativeBin = await resolveNativeBinary();
  let useNative = Boolean(nativeBin);
  const absRoot = path.resolve(root);
  const nativeArgs = ["--root", absRoot];
  const effectiveMode = mode || "development";

  // Content-hashed disk-cached config extraction (`.blood-vite/config-cache.json`).
  // Routes to WASM whenever JS plugins, proxy, or custom WASM-only security config are present.
  if (useNative && configFile !== false) {
    const { findConfigFile, readCachedConfigMeta, writeCachedConfigMeta, resolveConfig } = await import("../src/config.mjs");
    const cfgPath = findConfigFile(absRoot, configFile);
    if (cfgPath) {
      let meta = readCachedConfigMeta(absRoot, cfgPath, effectiveMode);
      if (!meta) {
        const { loadBloodCoreSync } = await import("../src/wasm-host.mjs");
        const resolved = await resolveConfig(
          {
            root: absRoot,
            configFile: cfgPath,
            mode: effectiveMode,
          },
          "serve",
          effectiveMode,
          loadBloodCoreSync()
        );
        writeCachedConfigMeta(absRoot, cfgPath, resolved);
        meta = readCachedConfigMeta(absRoot, cfgPath, effectiveMode);
      }
      if (meta) {
        if (meta.hasCustomSecurityConfig) {
          // Never allow --native to silently bypass custom security config (fs.deny, cors, headers, root, publicDir:false)
          if (forceNative) {
            console.warn("blood-vite: custom security config requires WASM host; ignoring --native.");
          }
          useNative = false;
        } else if (!forceNative && (meta.hasPlugins || meta.hasProxy)) {
          useNative = false;
        } else {
          if (port === undefined) port = meta.port;
          if (host === undefined) host = meta.host;
          if (!strictPort) strictPort = meta.strictPort;
          if (!base) base = meta.base;
          if (!mode) mode = meta.mode;
          if (meta.publicDir && meta.publicDir !== "public") nativeArgs.push("--publicDir", meta.publicDir);
          if (meta.envPrefix && meta.envPrefix !== "VITE_") nativeArgs.push("--envPrefix", meta.envPrefix);
          if (meta.allowAllHosts) nativeArgs.push("--allow-all-hosts");
          for (const h of meta.allowedHosts || []) nativeArgs.push("--allowedHost", h);
          for (const dir of meta.fsAllow || []) nativeArgs.push("--fs-allow", dir);
          for (const [k, v] of meta.aliases || []) nativeArgs.push("--alias", `${k}=${v}`);
          for (const [k, v] of meta.defines || []) nativeArgs.push("--define", `${k}=${v}`);
        }
      }
    }
  }

  if (useNative && nativeBin) {
    if (port !== undefined) nativeArgs.push("--port", String(port));
    if (strictPort) nativeArgs.push("--strictPort");
    if (lazy) nativeArgs.push("--lazy");
    if (host === true || host === "0.0.0.0") nativeArgs.push("--host", "0.0.0.0");
    if (base) nativeArgs.push("--base", base);
    if (mode) nativeArgs.push("--mode", mode);

    const { spawn } = await import("node:child_process");
    const child = spawn(nativeBin, nativeArgs, { stdio: "inherit" });
    child.on("error", async () => {
      await startWasm();
    });
    child.on("exit", (code) => process.exit(code ?? 0));
    process.on("SIGINT", () => child.kill("SIGINT"));
    process.on("SIGTERM", () => child.kill("SIGTERM"));
  } else {
    await startWasm();
  }
}
