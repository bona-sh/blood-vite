// createServer() of real Vite, with everything taken out of its config that is JavaScript: plugins
// and functions. What still works then needs no JavaScript of the user. For playgrounds.mjs.
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

// The query gets past hooks.mjs, which would hand out the module that calls this one.
const load = () => import(`${pathToFileURL(path.join(fs.realpathSync(process.env.CONFORMANCE_VITE_DIR), "dist/node/index.js")).href}?own`);
const note = (event) => fs.appendFileSync(process.env.JSON_CONFIG_LOG, JSON.stringify({ spec: globalThis.__vitest_worker__?.filepath, ...event }) + "\n");
// What the suite itself puts into every config, see loadConfig() in vitestSetupUtils.ts.
const OF_THE_SUITE = new Set(["vite-plugin-throw-html-parse-error"]);
const TOOLS = /\.(scss|sass|less|styl|stylus|pug|vue|svelte)(?:$|\?)/;

export function withoutCode(value, at, found) {
  if (typeof value === "function") { found.push(at); return undefined; }
  if (value instanceof RegExp) { found.push(`${at} (RegExp, kept)`); return value; }
  if (Array.isArray(value)) return value.map((v, i) => withoutCode(v, `${at}[${i}]`, found)).filter((v) => v !== undefined);
  if (value && typeof value === "object") {
    if (![Object.prototype, null].includes(Object.getPrototypeOf(value))) { found.push(`${at} (${value.constructor?.name})`); return undefined; }
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, withoutCode(v, at ? `${at}.${k}` : k, found)]).filter(([k, v]) => v !== undefined || value[k] === undefined));
  }
  return value;
}

// Every property a spec reads from the server, to know which need a server in the same process.
function watched(object, at, reads) {
  return new Proxy(object, {
    get(target, key) {
      const value = Reflect.get(target, key, target);
      if (typeof key !== "string" || key === "then") return value;
      const name = at ? `${at}.${key}` : key;
      reads.add(name);
      if (["config", "environments", "environments.client"].includes(name)) return watched(value, name, reads);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

export async function createServer(inline = {}) {
  const vite = await load();
  let config = inline;
  if (inline.configFile !== false) {
    const loaded = await vite.loadConfigFromFile({ command: "serve", mode: inline.mode ?? "development" }, inline.configFile, inline.root);
    config = vite.mergeConfig(loaded?.config ?? {}, inline);
  }
  const removed = [];
  const { plugins = [], customLogger, ...rest } = config;
  const all = (await Promise.all([plugins].flat(20))).flat(20).filter(Boolean);
  const own = all.filter((p) => !OF_THE_SUITE.has(p.name));
  // Vite's own: a connect server, an http server, a logger. They come from the spec, not from the project.
  const { middlewareMode, ws } = rest.server ?? {};
  const json = withoutCode({ ...rest, server: { ...rest.server, middlewareMode: undefined, ws: undefined } }, "", removed);
  const server = await vite.createServer({
    ...json,
    server: { ...json.server, ...(middlewareMode !== undefined && { middlewareMode }), ...(ws !== undefined && { ws }) },
    configFile: false,
    customLogger,
    plugins: all.filter((p) => OF_THE_SUITE.has(p.name)),
  });
  // At once, because a restart replaces close() below.
  note({ event: "made", plugins: own.map((p) => ({ name: p.name, apply: typeof p.apply === "function" ? "function" : p.apply })), removed, middlewareMode: !!middlewareMode });
  const reads = new Set();
  const { close } = server;
  let closed = false;
  server.close = async () => {
    if (!closed) {
      closed = true;
      const ids = Object.values(server.environments).flatMap((e) => [...e.moduleGraph.fileToModulesMap.keys()]);
      let postcss = config.css?.postcss ? "css.postcss" : undefined;
      for (let dir = server.config.root; !postcss && dir !== path.dirname(dir); dir = path.dirname(dir)) {
        if (fs.readdirSync(dir).some((f) => /^(postcss\.config\.|\.postcssrc)/.test(f))) postcss = "a PostCSS config";
      }
      note({
        event: "closed",
        reads: [...reads].sort(),
        tools: [...new Set([...ids.map((id) => id.match(TOOLS)?.[1]).filter(Boolean), ...(postcss ? [postcss] : [])])],
        ssr: !!middlewareMode || server.environments.ssr?.moduleGraph.idToModuleMap.size > 0,
      });
    }
    return close.call(server);
  };
  return watched(server, "", reads);
}
