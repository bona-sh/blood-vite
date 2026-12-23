#!/usr/bin/env node
// Blood-Vite drop-in CLI for Node.js & WebContainer.
// Automatically uses the Native Blood binary (~2ms start, ~2MB RSS) when available and no JS plugins/proxy are needed,
// and seamlessly uses the Blood WASM engine (82KB, zero npm deps) on WebContainer, `--wasm`, or when JS plugins/proxy are configured.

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
    console.log("blood-vite/0.1.0");
    process.exit(0);
  }
  if (a === "-h" || a === "--help") {
    console.log(`blood-vite v0.1.0 — Drop-in Vite dev server rewritten in Blood (Native + WASM)

Usage: blood-vite [dev] [root] [options]

Options:
  --host [host]       Specify hostname (use --host for 0.0.0.0)
  --port, -p <port>   Specify port (default: 5173)
  --strictPort        Exit if specified port is already in use
  --base <path>       Public base path (default: /)
  --mode, -m <mode>   Set env mode (default: development)
  --config, -c <file> Use specified config file
  --wasm              Force Blood WASM engine (Node & WebContainer)
  --native            Force Native Blood binary
  -v, --version       Display version number
  -h, --help          Display this message`);
    process.exit(0);
  }
  if (a === "dev" || a === "serve") continue;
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

async function resolveNativeBinary() {
  const fs = await import("node:fs");
  const { fileURLToPath } = await import("node:url");
  // 1. Check platform-specific optional npm package (@blood-vite/<platform>-<arch>)
  try {
    const pkgBin = `@blood-vite/${process.platform}-${process.arch}/bin/blood-vite${process.platform === "win32" ? ".exe" : ""}`;
    const resolved = import.meta.resolve(pkgBin);
    const p = fileURLToPath(resolved);
    if (fs.existsSync(p)) return p;
  } catch {}
  // 2. Check bundled dist/blood-vite
  const localUrl = new URL(`../dist/blood-vite${process.platform === "win32" ? ".exe" : ""}`, import.meta.url);
  const localPath = fileURLToPath(localUrl);
  if (fs.existsSync(localPath)) return localPath;
  return null;
}

if (forceWasm) {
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
} else {
  const nativeBin = await resolveNativeBinary();
  let useNative = Boolean(nativeBin);
  const nativeArgs = ["--root", root];

  // Fast disk-cached config extraction (`.blood-vite/config-cache.json`)!
  // On cache hit with no JS plugins/proxy, skips loading WASM & vite.config.ts completely!
  if (useNative && !forceNative && configFile !== false) {
    const { findConfigFile, readCachedConfigMeta, writeCachedConfigMeta, resolveConfig } = await import("../src/config.mjs");
    const cfgPath = findConfigFile(root, configFile);
    if (cfgPath) {
      let meta = readCachedConfigMeta(root, cfgPath);
      if (!meta) {
        const { loadBloodCoreSync } = await import("../src/wasm-host.mjs");
        const resolved = await resolveConfig(
          {
            root,
            configFile: cfgPath,
            base,
            mode,
            server: {
              ...(port !== undefined ? { port } : {}),
              ...(host !== undefined ? { host } : {}),
              ...(strictPort ? { strictPort } : {}),
            },
          },
          "serve",
          mode || "development",
          loadBloodCoreSync()
        );
        writeCachedConfigMeta(root, cfgPath, resolved);
        meta = readCachedConfigMeta(root, cfgPath);
      }
      if (meta) {
        if (meta.hasPlugins || meta.hasProxy) {
          useNative = false;
        } else {
          if (port === undefined) port = meta.port;
          if (host === undefined) host = meta.host;
          if (!strictPort) strictPort = meta.strictPort;
          if (!base) base = meta.base;
          if (!mode) mode = meta.mode;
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
    child.on("exit", (code) => process.exit(code ?? 0));
    process.on("SIGINT", () => child.kill("SIGINT"));
    process.on("SIGTERM", () => child.kill("SIGTERM"));
  } else {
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
}
