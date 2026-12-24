#!/usr/bin/env node
// Projects that are more than one folder with a template in it: workspaces of npm and pnpm, Tailwind
// as a plugin and by PostCSS, a config in JavaScript, a config made from .env files, a config that
// breaks while the server runs. The same edits are made to a copy with Vite and to one with the
// packed blood-vite, with the page open in Chromium. After each edit both have to show the same page,
// have loaded it as many times, and have said the same in the terminal, and the side has to be the
// one that is expected: the native program, or Node for the given reason.
//
//   node test/projects.test.mjs           all
//   node test/projects.test.mjs WORD      only the projects with this word in their name
//
// The projects are installed once per build of the package, in .conformance/projects.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { setup } from "./conformance/setup.mjs";
import { startCommand } from "./native.mjs";
import { dependencies, hasNative, NATIVE_PACKAGE, packageDir, repoRoot } from "./package.mjs";
import { launchBrowser, VITE_VERSION } from "./templates/projects.mjs";

const [only = ""] = process.argv.slice(2);
const cache = path.join(repoRoot, ".conformance/projects");
const { packageManager } = JSON.parse(fs.readFileSync(path.join(setup(), "package.json"), "utf8"));

const json = (value) => JSON.stringify(value, null, 2);
const REACT = { react: "19.3.1", "react-dom": "19.3.1" };
const PLUGIN = { "@vitejs/plugin-react": "6.4.0" };
const CONFIG = (more = "") => `import { defineConfig } from 'vite'\nimport react from '@vitejs/plugin-react'\n\nexport default defineConfig({ plugins: [react()]${more} })\n`;
const HTML = (entry) => `<!doctype html>\n<html><body><div id="root"></div><script type="module" src="${entry}"></script></body></html>\n`;
const MAIN = "import { createRoot } from 'react-dom/client'\nimport App from './App'\ncreateRoot(document.getElementById('root')!).render(<App />)\n";

const workspace = (own) => ({
  "package.json": json({ name: "all", private: true, ...own }),
  "tsconfig.base.json": json({ compilerOptions: { jsx: "react-jsx", target: "es2023", useDefineForClassFields: true } }),
  "packages/ui/package.json": json({ name: "@all/ui", version: "0.0.0", type: "module", main: "src/index.tsx", exports: { ".": "./src/index.tsx", "./ui.css": "./src/ui.css" }, peerDependencies: { react: "*" } }),
  "packages/ui/tsconfig.json": json({ extends: "../../tsconfig.base.json" }),
  "packages/ui/src/index.tsx": "export { Button } from './Button'\nexport { add } from './add'\n",
  "packages/ui/src/Button.tsx": "import { useState } from 'react'\nexport function Button() {\n  const [n, set] = useState(0)\n  return <button onClick={() => set(n + 1)}>ui {n}</button>\n}\n",
  "packages/ui/src/add.ts": "export const add = (a: number, b: number) => a + b\n",
  "packages/ui/src/ui.css": "button { color: rgb(1, 2, 3) }\n",
  "apps/web/package.json": json({ name: "web", private: true, type: "module", dependencies: { "@all/ui": own.workspaces ? "*" : "workspace:*", ...REACT }, devDependencies: { ...PLUGIN, vite: "" } }),
  "apps/web/tsconfig.json": json({ extends: "../../tsconfig.base.json" }),
  "apps/web/vite.config.ts": CONFIG(),
  "apps/web/index.html": HTML("/src/main.tsx"),
  "apps/web/src/main.tsx": MAIN,
  "apps/web/src/App.tsx": "import { Button, add } from '@all/ui'\nimport '@all/ui/ui.css'\nexport default function App() { return <><h1>one {add(1, 2)}</h1><Button /></> }\n",
});
const edit = (file, from, to) => ({ file, change: (s) => { if (!s.includes(from)) throw new Error(`${file} has no ${from}`); return s.replace(from, to); } });
const click = { click: "button" };
const WORKSPACE_STEPS = {
  "a click": click,
  "a component of the app": edit("apps/web/src/App.tsx", "one", "two"),
  "a component of the package": edit("packages/ui/src/Button.tsx", "ui {n}", "UI {n}"),
  "a function of the package": edit("packages/ui/src/add.ts", "a + b", "a * b * 10"),
  "a style of the package": edit("packages/ui/src/ui.css", "1, 2, 3", "4, 5, 6"),
};
const single = (dependencies, files) => ({ "package.json": json({ name: "app", private: true, type: "module", dependencies, devDependencies: { vite: "" } }), ...files });

