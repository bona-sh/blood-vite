// Loaded into every Node process the blood-vite command starts (see checks.mjs). Real Vite is
// installed beside blood-vite and plugins import it, so it stays importable, but serving with
// it would make this suite test Vite against itself.
import { registerHooks } from "node:module";

const INDEX = /\/node_modules\/vite\/dist\/node\/index\.js$/;
const COMMAND = /\/node_modules\/vite\/(bin\/vite|dist\/node\/cli)\.js$/;

registerHooks({
  resolve(specifier, context, next) {
    const found = next(specifier, context);
    if (COMMAND.test(found.url)) throw new Error("blood-vite started real Vite's command");
    const parent = context.parentURL || "";
    if (!INDEX.test(found.url) || parent.startsWith("data:") || parent.includes("/node_modules/vite/dist/") || context.conditions.includes("require")) return found;
    const source = `export * from ${JSON.stringify(found.url)};
export async function createServer() { throw new Error("blood-vite asked real Vite for a dev server"); }`;
    return { url: `data:text/javascript,${encodeURIComponent(source)}`, format: "module", shortCircuit: true };
  },
});
