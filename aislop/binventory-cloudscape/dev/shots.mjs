import { mkdirSync, readFileSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { build, preview } from "vite";

const app = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).name;
const out = process.env.OUT ?? `/tmp/${app}/shots`;
const executablePath = process.env.CHROMIUM ?? `${homedir()}/.cache/ms-playwright/chromium-1260/chrome-linux64/chrome`;
const phone = process.env.PHONE === "1";
const wanted = process.argv.slice(2);
const source = readFileSync(new URL("../src/screens.ts", import.meta.url), "utf8");
const all = [...source.matchAll(/slug: "([^"]+)", caption: "[^"]+", component: (\w+)/g)].map((m) => ({ slug: m[1], component: m[2] }));

/** Builds only the wanted pages, so that a half-written other one does no harm. */
const only = {
  name: "only-wanted",
  enforce: "pre",
  transform(code, id) {
    if (wanted.length === 0 || !id.endsWith("/src/screens.ts")) return;
    const left = all.filter(({ slug }) => !wanted.includes(slug)).map(({ component }) => component);
    return code.split("\n").filter((line) => !left.some((name) => line.includes(`import ${name} from`) || line.includes(`component: ${name} `))).join("\n");
  },
};
const outDir = join(tmpdir(), app, `dist-${process.pid}`);
await build({ logLevel: "error", plugins: [only], build: { outDir, emptyOutDir: true } });
const server = await preview({ logLevel: "error", build: { outDir }, preview: { host: "127.0.0.1", port: 20000 + (process.pid % 20000) } });
const base = server.resolvedUrls.local[0];

mkdirSync(out, { recursive: true });
const browser = await chromium.launch({ executablePath });
for (const [i, { slug }] of all.entries()) {
  if (wanted.length > 0 && !wanted.includes(slug)) continue;
  const page = await browser.newPage({ deviceScaleFactor: phone ? 2 : 1, viewport: phone ? { width: 382, height: 580 } : { width: 1600, height: 1000 }, colorScheme: "dark", reducedMotion: "reduce" });
  page.on("pageerror", (e) => console.log(`${slug}: ${e.message}`));
  page.on("console", (m) => m.type() === "error" && console.log(`${slug}: ${m.text().slice(0, 300)}`));
  await page.goto(`${base}#/${slug}`, { waitUntil: "load" });
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(1200);
  const file = `${out}/${String(i + 1).padStart(2, "0")}-${slug}${phone ? "-phone" : ""}.png`;
  await page.screenshot({ path: file });
  console.log(file);
  await page.close();
}
await browser.close();
await server.close();
rmSync(outDir, { recursive: true, force: true });
process.exit(0);
