// Drop-in Vite JS API entrypoint for `blood-vite` (Node.js & WebContainer).

export {
  version,
  defineConfig,
  resolveConfig,
  mergeConfig,
  loadEnv,
  loadConfigFromFile,
  normalizePath,
  searchForWorkspaceRoot,
  createLogger,
} from "./config.mjs";

export {
  createServer,
  startWasmDevServer,
  loadBloodCoreSync,
} from "./wasm-host.mjs";

export { PluginContainer } from "./plugins.mjs";
