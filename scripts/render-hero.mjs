#!/usr/bin/env node
// Renders transparent light + dark README hero banners (2560x960 @2x)
// directly from bench/results-vs-oj.json using headless Chrome + embedded Archivo font.

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const scriptsDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(scriptsDir, "..");
const assetsDir = path.join(repoRoot, "assets");
fs.mkdirSync(assetsDir, { recursive: true });

const chromePaths = [
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/Applications/Chromium.app/Contents/MacOS/Chromium",
  "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser",
];
const chrome = chromePaths.find((p) => fs.existsSync(p));
if (!chrome) throw new Error("No Chromium/Chrome binary found");

const font = fs.readFileSync(path.join(scriptsDir, "archivo.woff2")).toString("base64");
const bench = JSON.parse(fs.readFileSync(path.join(repoRoot, "bench/results-vs-oj.json"), "utf8"));
const suite1 = bench.suite1 || [];
const viteRow = suite1.find((r) => /vite\s+8/i.test(r.name));
const bloodRow = suite1.find((r) => /blood-vite native.*bg-warm/i.test(r.name));
if (!viteRow || !bloodRow) {
  throw new Error("Expected Vite 8 and Blood-Vite Native rows in bench/results-vs-oj.json");
}

const BLOOD_MS = bloodRow.readyMs;
const VITE_MS = viteRow.readyMs;
const W = 1280;
const H = 480;
const X = 40;
const SCALE_W = W - 2 * X;
const bloodW = (BLOOD_MS / VITE_MS) * SCALE_W; // true linear scale, no artificial floor

const themes = {
  light: { ink: "#1f2328", muted: "#59636e", rule: "#8c959f", blood: "#c8102e" },
  dark: { ink: "#f0f6fc", muted: "#9198a1", rule: "#656c76", blood: "#ff4d5e" },
};

const ticks = Array.from({ length: Math.floor(VITE_MS / 10) + 1 }, (_, i) => i * 10)
  .map((ms) => `<i style="left:${(ms / VITE_MS) * SCALE_W}px"></i>`)
  .join("");

const html = (t) => `<!doctype html><meta charset="utf-8"><style>
@font-face{font-family:Archivo;src:url(data:font/woff2;base64,${font}) format("woff2");font-weight:100 900;font-stretch:62% 125%}
*{box-sizing:border-box;margin:0}
html,body{width:${W}px;height:${H}px;background:transparent;overflow:hidden}
body{position:relative;font-family:Archivo;color:${t.ink};-webkit-font-smoothing:antialiased;font-variant-numeric:tabular-nums}
.abs{position:absolute;white-space:nowrap}
.mark{left:${X}px;top:41px}
.word{left:154px;top:22px;font-size:128px;line-height:1.1;font-weight:800;font-stretch:108%;letter-spacing:-.035em}
.tag{left:${X}px;top:186px;font-size:38px;line-height:1.2;font-weight:500;letter-spacing:-.012em}
.where{left:${X}px;top:240px;font-size:25px;line-height:1.3;color:${t.muted}}
.scale{left:${X}px;top:380px;width:${SCALE_W}px;height:26px}
.line{position:absolute;left:0;right:0;bottom:0;height:2px;background:${t.rule}}
.scale i{position:absolute;bottom:0;width:2px;height:10px;background:${t.rule}}
.end{position:absolute;right:0;bottom:0;width:2px;height:26px;background:${t.rule}}
.blood{position:absolute;left:0;bottom:0;width:${bloodW}px;height:26px;background:${t.blood}}
.lab{top:330px;font-size:30px;line-height:1.2;font-weight:700}
.lab span{font-weight:500;color:${t.muted}}
.note{left:${X}px;top:420px;font-size:21px;color:${t.muted}}
</style>
<svg class="abs mark" width="90" height="112" viewBox="0 0 90 112"><path fill="${t.blood}" fill-rule="evenodd" d="M45 0C45 0 0 45 0 68a45 44 0 0 0 90 0C90 45 45 0 45 0ZM22 58H37L45 79L53 58H68L52 94H38Z"/></svg>
<div class="abs word">blood-vite</div>
<div class="abs tag">The Vite dev server, rewritten in Blood.</div>
<div class="abs where">Runs in Node, WebContainers, Cloudflare Workers and Unkernel.</div>
<div class="abs lab" style="left:${X}px;color:${t.blood}">${BLOOD_MS.toFixed(1)} ms <span>blood-vite</span></div>
<div class="abs lab" style="right:${X}px"><span>Vite 8.4.5</span> ${Math.round(VITE_MS)} ms</div>
<div class="abs scale"><div class="line"></div>${ticks}<div class="end"></div><div class="blood"></div></div>
<div class="abs note">Cold start, drawn to scale. Native binary on macOS arm64.</div>`;

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "blood-vite-hero-"));
try {
  for (const [name, t] of Object.entries(themes)) {
    const f = path.join(tmpDir, `hero-${name}.html`);
    const out = path.join(assetsDir, `hero-${name}.png`);
    fs.writeFileSync(f, html(t));
    execFileSync(
      chrome,
      [
        "--headless=new",
        "--hide-scrollbars",
        "--disable-gpu",
        "--force-device-scale-factor=2",
        `--window-size=${W},${H}`,
        "--default-background-color=00000000",
        "--virtual-time-budget=1500",
        `--screenshot=${out}`,
        `file://${f}`,
      ],
      { stdio: "ignore" }
    );
    const sz = (fs.statSync(out).size / 1024).toFixed(1);
    console.log(`Rendered ${out} (${sz} KB)`);
  }
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true });
}
