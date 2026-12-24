#!/usr/bin/env node
// Runs the `build` project of Vite's playground suite with blood-vite: every playground is built
// with it, served by its preview command or as it is, and checked in a browser. All must pass.
//
//   node test/conformance/build.mjs [playground...]
//
// A run counts only when every spec that passed something had the package under test do the work,
// and no other Vite was there. It says nothing about Blood: a build uses no module that is in
// Blood so far, only the few specs that also start a dev server do.
// Exits 1 when a test fails and 2 when the run itself proves nothing.
import { checkoutWithOurs, PACKAGE } from "../package.mjs";
import { checkFilters, runPlaygrounds, stop, takeTurn } from "./playgrounds.mjs";
import { setup } from "./setup.mjs";

const filters = process.argv.slice(2);
const checkout = setup();
checkFilters(checkout, filters);
await takeTurn();
const started = Date.now();
const { specs, events, usedBlood } = await runPlaygrounds("build", checkoutWithOurs(checkout), { package: PACKAGE }, filters);

const count = (status) => specs.flatMap((s) => s.tests).filter((t) => t.status === status).length;
const failures = specs.flatMap(({ file, message, tests }) => {
  const failed = tests.filter((t) => t.status === "failed");
  if (!failed.length) return message ? [`${file}: ${message}`] : [];
  return failed.map((t) => `${file} > ${t.fullName}: ${t.failureMessages[0]}`);
});
const worked = new Set(events.map((e) => e.spec));
const commandRan = events.some((e) => e.event === "cli");
const didWork = (file) => worked.has(file) || (commandRan && /^cli(-module)?\//.test(file));
const idle = specs.filter((s) => s.tests.some((t) => t.status === "passed") && !didWork(s.file)).map((s) => s.file);
console.log(`ran the builds in ${((Date.now() - started) / 1000).toFixed(0)} s: ${count("passed")} passed, ${count("failed")} failed, ${specs.length} files.`);
console.log(`${PACKAGE} built in ${new Set(events.filter((e) => e.event === "build").map((e) => e.spec)).size} spec files. ${usedBlood.size} processes used Blood.`);
if (failures.length) {
  console.log(`\n${failures.length} FAILED:\n  ${failures.map((f) => f.split("\n").slice(0, 6).join("\n    ")).join("\n  ")}`);
  process.exit(1);
}
if (!count("passed") || idle.length) stop(`passed without ${PACKAGE} doing anything:\n  ${idle.join("\n  ")}`);
