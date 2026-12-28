// QRotto 200 picture QR decoder test.
// Usage: npm install, then: node bench.mjs [--images]
// Chrome: set CHROME_PATH if Chrome is not in the usual place for your system.
// Writes out/results.json (and out/pictures/001.jpg ... with --images), then prints the totals.
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import puppeteer from "puppeteer-core";

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.join(ROOT, "out");
const SAVE_IMAGES = process.argv.includes("--images");

const CHROME = process.env.CHROME_PATH || {
  darwin: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  linux: "/usr/bin/google-chrome",
  win32: "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
}[process.platform];
if (!CHROME || !fs.existsSync(CHROME)) {
  console.error("Chrome not found. Set CHROME_PATH to your Chrome or Chromium executable.");
  process.exit(1);
}

// Small static server for this folder only (the page loads its libraries from node_modules).
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".mjs": "text/javascript", ".json": "application/json" };
const server = http.createServer((req, res) => {
  const rel = decodeURIComponent(new URL(req.url, "http://x").pathname);
  const file = path.resolve(ROOT, "." + rel);
  if (!file.startsWith(ROOT + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
    res.writeHead(404); res.end(); return;
  }
  res.writeHead(200, { "Content-Type": TYPES[path.extname(file)] || "application/octet-stream" });
  fs.createReadStream(file).pipe(res);
});
await new Promise(ok => server.listen(0, "127.0.0.1", ok));
const base = `http://127.0.0.1:${server.address().port}`;

const browser = await puppeteer.launch({ executablePath: CHROME, headless: true, protocolTimeout: 1800000 });
const page = await browser.newPage();
page.on("pageerror", e => console.log("Page error:", e.message));
await page.goto(base + "/bench.html", { waitUntil: "load" });
await page.waitForFunction("window.pmReady === true", { timeout: 30000 });
const env = await page.evaluate(() => ({ userAgent: navigator.userAgent, barcodeDetector: "BarcodeDetector" in window }));
const t0 = Date.now();
const rows = await page.evaluate(() => bench());
const seconds = Math.round((Date.now() - t0) / 1000);
await browser.close();
server.close();

fs.mkdirSync(OUT, { recursive: true });
if (SAVE_IMAGES) fs.mkdirSync(path.join(OUT, "pictures"), { recursive: true });
rows.forEach((r, i) => {
  if (SAVE_IMAGES) fs.writeFileSync(path.join(OUT, "pictures", String(i + 1).padStart(3, "0") + ".jpg"), Buffer.from(r.img.split(",")[1], "base64"));
  delete r.img;
});
const meta = { date: new Date().toISOString(), platform: process.platform, ...env, seconds };
fs.writeFileSync(path.join(OUT, "results.json"), JSON.stringify({ meta, rows }, null, 1));

const D = Object.keys(rows[0].score);
const total = {}, wrong = {}, ms = {};
for (const d of D) {
  total[d] = rows.reduce((a, r) => a + (r.score[d] ?? 0), 0);
  wrong[d] = rows.reduce((a, r) => a + r.wrong[d], 0);
  ms[d] = Math.round(rows.reduce((a, r) => a + (r.ms[d] ?? 0), 0));
}
console.log(`${rows.length} pictures in ${seconds} s. BarcodeDetector available: ${env.barcodeDetector}`);
console.table(D.map(d => ({ decoder: d, "read (of 200)": total[d], "wrong text": wrong[d], "total ms": ms[d] ?? "" })));
const byKind = {};
for (const r of rows) { byKind[r.kind] ??= {}; for (const d of D) byKind[r.kind][d] = (byKind[r.kind][d] || 0) + (r.score[d] ?? 0); }
console.table(byKind);

// Reproducibility: the same seed must give the same per picture results as the published run.
const refFile = path.join(ROOT, "results", "results-2026-12-15.json");
if (fs.existsSync(refFile)) {
  const ref = JSON.parse(fs.readFileSync(refFile, "utf8"));
  for (const d of ["jsQR", "ZXing", "BarcodeDetector", "QRotto"]) {
    const diff = ref.filter((r, i) => (r.score[d] ?? null) !== (rows[i].score[d] ?? null)).length;
    console.log(`Same as the 15 December 2026 run, ${d}: ${diff === 0 ? "yes, all 200 pictures" : diff + " pictures differ"}`);
  }
}