// name: { manager, cwd, files, engine, steps }. `engine` is "native" or the reason why it is Node.
const PROJECTS = {
  "a pnpm workspace": { manager: "pnpm", cwd: "apps/web", files: { ...workspace({}), "pnpm-workspace.yaml": "packages:\n  - apps/*\n  - packages/*\n" }, engine: "native", steps: WORKSPACE_STEPS },
  "an npm workspace": { manager: "npm", cwd: "apps/web", files: workspace({ workspaces: ["apps/*", "packages/*"] }), engine: "native", steps: WORKSPACE_STEPS },
  "a workspace with a PostCSS config at its top": {
    manager: "npm", cwd: "apps/web", engine: /^PostCSS \(\.\.\/\.\.\/postcss\.config\.mjs\)$/, steps: WORKSPACE_STEPS,
    files: { ...workspace({ workspaces: ["apps/*", "packages/*"] }), "postcss.config.mjs": "export default { plugins: [{ postcssPlugin: 'x', Once(root) { root.walkDecls('color', (d) => { d.value = d.value.replace('2', '20') }) } }] }\n" },
  },
  "Tailwind as a plugin": {
    manager: "npm", engine: "native", cssWorker: true,
    files: single({ ...REACT, ...PLUGIN, tailwindcss: "4.3.5", "@tailwindcss/vite": "4.3.5" }, {
      "vite.config.ts": CONFIG().replace("\n\n", "\nimport tailwindcss from '@tailwindcss/vite'\n\n").replace("react()", "react(), tailwindcss()"),
      "index.html": HTML("/src/main.tsx"), "src/main.tsx": `import './index.css'\n${MAIN}`, "src/index.css": '@import "tailwindcss";\n',
      "src/App.tsx": "export default function App() { return <h1 className=\"text-red-500\">one</h1> }\n",
    }),
    steps: { "a class": edit("src/App.tsx", "text-red-500", "text-blue-500 p-4") },
  },
  "Tailwind by PostCSS": {
    manager: "pnpm", engine: /^PostCSS \(postcss\.config\.mjs\)$/,
    files: single({ ...REACT, ...PLUGIN, tailwindcss: "4.3.5", "@tailwindcss/postcss": "4.3.5" }, {
      "vite.config.ts": CONFIG(), "postcss.config.mjs": "export default { plugins: { '@tailwindcss/postcss': {} } }\n",
      "index.html": HTML("/src/main.tsx"), "src/main.tsx": `import './index.css'\n${MAIN}`, "src/index.css": '@import "tailwindcss";\n',
      "src/App.tsx": "export default function App() { return <h1 className=\"text-red-500\">one</h1> }\n",
    }),
    steps: { "a class": edit("src/App.tsx", "text-red-500", "text-blue-500 p-4") },
  },
  "JavaScript with a config that changes": {
    manager: "npm", engine: "native",
    files: single({ ...REACT, ...PLUGIN }, {
      "vite.config.js": "import path from 'node:path'\nimport { fileURLToPath } from 'node:url'\nimport { defineConfig } from 'vite'\nimport react from '@vitejs/plugin-react'\n\nconst here = path.dirname(fileURLToPath(import.meta.url))\n\nexport default defineConfig({\n  plugins: [react()],\n  resolve: { alias: { '@': path.resolve(here, 'src') } },\n  define: { __WHAT__: JSON.stringify('one') },\n})\n",
      "index.html": HTML("/src/main.jsx"), "src/main.jsx": MAIN.replace("!", ""), "src/App.jsx": "import { name } from '@/name'\nimport './App.css'\nexport default function App() { return <h1 title={__WHAT__}>{name}</h1> }\n",
      "src/name.js": "export const name = 'app'\n", "src/App.css": "h1 { color: rgb(9, 9, 9) }\n",
    }),
    steps: {
      "a component": edit("src/App.jsx", "{name}", "{name}!"),
      "a value in the config": edit("vite.config.js", "'one'", "'two'"),
      "a config with a syntax error": { ...edit("vite.config.js", "define: {", "define: {{"), broken: true },
      "a component while the config is broken": edit("src/App.jsx", "!", "?"),
      "a config that throws": { file: "vite.config.js", change: (s) => `${s.replace("define: {{", "define: {")}throw new Error('no config today')\n`, broken: true },
      "the config repaired": { file: "vite.config.js", change: (s) => s.replace(/throw .*\n/, "").replace("'two'", "'three'") },
      "a component after that": edit("src/App.jsx", "?", "."),
    },
  },
  "a config from .env files": {
    manager: "npm", engine: "native",
    files: single({ ...REACT, ...PLUGIN }, {
      "vite.config.ts": "import { defineConfig, loadEnv } from 'vite'\nimport react from '@vitejs/plugin-react'\n\nexport default defineConfig(({ mode, command }) => {\n  const env = loadEnv(mode, process.cwd(), '')\n  return {\n    plugins: [react()],\n    base: command === 'build' ? '/app/' : '/',\n    define: { __TITLE__: JSON.stringify(env.APP_TITLE ?? 'none') },\n  }\n})\n",
      ".env": "APP_TITLE=one\nVITE_A=a\n", ".env.development": "VITE_A=dev-${APP_TITLE}\n",
      "index.html": HTML("/src/main.tsx").replace("<body>", "<body title=\"%VITE_A%\">"), "src/main.tsx": MAIN,
      "src/App.tsx": "export default function App() { return <h1>{__TITLE__} {import.meta.env.VITE_A} {import.meta.env.MODE} {String(import.meta.env.APP_TITLE)}</h1> }\n",
    }),
    steps: {
      "a value in .env": edit(".env", "one", "two"),
      "a new .env.local": { file: ".env.local", change: () => "VITE_A=local\n" },
      "a component": edit("src/App.tsx", "<h1>", "<h1 id='x'>"),
    },
  },
  "a CSS module in a package of the workspace": {
    manager: "pnpm", cwd: "apps/web", engine: "native", steps: { "a component of the package": WORKSPACE_STEPS["a component of the package"] },
    files: {
      ...workspace({}), "pnpm-workspace.yaml": "packages:\n  - apps/*\n  - packages/*\n", "packages/ui/src/Button.module.css": ".b { color: rgb(7, 7, 7) }\n",
      "packages/ui/src/Button.tsx": "import styles from './Button.module.css'\nexport function Button() { const n = 1; return <button className={styles.b}>ui {n}</button> }\n",
    },
  },
};

