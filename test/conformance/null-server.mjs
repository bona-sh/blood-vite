// A dev server with the right shape that never answers anything useful. A test that passes
// against this does not tell us whether a real dev server works, so run.mjs does not count it.
import { EventEmitter } from "node:events";
import http from "node:http";
import { resolveConfig } from "vite";

const nothing = () => {};
const notFound = (_req, res) => {
  res.statusCode = 404;
  res.end();
};

export async function createServer(inlineConfig = {}) {
  const config = await resolveConfig(inlineConfig, "serve");
  const httpServer = config.server.middlewareMode ? null : http.createServer(notFound);
  const events = Object.assign(new EventEmitter(), { send: nothing, close: nothing, add: nothing, listen: nothing });
  const environment = { config, hot: events, pluginContainer: {}, moduleGraph: new Map(), transformRequest: async () => null, fetchModule: nothing, runner: { import: async () => ({}), close: nothing } };
  const server = {
    config,
    httpServer,
    middlewares: Object.assign(notFound, { use: nothing }),
    watcher: events,
    ws: events,
    hot: events,
    moduleGraph: new Map(),
    environments: { client: environment, ssr: environment },
    resolvedUrls: null,
    transformRequest: async () => null,
    transformIndexHtml: async (_url, html) => html,
    ssrLoadModule: async () => ({}),
    ssrFixStacktrace: nothing,
    waitForRequestsIdle: async () => {},
    restart: async () => {},
    printUrls: nothing,
    async listen() {
      await new Promise((ok, fail) => httpServer.once("error", fail).listen(0, "localhost", ok));
      server.resolvedUrls = { local: [`http://localhost:${httpServer.address().port}/`], network: [] };
      return server;
    },
    async close() {
      if (!httpServer?.listening) return;
      httpServer.closeAllConnections();
      await new Promise((ok) => httpServer.close(ok));
    },
  };
  return server;
}
