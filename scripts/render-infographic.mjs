#!/usr/bin/env node
// Renders a high-DPI 16:9 X/Twitter infographic PNG for blood-vite using headless Chrome.
// Output: assets/blood-vite-infographic.png (3200x1800 @2x Retina, 16:9 X card ratio)

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");
const outPath = path.join(repoRoot, "assets", "blood-vite-infographic.png");
fs.mkdirSync(path.dirname(outPath), { recursive: true });

const chromePaths = [
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/Applications/Chromium.app/Contents/MacOS/Chromium",
  "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser",
];
const chromeBin = chromePaths.find((p) => fs.existsSync(p));
if (!chromeBin) {
  throw new Error("No Chromium/Chrome binary found for screenshot rendering");
}

function pct(bv, vite) {
  // Visual bar percentage for Blood-Vite relative to Vite (100%), with minimum 2.2% sliver for visibility
  return Math.max(2.2, Math.min(100, (bv / vite) * 100)).toFixed(1);
}

const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html, body {
    width: 1600px;
    height: 900px;
    overflow: hidden;
    background: #08090c;
    color: #f4f4f5;
    font-family: -apple-system, BlinkMacSystemFont, "SF Pro Display", "Inter", "Helvetica Neue", sans-serif;
    -webkit-font-smoothing: antialiased;
  }

  .canvas {
    position: relative;
    width: 1600px;
    height: 900px;
    padding: 36px 46px 30px;
    display: flex;
    flex-direction: column;
    justify-content: space-between;
    background:
      radial-gradient(900px 520px at 88% -8%, rgba(220, 38, 38, 0.22), transparent 65%),
      radial-gradient(640px 440px at 12% 108%, rgba(185, 28, 28, 0.14), transparent 65%),
      linear-gradient(180deg, #0b0c10 0%, #07080b 100%);
  }

  /* Subtle dot-grid texture */
  .canvas::before {
    content: "";
    position: absolute;
    inset: 0;
    background-image: radial-gradient(rgba(255, 255, 255, 0.045) 1px, transparent 1px);
    background-size: 24px 24px;
    pointer-events: none;
  }

  .header {
    position: relative;
    z-index: 1;
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding-bottom: 18px;
    border-bottom: 1px solid rgba(255, 255, 255, 0.08);
  }

  .brand {
    display: flex;
    align-items: center;
    gap: 18px;
  }

  .logo {
    width: 56px;
    height: 56px;
    border-radius: 14px;
    background: linear-gradient(145deg, #dc2626 0%, #7f1d1d 100%);
    border: 1px solid rgba(248, 113, 113, 0.45);
    box-shadow: 0 0 28px rgba(220, 38, 38, 0.35), inset 0 1px 0 rgba(255, 255, 255, 0.2);
    display: flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
  }

  .title-block h1 {
    font-size: 38px;
    font-weight: 800;
    letter-spacing: -0.03em;
    line-height: 1.05;
    color: #ffffff;
  }
  .title-block h1 span {
    color: #f87171;
  }
  .title-block p {
    margin-top: 5px;
    font-size: 16.5px;
    font-weight: 500;
    color: #a1a1aa;
    letter-spacing: -0.01em;
  }

  .pills {
    display: flex;
    align-items: center;
    gap: 10px;
  }
  .pill {
    padding: 8px 14px;
    border-radius: 999px;
    background: rgba(255, 255, 255, 0.045);
    border: 1px solid rgba(255, 255, 255, 0.1);
    font-family: "SF Mono", "JetBrains Mono", Menlo, monospace;
    font-size: 13px;
    font-weight: 600;
    color: #e4e4e7;
    letter-spacing: -0.01em;
  }
  .pill.accent {
    background: rgba(239, 68, 68, 0.14);
    border-color: rgba(248, 113, 113, 0.35);
    color: #fca5a5;
  }

  .grid {
    position: relative;
    z-index: 1;
    display: grid;
    grid-template-columns: 1fr 1fr;
    grid-template-rows: 1fr 1fr;
    gap: 20px;
    flex: 1;
    margin: 20px 0 16px;
  }

  .card {
    background: linear-gradient(180deg, rgba(24, 24, 29, 0.88) 0%, rgba(16, 16, 20, 0.92) 100%);
    border: 1px solid rgba(255, 255, 255, 0.09);
    border-radius: 18px;
    padding: 22px 26px 20px;
    display: flex;
    flex-direction: column;
    justify-content: space-between;
    box-shadow: 0 12px 32px rgba(0, 0, 0, 0.35);
  }
  .card.featured {
    border-color: rgba(239, 68, 68, 0.34);
    background: linear-gradient(180deg, rgba(32, 20, 23, 0.88) 0%, rgba(16, 15, 19, 0.94) 100%);
  }

  .card-head {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: 12px;
  }

  .env-label {
    font-size: 20px;
    font-weight: 750;
    color: #ffffff;
    letter-spacing: -0.02em;
    display: flex;
    align-items: center;
    gap: 10px;
  }
  .env-sub {
    margin-top: 3px;
    font-size: 13px;
    color: #8e8e98;
    font-family: "SF Mono", "JetBrains Mono", Menlo, monospace;
  }
  .tag {
    padding: 4px 10px;
    border-radius: 6px;
    font-size: 11.5px;
    font-weight: 600;
    font-family: "SF Mono", "JetBrains Mono", Menlo, monospace;
    background: rgba(255, 255, 255, 0.06);
    color: #d4d4d8;
    border: 1px solid rgba(255, 255, 255, 0.09);
    white-space: nowrap;
  }
  .tag.red {
    background: rgba(239, 68, 68, 0.16);
    color: #fca5a5;
    border-color: rgba(248, 113, 113, 0.32);
  }

  .hero-stats {
    display: grid;
    grid-template-columns: repeat(3, 1fr);
    gap: 12px;
    margin: 14px 0 14px;
    padding: 12px 14px;
    border-radius: 12px;
    background: rgba(0, 0, 0, 0.32);
    border: 1px solid rgba(255, 255, 255, 0.055);
  }
  .stat {
    display: flex;
    flex-direction: column;
  }
  .stat-num {
    font-family: "SF Mono", "JetBrains Mono", Menlo, monospace;
    font-size: 28px;
    font-weight: 800;
    letter-spacing: -0.03em;
    color: #f87171;
    line-height: 1.05;
  }
  .stat-num.white {
    color: #ffffff;
  }
  .stat-desc {
    margin-top: 4px;
    font-size: 12px;
    font-weight: 500;
    color: #a1a1aa;
  }

  .bars {
    display: flex;
    flex-direction: column;
    gap: 11px;
  }

  .metric-row {
    display: flex;
    flex-direction: column;
    gap: 4px;
  }

  .metric-top {
    display: flex;
    justify-content: space-between;
    align-items: baseline;
    font-size: 12.5px;
  }
  .metric-name {
    color: #d4d4d8;
    font-weight: 600;
  }
  .metric-vals {
    font-family: "SF Mono", "JetBrains Mono", Menlo, monospace;
    font-size: 12.5px;
    display: flex;
    align-items: center;
    gap: 8px;
  }
  .val-bv {
    color: #ffffff;
    font-weight: 700;
  }
  .val-vs {
    color: #71717a;
  }
  .val-mult {
    color: #f87171;
    font-weight: 700;
  }

  .bar-stack {
    display: flex;
    flex-direction: column;
    gap: 3px;
  }
  .track {
    width: 100%;
    height: 7px;
    border-radius: 999px;
    background: rgba(255, 255, 255, 0.05);
    overflow: hidden;
  }
  .fill-bv {
    height: 100%;
    border-radius: 999px;
    background: linear-gradient(90deg, #dc2626 0%, #f87171 100%);
    box-shadow: 0 0 10px rgba(239, 68, 68, 0.55);
  }
  .fill-vite {
    height: 100%;
    width: 100%;
    border-radius: 999px;
    background: rgba(113, 113, 122, 0.45);
  }

  .footer {
    position: relative;
    z-index: 1;
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding-top: 14px;
    border-top: 1px solid rgba(255, 255, 255, 0.08);
    font-size: 13px;
    color: #8e8e98;
  }
  .legend {
    display: flex;
    align-items: center;
    gap: 16px;
  }
  .leg-item {
    display: flex;
    align-items: center;
    gap: 7px;
    font-weight: 600;
    color: #d4d4d8;
  }
  .swatch {
    width: 12px;
    height: 7px;
    border-radius: 999px;
  }
  .swatch.bv { background: linear-gradient(90deg, #dc2626, #f87171); }
  .swatch.vite { background: rgba(113, 113, 122, 0.55); }

  .footnote {
    color: #71717a;
    font-size: 12px;
  }

  .repo {
    font-family: "SF Mono", "JetBrains Mono", Menlo, monospace;
    font-size: 15px;
    font-weight: 700;
    color: #ffffff;
    background: rgba(255, 255, 255, 0.06);
    border: 1px solid rgba(255, 255, 255, 0.12);
    padding: 7px 14px;
    border-radius: 9px;
  }
  .repo span { color: #f87171; }
</style>
</head>
<body>
  <div class="canvas">
    <header class="header">
      <div class="brand">
        <div class="logo">
          <svg width="30" height="30" viewBox="0 0 32 32" fill="none">
            <path d="M16 3C16 3 7 13.4 7 19.6C7 24.79 11.03 29 16 29C20.97 29 25 24.79 25 19.6C25 13.4 16 3 16 3Z" fill="#ffffff" fill-opacity="0.16" stroke="#ffffff" stroke-width="2" stroke-linejoin="round"/>
            <path d="M17.5 11.5L12.5 19H16.2L14.8 25L20 17.2H16.2L17.5 11.5Z" fill="#ffffff"/>
          </svg>
        </div>
        <div class="title-block">
          <h1>blood<span>-vite</span> <span style="font-weight:500;font-size:24px;color:#71717a;margin-left:6px;">vs Vite 8.4.5 (1.0×)</span></h1>
          <p>Drop-in Vite dev server (JS layer) rewritten in Blood — 4 runtimes, 1 codebase, zero npm dependencies</p>
        </div>
      </div>
      <div class="pills">
        <div class="pill accent">90 KB WASM</div>
        <div class="pill">731 KB Native</div>
        <div class="pill">Vite 8 Security Parity</div>
      </div>
    </header>

    <main class="grid">
      <!-- Card 1: Native -->
      <section class="card featured">
        <div class="card-head">
          <div>
            <div class="env-label">Native CLI / Node</div>
            <div class="env-sub">macOS arm64 · 731 KB binary · median of 5 runs</div>
          </div>
          <div class="tag red">2.0 ms ready</div>
        </div>
        <div class="hero-stats">
          <div class="stat"><div class="stat-num">55.4×</div><div class="stat-desc">faster cold start</div></div>
          <div class="stat"><div class="stat-num">46.2×</div><div class="stat-desc">faster 25m total</div></div>
          <div class="stat"><div class="stat-num">43.2×</div><div class="stat-desc">less RAM (RSS)</div></div>
        </div>
        <div class="bars">
          <div class="metric-row">
            <div class="metric-top">
              <span class="metric-name">Cold Start</span>
              <span class="metric-vals"><span class="val-bv">2.02 ms</span><span class="val-vs">vs 111.9 ms</span><span class="val-mult">55.4×</span></span>
            </div>
            <div class="bar-stack">
              <div class="track"><div class="fill-bv" style="width:${pct(2.02, 111.86)}%"></div></div>
              <div class="track"><div class="fill-vite"></div></div>
            </div>
          </div>
          <div class="metric-row">
            <div class="metric-top">
              <span class="metric-name">25-Module Cold Total</span>
              <span class="metric-vals"><span class="val-bv">3.20 ms</span><span class="val-vs">vs 148.1 ms</span><span class="val-mult">46.2×</span></span>
            </div>
            <div class="bar-stack">
              <div class="track"><div class="fill-bv" style="width:${pct(3.20, 148.08)}%"></div></div>
              <div class="track"><div class="fill-vite"></div></div>
            </div>
          </div>
          <div class="metric-row">
            <div class="metric-top">
              <span class="metric-name">Peak Memory (RSS)</span>
              <span class="metric-vals"><span class="val-bv">2.9 MB</span><span class="val-vs">vs 123.5 MB</span><span class="val-mult">43.2×</span></span>
            </div>
            <div class="bar-stack">
              <div class="track"><div class="fill-bv" style="width:${pct(2.9, 123.5)}%"></div></div>
              <div class="track"><div class="fill-vite"></div></div>
            </div>
          </div>
        </div>
      </section>

      <!-- Card 2: Unkernel -->
      <section class="card featured">
        <div class="card-head">
          <div>
            <div class="env-label">Unkernel (Linux on WASM)</div>
            <div class="env-sub">Linux 7.3.8 on WASM · 707 KB ELF · Debian aarch64</div>
          </div>
          <div class="tag red">2.8 ms ready†</div>
        </div>
        <div class="hero-stats">
          <div class="stat"><div class="stat-num">1,027×</div><div class="stat-desc">faster cold start†</div></div>
          <div class="stat"><div class="stat-num">382×</div><div class="stat-desc">faster 25m total</div></div>
          <div class="stat"><div class="stat-num">55.5×</div><div class="stat-desc">less RAM (RSS)†</div></div>
        </div>
        <div class="bars">
          <div class="metric-row">
            <div class="metric-top">
              <span class="metric-name">Cold Start†</span>
              <span class="metric-vals"><span class="val-bv">2.77 ms</span><span class="val-vs">vs 2,844 ms</span><span class="val-mult">1,027×</span></span>
            </div>
            <div class="bar-stack">
              <div class="track"><div class="fill-bv" style="width:${pct(2.77, 2844.15)}%"></div></div>
              <div class="track"><div class="fill-vite"></div></div>
            </div>
          </div>
          <div class="metric-row">
            <div class="metric-top">
              <span class="metric-name">25-Module Cold Total</span>
              <span class="metric-vals"><span class="val-bv">12.37 ms</span><span class="val-vs">vs 4,727 ms</span><span class="val-mult">382×</span></span>
            </div>
            <div class="bar-stack">
              <div class="track"><div class="fill-bv" style="width:${pct(12.37, 4727.49)}%"></div></div>
              <div class="track"><div class="fill-vite"></div></div>
            </div>
          </div>
          <div class="metric-row">
            <div class="metric-top">
              <span class="metric-name">Peak Memory (RSS)†</span>
              <span class="metric-vals"><span class="val-bv">2.1 MB</span><span class="val-vs">vs 119.2 MB</span><span class="val-mult">55.5×</span></span>
            </div>
            <div class="bar-stack">
              <div class="track"><div class="fill-bv" style="width:${pct(2.1, 119.2)}%"></div></div>
              <div class="track"><div class="fill-vite"></div></div>
            </div>
          </div>
        </div>
      </section>

      <!-- Card 3: WebContainer -->
      <section class="card">
        <div class="card-head">
          <div>
            <div class="env-label">WebContainer (In-Browser)</div>
            <div class="env-sub">@webcontainer/api 1.6.4 · Chrome · 90 KB WASM</div>
          </div>
          <div class="tag">0 npm deps</div>
        </div>
        <div class="hero-stats">
          <div class="stat"><div class="stat-num">37.0×</div><div class="stat-desc">faster 25m cold</div></div>
          <div class="stat"><div class="stat-num">21.2×</div><div class="stat-desc">faster 205m cold</div></div>
          <div class="stat"><div class="stat-num">45.7×</div><div class="stat-desc">faster createServer</div></div>
        </div>
        <div class="bars">
          <div class="metric-row">
            <div class="metric-top">
              <span class="metric-name">CLI Cold Start</span>
              <span class="metric-vals"><span class="val-bv">108.9 ms</span><span class="val-vs">vs 1,101 ms</span><span class="val-mult">10.1×</span></span>
            </div>
            <div class="bar-stack">
              <div class="track"><div class="fill-bv" style="width:${pct(108.91, 1100.60)}%"></div></div>
              <div class="track"><div class="fill-vite"></div></div>
            </div>
          </div>
          <div class="metric-row">
            <div class="metric-top">
              <span class="metric-name">25-Module Cold Load</span>
              <span class="metric-vals"><span class="val-bv">23.4 ms</span><span class="val-vs">vs 864.6 ms</span><span class="val-mult">37.0×</span></span>
            </div>
            <div class="bar-stack">
              <div class="track"><div class="fill-bv" style="width:${pct(23.36, 864.55)}%"></div></div>
              <div class="track"><div class="fill-vite"></div></div>
            </div>
          </div>
          <div class="metric-row">
            <div class="metric-top">
              <span class="metric-name">205-Module Cold Load</span>
              <span class="metric-vals"><span class="val-bv">23.9 ms</span><span class="val-vs">vs 507.5 ms</span><span class="val-mult">21.2×</span></span>
            </div>
            <div class="bar-stack">
              <div class="track"><div class="fill-bv" style="width:${pct(23.89, 507.45)}%"></div></div>
              <div class="track"><div class="fill-vite"></div></div>
            </div>
          </div>
        </div>
      </section>

      <!-- Card 4: Cloudflare Workers -->
      <section class="card">
        <div class="card-head">
          <div>
            <div class="env-label">Cloudflare Workers</div>
            <div class="env-sub">real workerd isolate · 40.8 KB gzipped · 0 node:*</div>
          </div>
          <div class="tag">Vite can't run here</div>
        </div>
        <div class="hero-stats">
          <div class="stat"><div class="stat-num white">40.8 KB</div><div class="stat-desc">gzipped Worker bundle</div></div>
          <div class="stat"><div class="stat-num">&lt;1 ms</div><div class="stat-desc">WASM isolate init</div></div>
          <div class="stat"><div class="stat-num">~57 µs</div><div class="stat-desc">avg / module cold</div></div>
        </div>
        <div class="bars">
          <div class="metric-row">
            <div class="metric-top">
              <span class="metric-name">Isolate Cold Start <span style="color:#71717a;font-weight:500">(vs Vite Node)</span></span>
              <span class="metric-vals"><span class="val-bv">15.8 ms</span><span class="val-vs">vs 111.9 ms</span><span class="val-mult">7.1×</span></span>
            </div>
            <div class="bar-stack">
              <div class="track"><div class="fill-bv" style="width:${pct(15.83, 111.86)}%"></div></div>
              <div class="track"><div class="fill-vite"></div></div>
            </div>
          </div>
          <div class="metric-row">
            <div class="metric-top">
              <span class="metric-name">25-Module Cold Load <span style="color:#71717a;font-weight:500">(vs Vite Node)</span></span>
              <span class="metric-vals"><span class="val-bv">4.9 ms</span><span class="val-vs">vs 36.2 ms</span><span class="val-mult">7.3×</span></span>
            </div>
            <div class="bar-stack">
              <div class="track"><div class="fill-bv" style="width:${pct(4.93, 36.22)}%"></div></div>
              <div class="track"><div class="fill-vite"></div></div>
            </div>
          </div>
          <div class="metric-row">
            <div class="metric-top">
              <span class="metric-name">205-Module Cold Load <span style="color:#71717a;font-weight:500">(vs Vite Node)</span></span>
              <span class="metric-vals"><span class="val-bv">11.8 ms</span><span class="val-vs">vs 68.2 ms</span><span class="val-mult">5.8×</span></span>
            </div>
            <div class="bar-stack">
              <div class="track"><div class="fill-bv" style="width:${pct(11.75, 68.21)}%"></div></div>
              <div class="track"><div class="fill-vite"></div></div>
            </div>
          </div>
        </div>
      </section>
    </main>

    <footer class="footer">
      <div class="legend">
        <div class="leg-item"><span class="swatch bv"></span>Blood-Vite</div>
        <div class="leg-item"><span class="swatch vite"></span>Vite 8.4.5 (1.0× baseline)</div>
        <span class="footnote">· Identical 25m/205m TS/CSS/JSON/npm app · † Unkernel --lazy · 31/31 CVE checks · 15/15 Vite parity</span>
      </div>
      <div class="repo">github.com/julionav/<span>blood-vite</span></div>
    </footer>
  </div>
</body>
</html>`;

const tmpHtml = path.join(os.tmpdir(), `blood-vite-infographic-${process.pid}.html`);
fs.writeFileSync(tmpHtml, html);

try {
  execFileSync(
    chromeBin,
    [
      "--headless=new",
      "--disable-gpu",
      "--hide-scrollbars",
      "--force-device-scale-factor=2",
      "--window-size=1600,900",
      `--screenshot=${outPath}`,
      `file://${tmpHtml}`,
    ],
    { stdio: "pipe" }
  );
  const st = fs.statSync(outPath);
  console.log(`Rendered ${outPath} (${(st.size / 1024).toFixed(1)} KB)`);
} finally {
  try { fs.unlinkSync(tmpHtml); } catch {}
}
