// Headless screenshots of the viewer (proof that it renders).
//   node viewer/shoot.mjs <ply under repo> <outdir> [up]      front/right/back/top-left of one file
//   node viewer/shoot.mjs <dir|models.json> <outdir> [up]     switcher: each model, through the picker buttons, from two angles
// (puppeteer-core from projects/emma-wrap/node_modules, chromium from PATH)
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
const puppeteer = createRequire('/home/erin/nepeat/projects/emma-wrap/package.json')('puppeteer-core');
const [ply, out, up = '-y'] = process.argv.slice(2);
const here = new URL('.', import.meta.url).pathname;
const port = 8791, SIDE_AZ = 90, T = +process.env.SHOOT_TIMEOUT || 120000;  // SHOOT_TIMEOUT: ms to wait for a model (big files are slow in software GL)  // the viewer's default azimuth
mkdirSync(out, { recursive: true });
const srv = spawn(here + 'serve', [ply, '--port', String(port), '--up=' + up], { stdio: ['ignore', 'pipe', 'ignore'] });
const url = await new Promise(r => srv.stdout.once('data', d => r(String(d).trim())));
await new Promise(r => setTimeout(r, 500));
const multi = !ply.endsWith('.ply');
const browser = await puppeteer.launch({ executablePath: process.env.CHROMIUM || '/run/current-system/sw/bin/chromium', headless: true,
  args: ['--no-sandbox', '--use-angle=swiftshader', '--use-gl=angle', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
try {
  const page = await browser.newPage();
  page.on('console', m => console.log('[page]', m.text()));
  page.on('pageerror', e => console.log('[pageerror]', e.message));
  await page.setViewport({ width: 900, height: 700 });
  await page.goto(url, { waitUntil: 'load' });
  await page.waitForFunction('window.__viewerReady === 1 || window.__viewerError', { timeout: T });
  console.log(await page.evaluate('document.getElementById("txt").textContent'));
  const snap = async (name, az, el, light) => {
    await page.evaluate(`window.__setView(${az}, ${el}); window.__setLight(${light})`);
    await new Promise(r => setTimeout(r, 2500));  // let the splat sorter catch up
    await page.screenshot({ path: resolve(out, name + '.png') });
    console.log('saved', name);
  };
  if (multi) {
    const labels = await page.evaluate(() => [...document.querySelectorAll('#pick button')].map(b => b.textContent));
    for (const [i, label] of labels.entries()) {
      if (i) { await page.evaluate('window.__viewerReady = null'); await page.click('#pick button:nth-child(' + (i + 1) + ')'); }
      await page.waitForFunction('window.__viewerReady === 1 && window.__loaded === ' + i, { timeout: T });
      console.log(await page.evaluate('document.getElementById("txt").textContent'));
      const tag = i + '-' + label.replace(/^\d+ /, '').replace(/\W+/g, '_');
      await snap(tag + '-side', SIDE_AZ, 30, 0);
      await snap(tag + '-rear', SIDE_AZ - 90, 30, 0);
    }
  } else for (const [name, az, el, light] of [['front', 0, 12, 0], ['right', 90, 12, 0], ['back', 180, 12, 1], ['top-left', -45, 55, 1]]) await snap(name, az, el, light);
} finally { await browser.close(); srv.kill(); }
