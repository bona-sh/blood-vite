import styles, { title } from "./feat/a.module.css";
import data, { name } from "./feat/data.json";
import dataUrl from "./feat/data.json?url";
import text from "./feat/small.svg?raw";
import url from "./feat/small.svg?url";
import inlined from "./feat/small.svg?inline";
import css from "./feat/linked.css?inline";
import cssUrl from "./feat/linked.css?url";
import icon from "/favicon.svg";
import index from "./feat/dir";
import { shared } from "../../outside/shared";
import Named from "./feat/worker?worker";
import type { Only } from "./feat/lazy";

enum Level { Low, High = "high" }
const env = import.meta.env.VITE_TITLE;
const all = import.meta.env;
const pages = import.meta.glob("./feat/pages/*.ts");
const eager = import.meta.glob("./feat/pages/*.ts", { eager: true, import: "page" });
const image = new URL("./feat/small.svg", import.meta.url).href;
const worker = new Worker(new URL("./feat/worker.ts", import.meta.url), { type: "module" });
const lazy = () => import("./feat/lazy");
const some = (which: string) => import(`./feat/pages/${which}.ts`);
const value = { a: 1 } satisfies Partial<Only>;

console.log(styles, title, data, name, dataUrl, text, url, inlined, css, cssUrl, icon, index, shared, Named, Level.Low, env, all, pages, eager, image, worker, lazy, some, value);