// ---------------------------------------------------------------- the projects

const PLATFORMS = Object.keys(JSON.parse(fs.readFileSync(path.join(packageDir, "package.json"), "utf8")).optionalDependencies).filter((n) => n.startsWith("blood-vite-"));
const versions = { vite: { vite: VITE_VERSION }, blood: dependencies() };

function install(name, { manager, cwd = ".", files }, side) {
  const text = Object.fromEntries(Object.entries(files).map(([f, s]) => {
    if (f !== path.join(cwd, "package.json")) return [f, s];
    const p = JSON.parse(s);
    delete p.devDependencies.vite;
    Object.assign(p.devDependencies, versions[side]);
    return [f, json(p)];
  }));
  // The version of the platform package that blood-vite asks for may not be published yet.
  if (manager === "pnpm" && side === "blood" && hasNative) text["pnpm-workspace.yaml"] = `${text["pnpm-workspace.yaml"] ?? ""}overrides:\n${PLATFORMS.map((n) => `  ${n}: "${n === NATIVE_PACKAGE ? versions.blood[n] : "-"}"\n`).join("")}`;
  const key = createHash("sha256").update(JSON.stringify([manager, text])).digest("hex").slice(0, 12);
  const top = path.join(cache, `${name.replace(/\W+/g, "-").toLowerCase()}-${side}`);
  const stamp = path.join(top, ".installed");
  const fresh = !fs.existsSync(stamp) || fs.readFileSync(stamp, "utf8") !== key;
  if (fresh) fs.rmSync(top, { recursive: true, force: true });
  for (const [f, s] of Object.entries(text)) {
    fs.mkdirSync(path.dirname(path.join(top, f)), { recursive: true });
    fs.writeFileSync(path.join(top, f), s);
  }
  const root = path.join(top, cwd);
  if (fresh) {
    if (manager === "npm") execFileSync("npm", ["install", "--no-audit", "--no-fund", "--loglevel=error"], { cwd: top, stdio: ["ignore", "ignore", "inherit"] });
    else execFileSync("npx", ["--yes", packageManager.split("+")[0], "install", "--no-frozen-lockfile", "--ignore-scripts", `--store-dir=${path.join(cache, "pnpm-store")}`], { cwd: top, stdio: ["ignore", "ignore", "inherit"] });
    // The first start puts the native program in the place of the script.
    execFileSync(commandOf(root, top), ["--version"], { cwd: root });
    fs.writeFileSync(stamp, key);
  }
  fs.rmSync(path.join(root, ".env.local"), { force: true });
  for (const dir of [root, top]) fs.rmSync(path.join(dir, "node_modules/.vite"), { recursive: true, force: true });
  return { top: fs.realpathSync(top), root: fs.realpathSync(root), command: commandOf(root, top) };
}
const commandOf = (...dirs) => dirs.map((d) => path.join(d, "node_modules/.bin/vite")).find((f) => fs.existsSync(f));

