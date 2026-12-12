// Local batch renderer. Only the pinned, public car assets are downloaded.
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { createServer } from "node:http";
import { readFile, mkdir, writeFile } from "node:fs/promises";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import puppeteer from "puppeteer-core";

const root = dirname(fileURLToPath(import.meta.url));
const cache = join(root, "work");
const texture = resolve(process.argv[2] || join(root, "Emma 2021.png"));
const output = resolve(process.argv[3] || join(root, "views"));
const modelBase =
  "https://raw.githubusercontent.com/ArtyomPrisyazhnyy/Tesla-3D-Wrap/b158e541f9393662c856ea98fced2153edb5c863/public/models/Model3_High/";
const assets = [
  [
    "model.gltf",
    modelBase + "Model3_High.gltf",
    "27047248ffe5697676e2f09ac04abaf13db2f7e173dff0c5c7017cef500c1102",
  ],
  [
    "Model3_High0.bin",
    modelBase + "Model3_High0.bin",
    "912ba602395b15da11a45a4a6b00a274a18cdac5795717d12403798f8a6226e1",
  ],
  [
    "template.png",
    "https://raw.githubusercontent.com/teslamotors/custom-wraps/86c7d31454caf0f20af6f6af105f577643f13bce/model3/template.png",
    "1ab297c83f904d50f3be188818e33d67fad432cbca60d499717e58bb1192055d",
  ],
];
await mkdir(cache, { recursive: true, mode: 0o700 });
for (const [name, url, digest] of assets) {
  let data = await readFile(join(cache, name)).catch(() => null);
  if (!data || createHash("sha256").update(data).digest("hex") !== digest) {
    const response = await fetch(url);
    if (!response.ok) throw Error("could not download " + name);
    data = Buffer.from(await response.arrayBuffer());
    if (createHash("sha256").update(data).digest("hex") !== digest)
      throw Error("checksum mismatch: " + name);
    await writeFile(join(cache, name), data);
  }
}
const model = JSON.parse(await readFile(join(cache, "model.gltf"), "utf8"));
// The preview uses studio materials. Omit the embedded one-pixel material lookup images.
model.materials = model.materials.map((m, i) => ({
  name: m.name || "detail_" + i,
}));
delete model.textures;
delete model.images;
const atlas = await readFile(texture);
const three = join(root, "node_modules/three");
const types = {
  ".js": "text/javascript",
  ".html": "text/html",
  ".wasm": "application/wasm",
};
const server = createServer(async (req, res) => {
  try {
    const path = new URL(req.url, "http://localhost").pathname;
    if (path === "/atlas.png") {
      res.setHeader("Content-Type", "image/png");
      return res.end(atlas);
    }
    if (path === "/model.gltf") {
      res.setHeader("Content-Type", "application/json");
      return res.end(JSON.stringify(model));
    }
    const files = {
      "/": join(root, "viewer.html"),
      "/studio.js": join(root, "studio.js"),
      "/Model3_High0.bin": join(cache, "Model3_High0.bin"),
    };
    const file =
      files[path] || (path.startsWith("/three/") && join(three, path.slice(7)));
    if (!file) {
      res.writeHead(404);
      return res.end();
    }
    const data = await readFile(file);
    res.setHeader(
      "Content-Type",
      types[extname(file)] || "application/octet-stream",
    );
    res.end(data);
  } catch {
    res.writeHead(404);
    res.end();
  }
});
await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
let browser;
try {
  browser = await puppeteer.launch({
    executablePath:
      process.env.CHROMIUM ||
      (process.env.PATH || "")
        .split(":")
        .map((dir) => join(dir, "chromium"))
        .find(existsSync),
    headless: true,
    args: [
      "--enable-unsafe-swiftshader",
      "--use-angle=swiftshader",
      "--disable-dev-shm-usage",
    ],
  });
  const page = await browser.newPage();
  page.on("pageerror", (e) => console.error(e));
  await page.setViewport({ width: 1040, height: 600, deviceScaleFactor: 1 });
  await page.goto("http://127.0.0.1:" + server.address().port, {
    waitUntil: "networkidle0",
  });
  await page.waitForFunction(() => window.studio || window.problem, {
    timeout: 90000,
  });
  const problem = await page.evaluate(() => window.problem);
  if (problem) throw Error(problem);
  if (process.env.EXPORT_SURFACE) {
    const tris = await page.evaluate(() => window.studio.surface());
    await writeFile(join(cache, "surface.json"), JSON.stringify(tris));
  }
  if (process.env.VERIFY_LAYOUT || texture === join(root, "Emma 2021.png")) {
    const layout = JSON.parse(await readFile(join(root, "layout.json")));
    const photos = JSON.parse(await readFile(join(root, "selection.json")));
    for (const item of layout) {
      const file = await readFile(join(root, "portraits", item.photo + ".png"));
      Object.assign(
        item,
        photos.find((p) => p.name === item.photo),
        { width: file.readUInt32BE(16), height: file.readUInt32BE(20) },
      );
    }
    const checks = await page.evaluate(
      (layout) => window.studio.verify(layout),
      layout,
    );
    await writeFile(
      join(cache, "alignment.json"),
      JSON.stringify(checks, null, 2),
    );
    const missed = checks.filter((c) => !c.ok);
    if (missed.length)
      throw Error(
        "face landmarks missed the target panel: " + JSON.stringify(missed),
      );
    console.log(
      checks.length + " facial landmarks landed on their intended paint panels",
    );
  }
  await mkdir(output, { recursive: true });
  const views = await page.evaluate(() => Object.keys(window.studio.views));
  for (const name of views) {
    const png = await page.evaluate((name) => window.studio.draw(name), name);
    await writeFile(
      join(output, name + ".png"),
      Buffer.from(png.split(",")[1], "base64"),
    );
  }
  const proof = await page.evaluate(async () => {
    const groups = [
      ["front-left", "front", "front-right"],
      ["left", "overhead", "right"],
      ["rear-left", "rear", "rear-right"],
    ];
    const tileW = 512,
      tileH = 296,
      gap = 12,
      inset = 24,
      header = 76,
      label = 32;
    const canvas = document.createElement("canvas");
    canvas.width = 2 * inset + 3 * tileW + 2 * gap;
    canvas.height = header + 3 * (tileH + label) + 2 * gap + inset;
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#f6f3ef";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = "#312d2c";
    ctx.font = "500 30px sans-serif";
    ctx.fillText("2021 model 3  /  wrap proof", inset, 48);
    ctx.font = "18px sans-serif";
    for (let row = 0; row < groups.length; row++)
      for (let col = 0; col < groups[row].length; col++) {
        const name = groups[row][col],
          x = inset + col * (tileW + gap),
          y = header + row * (tileH + label + gap);
        window.studio.draw(name, false);
        ctx.drawImage(document.querySelector("canvas"), x, y, tileW, tileH);
        ctx.fillText(name.replace("-", " "), x + 3, y + tileH + 23);
      }
    return canvas.toDataURL("image/png");
  });
  await writeFile(
    join(output, "proof.png"),
    Buffer.from(proof.split(",")[1], "base64"),
  );
  console.log(views.length + " views in " + output);
} finally {
  await browser?.close();
  server.close();
}
