export interface Alias {
  find: string | RegExp;
  replacement: string;
}

export interface CorsOptions {
  origin?: boolean | string | RegExp | Array<string | RegExp>;
  methods?: string;
  allowedHeaders?: string;
  credentials?: boolean;
}

export interface WorkerVfs {
  read(path: string): Uint8Array | ArrayBuffer | string | null | Promise<Uint8Array | ArrayBuffer | string | null>;
  exists?(path: string): boolean | Promise<boolean>;
}

export interface WorkerDevServerOptions {
  wasm: WebAssembly.Module | ArrayBuffer | Uint8Array;
  files: Map<string, string | Uint8Array> | Record<string, string | Uint8Array> | WorkerVfs;
  base?: string;
  mode?: string;
  publicDir?: string | false;
  env?: Record<string, string>;
  define?: Record<string, unknown>;
  alias?: Record<string, string> | Alias[];
  cdnUrl?: string | null;
  cors?: boolean | CorsOptions;
  fsDeny?: string[];
  cacheLimit?: number;
  timingHeader?: boolean;
}

export interface WorkerDevServer {
  fetch(request: Request): Promise<Response>;
  invalidate(urlPath?: string): void;
  clearCache(): void;
  wsToken: string;
  hmrUpdatePayload(urlPath: string, timestamp?: number): string;
}

export declare const DEFAULT_WORKER_FS_DENY: string[];
export declare function initBloodCore(wasmModuleOrBytes: WebAssembly.Module | ArrayBuffer | Uint8Array): Record<string, (...args: any[]) => any>;
export declare function createWorkerDevServer(options: WorkerDevServerOptions): WorkerDevServer;