/** Where the native program of the installed package is. */
function nativeOf(command) {
  const real = fs.realpathSync(command);
  let dir = real;
  // A shell script of pnpm names no link, so the package is looked up from its folder.
  while (!fs.existsSync(path.join(dir, "node_modules/vite"))) dir = path.dirname(dir);
  const vite = fs.realpathSync(path.join(dir, "node_modules/vite"));
  return [path.join(vite, "node_modules"), path.dirname(vite), path.join(dir, "node_modules")].map((d) => path.join(d, NATIVE_PACKAGE, "bin/blood-vite")).find((f) => fs.existsSync(f));
}

// ---------------------------------------------------------------- what happens in one

const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));
const browser = await launchBrowser();

/** The state of the page and the terminal, once neither has changed for longer than the page waits to look for a server that restarts. */
async function settled(look) {
  let before = JSON.stringify(await look());
  for (let same = 0, i = 0; same < 13 && i < 200; i++) {
    await sleep(100);
    const now = JSON.stringify(await look());
    same = now === before ? same + 1 : 0;
    before = now;
  }
  return JSON.parse(before);
}

async function play(name, spec, side) {
  const { top, root, command } = install(name, spec, side);
  let output = "";
  const server = await startCommand(command, root, { args: ["--port", side === "vite" ? "5410" : "5411", "--strictPort"], native: side === "blood" ? nativeOf(command) : undefined, onOutput: (text) => { output += text; } });
  const page = await browser.newPage();
  let loads = 0;
  const errors = [];
  page.on("load", () => loads++);
  page.on("pageerror", (e) => errors.push(e.message));
  // What both have to say, without what differs by its nature: the banner, colours, times, names of the package.
  const said = () => output.split("\n").map((l) => l.trim().replace(/^\d+:\d\d:\d\d [AP]M /, "").replace(/\?[tv]=\w+/g, ""))
    .filter((l) => /^\[vite\] (\(client\) )?(hmr|page reload|.* changed, restarting|\.env|server restart)|failed to load config|no config today/.test(l)).map((l) => l.replaceAll(top, "<top>"));
  const look = async () => ({
    page: await page.evaluate(() => {
      const h = document.querySelector("h1");
      const b = document.querySelector("button");
      return { html: document.querySelector("#root")?.innerHTML.replace(/class="_([a-zA-Z0-9-]+)_[A-Za-z0-9_-]+"/g, 'class="_$1_<hash>"'), title: document.body.title, overlay: !!document.querySelector("vite-error-overlay"), h1: h && getComputedStyle(h).color, padding: h && getComputedStyle(h).padding, button: b && getComputedStyle(b).color };
    }).catch(() => "loading"),
    loads, errors, said: said(),
  });
  const states = {};
  try {
    await page.goto(server.url);
    await page.waitForSelector("h1", { timeout: 15_000 });
    states["the first load"] = await settled(look);
    for (const [step, { file, change, click: selector }] of Object.entries(spec.steps)) {
      if (selector) await page.click(selector);
      else {
        const at = path.join(top, file);
        const before = fs.existsSync(at) ? fs.readFileSync(at, "utf8") : "";
        fs.writeFileSync(at, change(before));
      }
      await sleep(400);
      states[step] = await settled(look);
      // Each step on its own: what was said, and how often the page was loaded in it
      states[step].said = states[step].said.slice(Object.values(states).slice(0, -1).reduce((n, s) => n + s.said.length, 0));
    }
    return { states, who: side === "blood" ? server.who({ allowCssWorker: !!spec.cssWorker }) : null, output };
  } finally {
    await page.close();
    await server.stop();
  }
}

