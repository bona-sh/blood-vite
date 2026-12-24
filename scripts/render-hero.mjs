#!/usr/bin/env node
// Renders transparent light + dark README hero banners (2560x640 @2x)
// using headless Chrome + embedded Archivo font.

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
const W = 1280;
const H = 320;
const X = 40;

const themes = {
  light: { ink: "#1f2328", muted: "#59636e", rule: "#8c959f", blood: "#c8102e" },
  dark: { ink: "#f0f6fc", muted: "#9198a1", rule: "#656c76", blood: "#ff4d5e" },
};

const html = (t) => `<!doctype html><meta charset="utf-8"><style>
@font-face{font-family:Archivo;src:url(data:font/woff2;base64,${font}) format("woff2");font-weight:100 900;font-stretch:62% 125%}
*{box-sizing:border-box;margin:0}
html,body{width:${W}px;height:${H}px;background:transparent;overflow:hidden}
body{position:relative;font-family:Archivo;color:${t.ink};-webkit-font-smoothing:antialiased;font-variant-numeric:tabular-nums}
.abs{position:absolute;white-space:nowrap}
.mark{left:${X}px;top:41px}
.word{left:154px;top:22px;font-size:128px;line-height:1.1;font-weight:800;font-stretch:108%;letter-spacing:-.035em}
.tag{left:${X}px;top:186px;font-size:38px;line-height:1.2;font-weight:500;letter-spacing:-.012em}
.wip{left:${X}px;top:246px;padding:8px 16px;font-size:24px;line-height:1.2;font-weight:700;letter-spacing:.01em;color:${t.blood};border:2px solid ${t.blood};border-radius:8px}
</style>
<svg class="abs mark" width="90" height="112" viewBox="0 0 90 112"><path fill="${t.blood}" fill-rule="evenodd" d="M45 0C45 0 0 45 0 68a45 44 0 0 0 90 0C90 45 45 0 45 0ZM22 58H37L45 79L53 58H68L52 94H38Z"/></svg>
<div class="abs word">blood-vite</div>
<div class="abs tag">Vite, moving to Blood one module at a time.</div>
<div class="abs wip">Experimental, work in progress</div>`;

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
