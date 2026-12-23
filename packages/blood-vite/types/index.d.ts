export declare const version: string;

export interface ConfigEnv {
  command: "serve" | "build";
  mode: string;
  isSsrBuild?: boolean;
  isPreview?: boolean;
}

export interface Alias {
  find: string | RegExp;
  replacement: string;
}

export interface ProxyOptions {
  target: string;
  changeOrigin?: boolean;
  rewrite?: (path: string) => string;
}

export interface CorsOptions {
  origin?: boolean | string | RegExp | Array<string | RegExp>;
  methods?: string;
  allowedHeaders?: string;
  credentials?: boolean;
}

export interface FileSystemServeOptions {
  strict?: boolean;
  allow?: string[];
  deny?: string[];
}

export interface ServerOptions {
  host?: string | boolean;
  port?: number;
  strictPort?: boolean;
  cors?: boolean | CorsOptions;
  headers?: Record<string, string>;
  proxy?: Record<string, string | ProxyOptions>;
  open?: boolean | string;
  hmr?: boolean | Record<string, unknown>;
  allowedHosts?: string[] | true;
  fs?: FileSystemServeOptions;
}

export interface Plugin {
  name: string;
  enforce?: "pre" | "post";
  config?: (config: UserConfig, env: ConfigEnv) => UserConfig | null | void | Promise<UserConfig | null | void>;
  configResolved?: (config: ResolvedConfig) => void | Promise<void>;
  configureServer?: (server: ViteDevServer) => void | (() => void) | Promise<void | (() => void)>;
  resolveId?: (source: string, importer: string | undefined, options?: { ssr?: boolean }) => string | { id: string } | null | void | Promise<string | { id: string } | null | void>;
  load?: (id: string, options?: { ssr?: boolean }) => string | { code: string } | null | void | Promise<string | { code: string } | null | void>;
  transform?: (code: string, id: string, options?: { ssr?: boolean }) => string | { code: string } | null | void | Promise<string | { code: string } | null | void>;
  transformIndexHtml?:
    | ((html: string, ctx: { path: string; filename: string; server?: ViteDevServer }) => string | { html?: string; tags?: Array<{ tag: string; attrs?: Record<string, string | boolean>; children?: string; injectTo?: string }> } | void | Promise<any>)
    | { order?: "pre" | "post"; handler: (html: string, ctx: any) => any };
  handleHotUpdate?: (ctx: { file: string; timestamp: number; modules: ModuleNode[]; server: ViteDevServer; read: () => string }) => void | ModuleNode[] | Promise<void | ModuleNode[]>;
}

export interface UserConfig {
  root?: string;
  base?: string;
  mode?: string;
  publicDir?: string | false;
  cacheDir?: string;
  envDir?: string | false;
  envPrefix?: string | string[];
  define?: Record<string, unknown>;
  plugins?: Array<Plugin | Plugin[] | null | undefined | false>;
  resolve?: {
    alias?: Record<string, string> | Alias[];
    extensions?: string[];
  };
  server?: ServerOptions;
  logLevel?: "info" | "warn" | "error" | "silent";
  configFile?: string | false;
}

export type UserConfigFnObject = (env: ConfigEnv) => UserConfig;
export type UserConfigFnPromise = (env: ConfigEnv) => Promise<UserConfig>;
export type UserConfigExport = UserConfig | Promise<UserConfig> | UserConfigFnObject | UserConfigFnPromise;

export interface ResolvedConfig extends Required<Pick<UserConfig, "root" | "base" | "mode" | "cacheDir" | "envDir" | "envPrefix" | "define" | "logLevel">> {
  configFile: string | undefined;
  command: "serve" | "build";
  publicDir: string | false;
  env: Record<string, unknown>;
  plugins: Plugin[];
  resolve: {
    alias: Alias[];
    extensions: string[];
  };
  server: Required<ServerOptions>;
  logger: Logger;
}

export interface Logger {
  info(msg: string): void;
  warn(msg: string): void;
  warnOnce(msg: string): void;
  error(msg: string): void;
  clearScreen(): void;
  hasErrorLogged(): boolean;
  hasWarned: boolean;
}

export interface ModuleNode {
  url: string;
  id: string | null;
  file: string | null;
  importers: Set<ModuleNode>;
  importedModules: Set<ModuleNode>;
  lastHMRTimestamp: number;
}

export interface ModuleGraph {
  urlToModuleMap: Map<string, ModuleNode>;
  fileToModulesMap: Map<string, Set<ModuleNode>>;
  getModuleByUrl(url: string): ModuleNode | undefined;
  getModuleById(id: string): ModuleNode | undefined;
  getModulesByFile(file: string): Set<ModuleNode> | undefined;
  ensureEntryFromUrl(url: string, file?: string): ModuleNode;
  invalidateModule(mod: ModuleNode): void;
  invalidateAll(): void;
}

export interface WebSocketServer {
  clients: Set<unknown>;
  send(payload: unknown): void;
  on(event: string, cb: (...args: any[]) => void): void;
  off(event: string, cb: (...args: any[]) => void): void;
}

export interface ViteDevServer {
  config: ResolvedConfig;
  middlewares: { use(fn: Function): any };
  httpServer: import("node:net").Server;
  ws: WebSocketServer;
  watcher: { on(event: string, cb: (path: string) => void): any; off(event: string, cb: Function): any; add(paths: string | string[]): any; close(): void };
  moduleGraph: ModuleGraph;
  resolvedUrls: { local: string[]; network: string[] };
  transformRequest(url: string): Promise<{ code: string; map: null }>;
  transformIndexHtml(url: string, html: string): Promise<string>;
  ssrLoadModule(url: string): Promise<Record<string, any>>;
  listen(port?: number): Promise<ViteDevServer>;
  printUrls(): void;
  close(): Promise<void>;
}

export declare function defineConfig(config: UserConfigExport): UserConfigExport;
export declare function mergeConfig<D extends Record<string, any>, O extends Record<string, any>>(defaults: D, overrides: O): D & O;
export declare function loadEnv(mode: string, envDir: string, prefixes?: string | string[]): Record<string, string>;
export declare function normalizePath(id: string): string;
export declare function searchForWorkspaceRoot(current: string, root?: string): string;
export declare function createLogger(level?: "info" | "warn" | "error" | "silent"): Logger;
export declare function resolveConfig(inlineConfig?: UserConfig, command?: "serve" | "build", defaultMode?: string): Promise<ResolvedConfig>;
export declare function createServer(inlineConfig?: UserConfig): Promise<ViteDevServer>;
export declare function startWasmDevServer(options?: { root?: string; port?: number; host?: string; silent?: boolean; configFile?: string | false }): Promise<{ server: import("node:net").Server; viteServer: ViteDevServer; port: number; close: () => Promise<void> }>;
