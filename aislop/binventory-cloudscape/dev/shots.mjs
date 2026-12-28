import { mkdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { chromium } from "playwright-core";

const base = process.env.BASE_URL ?? "http://127.0.0.1:5173";
const out = process.env.OUT ?? "/tmp/binventory-cloudscape/shots";
const executablePath = process.env.CHROMIUM ?? `${homedir()}/.cache/ms-playwright/chromium-1260/chrome-linux64/chrome`;
const all = [...readFileSync(new URL("../src/screens.ts", import.meta.url), "utf8").matchAll(/slug: "([^"]+)"/g)].map((m) => m[1]);
const phone = process.env.PHONE === "1";
const wanted = process.argv.slice(2);

mkdirSync(out, { recursive: true });
const browser = await chromium.launch({ executablePath });
for (const [i, slug] of all.entries()) {
  if (wanted.length > 0 && !wanted.includes(slug)) continue;
  const page = await browser.newPage({ deviceScaleFactor: phone ? 2 : 1, viewport: phone ? { width: 382, height: 580 } : { width: 1600, height: 1000 }, colorScheme: "dark", reducedMotion: "reduce" });
  page.on("pageerror", (e) => console.log(`${slug}: ${e.message}`));
  page.on("console", (m) => m.type() === "error" && console.log(`${slug}: ${m.text().slice(0, 300)}`));
  await page.goto(`${base}/#/${slug}`, { waitUntil: "load" });
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(1200);
  const file = `${out}/${String(i + 1).padStart(2, "0")}-${slug}${phone ? "-phone" : ""}.png`;
  await page.screenshot({ path: file });
  console.log(file);
  await page.close();
}
await browser.close();
