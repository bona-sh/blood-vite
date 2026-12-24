// The server gives itself to Node while a browser has a page of it open.
//
//   node native/fixtures/handover.mjs [<a vanilla-ts project with blood-vite as vite> [<the server>]]
//
// Without a project it is the template with the packed blood-vite, as in test/templates.
//
// Something that the native engine does not have is put into the project after the first load. The
// next load has to end, without a hand on it, in a page that Vite made: same port, same process.
import { spawn, execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { dependencies } from "../../test/package.mjs";
import { launchBrowser, prepare } from "../../test/templates/projects.mjs";

const [given, server = "node_modules/.bin/vite"] = process.argv.slice(2).map((p) => path.resolve(p));
const source = given ?? (await prepare("vanilla-ts", dependencies())).blood;
const PORT = 5394;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const mark = "\ndocument.querySelector('h1')!.textContent = 'MARK ' + m\n";
const importing = (file) => (s) => `import { m } from '${file}'\n${s}${mark}`;
const cases = {
  "a JSON file": { "src/m.json": () => '{"m":"1"}', "src/main.ts": importing("./m.json") },
  "a CSS module": { "src/m.module.css": () => ".m{color:red}", "src/main.ts": importing("./m.module.css") },
  "the page itself": { "index.html": (s) => s.replace("</body>", '<img srcset="/favicon.svg 1x"><i>MARK</i></body>') },
  "a PostCSS config": { "src/m.ts": () => "export const m = 1", "src/main.ts": importing("./m"), "postcss.config.mjs": () => "export default { plugins: [] }" },
  // Vite's own errors, because the packages for them are not installed
  "a Sass file": { "src/m.scss": () => "$a: red; b { color: $a }", "src/main.ts": (s) => `import './m.scss'\n${s}` },
  "a Vue file": { "src/m.vue": () => "<script setup>\nimport { ref } from 'vue'\nconst a = ref(`1`)\n</script>\n\n<template><b>{{ a }}</b></template>\n", "src/main.ts": (s) => `import './m.vue'\n${s}` },
};
const errors = { "a Sass file": 'Preprocessor dependency "sass', "a Vue file": "Install @vitejs/plugin-vue" };

const browser = await launchBrowser();
let failed = 0;
for (const [name, files] of Object.entries(cases)) {
  const app = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "blood-vite-handover-")));
  fs.cpSync(source, app, { recursive: true, verbatimSymlinks: true, mode: fs.constants.COPYFILE_FICLONE });
  const env = { ...process.env, PATH: `${path.dirname(process.execPath)}${path.delimiter}${process.env.PATH}`, NO_COLOR: "1" };
  delete env.BLOOD_VITE_ENGINE;
  const child = spawn(path.resolve(app, server), ["--port", `${PORT}`, "--strictPort"], { cwd: app, env, stdio: ["ignore", "pipe", "pipe"] });
  let out = "";
  child.stdout.on("data", (d) => (out += d));
  child.stderr.on("data", (d) => (out += d));
  const ended = new Promise((r) => child.on("exit", r));
  const program = () => execFileSync("ps", ["-o", "comm=", "-p", `${child.pid}`]).toString().trim().split("/").pop();
  const wrong = [];
  const context = await browser.newContext();
  try {
    for (let i = 0; !out.includes("ready in") && i < 100; i++) await sleep(100);
    const page = await context.newPage();
    await page.goto(`http://localhost:${PORT}/`);
    await page.waitForSelector("#counter");
    if (program() === "node") wrong.push("Node had it from the start");
    for (const [file, change] of Object.entries(files)) {
      const full = path.join(app, file);
      fs.writeFileSync(full, change(fs.existsSync(full) ? fs.readFileSync(full, "utf8") : ""));
    }
    page.reload().catch(() => {});
    await page.waitForFunction((error) => (error
      ? document.querySelector("vite-error-overlay")?.shadowRoot.querySelector(".message").textContent.includes(error)
      : document.body?.innerText.includes("MARK")), errors[name], { timeout: 20000 });
    if (program() !== "node") wrong.push("it is not Node that runs");
    if (!out.includes("[blood-vite] Node takes over")) wrong.push("no reason was printed");
  } catch (error) {
    wrong.push(error.message.split("\n")[0]);
  }
  await context.close();
  child.kill();
  await ended;
  fs.rmSync(app, { recursive: true, force: true });
  if (wrong.length) failed++;
  console.log(`${wrong.length ? "FAIL" : "ok  "} ${name}${wrong.length ? `: ${wrong.join("; ")}\n${out}` : ""}`);
}
await browser.close();
process.exit(failed ? 1 : 0);