let failed = 0;
let steps = 0;
const chosen = Object.entries(PROJECTS).filter(([name]) => name.includes(only));
if (!chosen.length) throw new Error(`no project has "${only}" in its name`);
fs.mkdirSync(cache, { recursive: true });
try {
  for (const [name, spec] of chosen) {
    const wrong = [];
    try {
      const vite = await play(name, spec, "vite");
      const ours = await play(name, spec, "blood");
      // An edit that Vite did nothing with proves nothing.
      let last;
      for (const [step, state] of Object.entries(vite.states)) {
        if (last && JSON.stringify(state) === JSON.stringify({ ...last, said: [] })) wrong.push(`${step}: nothing happened in Vite`);
        last = state;
        steps++;
        for (const key of Object.keys(state)) {
          const [a, b] = [state[key], ours.states[step]?.[key]].map((v) => JSON.stringify(v));
          if (a !== b) wrong.push(`${step}: ${key}\n           Vite ${a}\n           ours ${b}`);
        }
      }
      const { who } = ours;
      if (who.wrong) wrong.push(who.wrong);
      const native = spec.engine === "native" && hasNative;
      if (native && who.node !== null) wrong.push(`went to Node because of ${who.node}`);
      if (!native && hasNative && !(spec.engine.test(who.node ?? "") && who.fromTheStart)) wrong.push(`expected Node from the start because of ${spec.engine}, got ${who.node}`);
      console.log(`${wrong.length ? "FAIL" : "ok  "} ${name}: ${Object.keys(vite.states).length} states, ${who.node ? `Node because of ${who.node}` : "native"}`);
      if (wrong.length && process.env.SHOW) console.log(vite.output, "\n--------\n", ours.output);
    } catch (error) {
      wrong.push(error.stack);
      console.log(`FAIL ${name}`);
    }
    if (wrong.length) { failed++; for (const w of wrong) console.log(`         ${w}`); }
  }
} finally { await browser.close(); }
console.log(`${chosen.length - failed} of ${chosen.length} projects do the same as with Vite, in ${steps} states.`);
process.exit(failed ? 1 : 0);
