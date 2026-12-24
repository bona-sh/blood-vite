// Child process of run.mjs: hosts one dev server per config from the package under test,
// through its public API only. A crash or an endless loop in the target stays in here.
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { serialize } from "./compare.mjs";

// `discover`: as for a user, the dependencies are found and bundled.
const { target, entry, roots, discover } = JSON.parse(process.env.TRANSFORM_SERVE);

const CONFIGS = {
  default: () => ({}),
  classic: () => ({ oxc: { jsx: { runtime: "classic", pragma: "h", pragmaFrag: "Frag" } } }),
  importSource: () => ({ oxc: { jsx: { runtime: "automatic", importSource: "custom-jsx" } } }),
  inject: () => ({ oxc: { jsxInject: "import { injected } from '/shared/injected.js'" } }),
  nodev: () => ({ oxc: { jsx: { runtime: "automatic", development: false } } }),
  target: () => ({ oxc: { target: "es2019" } }),
  define: () => ({ define: { __VERSION__: JSON.stringify("1.2.3"), __FLAG__: true, __OBJ__: { a: 5 } } }),
  alias: (root) => ({ resolve: { alias: [{ find: "@", replacement: path.join(root, "shared") }, { find: /^~\w+\//, replacement: `${path.join(root, "shared")}/` }] } }),
  jsonStringify: () => ({ json: { stringify: true, namedExports: false } }), // Vite only stringifies without named exports
  jsonNoNamed: () => ({ json: { namedExports: false } }),
  cssModules: () => ({ css: { modules: { localsConvention: "camelCase", generateScopedName: "x_[local]" } } }),
  deps: () => ({ optimizeDeps: { noDiscovery: true, include: ["cjs-pkg", "cjs-react", "cjs-react/jsx-dev-runtime", "cjs-esmodule-pkg"] }, oxc: { jsx: { runtime: "automatic", importSource: "cjs-react" } } }),
  plugin: () => ({
    plugins: [
      { name: "t:token", enforce: "pre", transform: (code, id) => (id.includes("plugin-transform") ? { code: code.replaceAll("PLUGIN_TOKEN", "('from plugin' as string)"), map: null } : undefined) },
      { name: "t:custom", load: (id) => (id.endsWith(".custom") ? `export default ${JSON.stringify(fs.readFileSync(id, "utf8"))}` : undefined) },
      { name: "t:virtual", resolveId: (id) => (id === "virtual:thing" ? "\0virtual:thing" : undefined), load: (id) => (id === "\0virtual:thing" ? "export default 'virtual'" : undefined) },
    ],
  }),
};

// Two servers that do no work, to show how much of the suite needs a real one.
const DUMMIES = {
  null: () => (req, res) => res.end(),
  static: (root) => (req, res) => {
    const file = path.join(root, decodeURIComponent(req.url.split("?")[0]));
    if (!fs.existsSync(file)) return res.writeHead(404).end();
    res.setHeader("content-type", /\.css$/.test(file) && /css/.test(req.headers.accept) ? "text/css" : "text/javascript");
    res.end(fs.readFileSync(file));
  },
};

async function start(config, root) {
  if (DUMMIES[target]) {
    const httpServer = http.createServer(DUMMIES[target](root));
    await new Promise((ok) => httpServer.listen(0, "127.0.0.1", ok));
    return { httpServer };
  }
  const { createServer } = await import(pathToFileURL(entry).href);
  const server = await createServer({
    root,
    configFile: false,
    logLevel: "silent",
    clearScreen: false,
    server: { host: "127.0.0.1", port: 0, watch: null },
    ...(!discover && { optimizeDeps: { noDiscovery: true, include: [] } }),
    ...CONFIGS[config](root),
  });
  await server.listen();
  return server;
}

const servers = {};
const origins = {};
const errors = {};
await Promise.all(
  Object.entries(roots).map(async ([config, root]) => {
    try {
      servers[config] = await start(config, root);
      origins[config] = `http://127.0.0.1:${servers[config].httpServer.address().port}`;
    } catch (e) {
      errors[config] = `createServer failed: ${String(e?.message ?? e).split("\n")[0]}`;
    }
  }),
);

process.on("message", async ({ id, via, config, url }) => {
  try {
    const server = servers[config];
    if (!server) throw new Error(errors[config]);
    if (via === "ssrLoad") process.send({ id, value: serialize({ ...(await server.ssrLoadModule(url)) }, { root: roots[config], origin: origins[config] }).text });
    else process.send({ id, value: (await server.transformRequest(url, via === "ssrTransform" ? { ssr: true } : undefined))?.code ?? null });
  } catch (e) {
    process.send({ id, error: String(e?.message ?? e).split("\n")[0] });
  }
});
process.on("disconnect", () => process.exit(0));
process.send({ ready: true, origins, errors });
