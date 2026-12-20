// Regenerates public/og.png and the PNG app icons in the v2 "highlighter" look.
// Run from buildguard/: node render-src/brand/make.mjs
import { chromium } from "playwright";
import { resolve, join } from "node:path";
import { writeFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";

const pub = resolve("public");
const font = (f) => `url("file://${pub}/fonts/${f}")`;
const FONTS = `
@font-face{font-family:B;font-weight:800;src:${font("bricolage-grotesque-latin-800-normal.woff2")}}
@font-face{font-family:P;font-weight:400;src:${font("ibm-plex-sans-latin-400-normal.woff2")}}
@font-face{font-family:M;font-weight:500;src:${font("ibm-plex-mono-latin-500-normal.woff2")}}`;
const SHIELD = (fill, stroke, tick) => `<svg viewBox="0 0 24 24" fill="none">
<path d="M12 2.5 4.5 5.2v6.3c0 4.6 3 8.1 7.5 10 4.5-1.9 7.5-5.4 7.5-10V5.2L12 2.5Z" fill="${fill}" stroke="${stroke}" stroke-width="1.5" stroke-linejoin="round"/>
<path d="M8.5 12.2l2.4 2.4 4.6-5" stroke="${tick}" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"/></svg>`;

const og = `<html><head><style>${FONTS}
body{margin:0;width:1200px;height:630px;background:#eef3f1;position:relative;overflow:hidden;font-family:P;color:#0e2826}
.l{position:absolute;left:72px;top:64px;width:600px}
.brand{display:flex;align-items:center;gap:12px;font:800 30px B;letter-spacing:-.5px}
.brand svg{width:40px;height:40px}
h1{font:800 70px/1.02 B;letter-spacing:-2px;margin:58px 0 0}
.hi{background:#f7e85a;border-radius:.3em .6em .25em .7em;padding:0 .14em;margin:0 -.1em;box-decoration-break:clone;-webkit-box-decoration-break:clone}
p{font:400 25px/1.45 P;color:#2f4d4a;margin:26px 0 0;width:520px}
.url{position:absolute;left:72px;bottom:56px;font:500 22px M;color:#0a544d}
img{position:absolute;right:-70px;top:70px;width:690px}
</style></head><body>
<img src="file://${pub}/renders/desk-1600.webp">
<div class="l"><div class="brand">${SHIELD("rgba(14,107,98,.14)", "#0e6b62", "#0e6b62")}MedBill Analyzer</div>
<h1>Find the charges that run <span class="hi">far above Medicare.</span></h1>
<p>Every billing code checked against CMS Medicare rates. Free, no account.</p></div>
<div class="url">medbill.kyuruki.cc</div></body></html>`;

// Teal tile, white shield, highlighter tick. Shield sits inside the maskable safe zone (80%).
const icon = (size, radius) => `<html><body style="margin:0;background:transparent">
<div style="width:${size}px;height:${size}px;border-radius:${radius * size}px;background:#0e6b62;display:flex;align-items:center;justify-content:center">
<div style="width:${size * 0.62}px;height:${size * 0.62}px">${SHIELD("rgba(255,255,255,.16)", "#ffffff", "#f7e85a")}</div></div></body></html>`;

const b = await chromium.launch();
const shot = async (html, w, h, out, omitBackground = false) => {
  const p = await b.newPage({ viewport: { width: w, height: h } });
  // A file:// page, so it may load the local fonts and render (setContent can't).
  const f = join(mkdtempSync(join(tmpdir(), "brand-")), "page.html");
  writeFileSync(f, html);
  await p.goto(`file://${f}`, { waitUntil: "load" });
  await p.evaluate(() => document.fonts.ready);
  await p.screenshot({ path: `${pub}/${out}`, omitBackground });
  await p.close();
};
await shot(og, 1200, 630, "og.png");
await shot(icon(512, 0.2), 512, 512, "icon-512.png", true);
await shot(icon(192, 0.2), 192, 192, "icon-192.png", true);
await shot(icon(180, 0), 180, 180, "apple-touch-icon.png"); // iOS rounds the corners itself
await shot(icon(32, 0.18), 32, 32, "favicon-32.png", true);
await b.close();
console.log("wrote og.png + icons");
