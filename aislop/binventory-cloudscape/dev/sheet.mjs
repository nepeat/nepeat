import { readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { chromium } from "playwright-core";

const dir = process.env.OUT ?? "/tmp/binventory-cloudscape/shots";
const executablePath = process.env.CHROMIUM ?? `${homedir()}/.cache/ms-playwright/chromium-1260/chrome-linux64/chrome`;
const source = readFileSync(new URL("../src/screens.ts", import.meta.url), "utf8");
const screens = [...source.matchAll(/slug: "([^"]+)", caption: "([^"]+)"/g)].map((m) => ({ slug: m[1], caption: m[2] }));

const cells = screens
  .map(({ slug, caption }, i) => {
    const n = String(i + 1).padStart(2, "0");
    return `<figure><figcaption><b>${n}</b>${caption}</figcaption><img src="${n}-${slug}.png"></figure>`;
  })
  .join("");
const phones = ["home", "add"]
  .map((slug) => screens.findIndex((s) => s.slug === slug))
  .map((i) => {
    const n = String(i + 1).padStart(2, "0");
    return `<figure><figcaption><b>${n}</b>${screens[i].caption}, closed phone</figcaption><img class="phone" src="${n}-${screens[i].slug}-phone.png"></figure>`;
  })
  .join("");
writeFileSync(
  `${dir}/sheet.html`,
  `<!doctype html><meta charset="utf-8"><style>
body{margin:0;background:#0b0f14;color:#ebebf0;font-family:"Open Sans","Noto Sans",Helvetica,Arial,sans-serif;width:6720px}
main{display:grid;grid-template-columns:repeat(4,1600px);gap:72px 64px;padding:64px}
figure{margin:0}figcaption{font-size:44px;line-height:60px;margin-bottom:20px;font-weight:600}
b{color:#ff9900;margin-right:20px}img{display:block;width:1600px;height:1000px;outline:2px solid #424650}
.phones{display:flex;gap:64px;padding:8px 64px 64px}.phones img{width:659px;height:1000px}
</style><main>${cells}</main><div class="phones">${phones}</div>`,
);
const browser = await chromium.launch({ executablePath });
const page = await browser.newPage({ viewport: { width: 6720, height: 1000 } });
await page.goto(`file://${dir}/sheet.html`, { waitUntil: "load" });
await page.screenshot({ path: `${dir}/contact-sheet.png`, fullPage: true });
await browser.close();
