// From the project directory, with the built panel served on loopback (see README).
// Requires Node 22+ and Chromium. The temporary browser profile belongs to this test.
import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const temp = await mkdtemp(join(tmpdir(), "hp9815-test-"));
const browser = spawn(
  process.env.CHROMIUM || "chromium",
  [
    "--headless",
    "--disable-gpu",
    "--no-first-run",
    "--remote-debugging-port=0",
    "--user-data-dir=" + temp,
    "about:blank",
  ],
  { stdio: "ignore" },
);
const closed = once(browser, "close");
const deadline = AbortSignal.timeout(210_000);
let ws;
async function until(f, description) {
  while (!deadline.aborted && browser.exitCode === null) {
    const value = await f();
    if (value) return value;
    await delay(60);
  }
  throw Error("Timed out waiting for " + description);
}
try {
  const port = await until(async () => {
    try {
      return (await readFile(join(temp, "DevToolsActivePort"), "utf8")).split(
        "\n",
      )[0];
    } catch (e) {
      if (e.code !== "ENOENT") throw e;
    }
  }, "Chromium debugging port");
  const targets = await (
    await fetch("http://127.0.0.1:" + port + "/json/list")
  ).json();
  ws = new WebSocket(
    targets.find((t) => t.type === "page").webSocketDebuggerUrl,
  );
  await once(ws, "open");
  const pending = new Map();
  let id = 0;
  ws.onmessage = (event) => {
    const msg = JSON.parse(event.data);
    if (!pending.has(msg.id)) return;
    const { resolve, reject } = pending.get(msg.id);
    pending.delete(msg.id);
    if (msg.error) reject(Error(msg.error.message));
    else resolve(msg.result);
  };
  function command(method, params) {
    return new Promise((resolve, reject) => {
      pending.set(++id, { resolve, reject });
      ws.send(JSON.stringify({ id, method, params }));
    });
  }
  async function evaluate(expression) {
    const value = await command("Runtime.evaluate", {
      expression,
      returnByValue: true,
    });
    if (value.exceptionDetails)
      throw Error(
        value.exceptionDetails.exception?.description ||
          value.exceptionDetails.text,
      );
    return value.result.value;
  }
  const click = (selector) =>
    evaluate(
      "document.querySelector(" + JSON.stringify(selector) + ").click()",
    );
  const status = (contains) =>
    until(
      () =>
        evaluate(
          'document.querySelector("#status")?.textContent.includes(' +
            JSON.stringify(contains) +
            ")",
        ),
      contains,
    );
  await command("Page.navigate", {
    url: process.env.WEB_URL || "http://127.0.0.1:9815/",
  });
  const cases = [
    ["fizz", ["fizzbuzz"], 1000],
    ["emma", ["emma"], 370, [150, 180]],
    [
      "expanded",
      ["examples/emma-expanded.txt", "--expanded"],
      1510,
      [318, 370],
    ],
    ["emma-dots", ["emma-dots"], 362, [192, 176]],
    ["diag", ["diagnostic", "--key", "27"], 20],
  ];
  for (const [name, args, height, joinedSize] of cases) {
    const started = performance.now();
    if (name !== "fizz") {
      await evaluate(
        'document.querySelector("#sample").value=' +
          JSON.stringify(name) +
          ';document.querySelector("#sample").dispatchEvent(new Event("change"))',
      );
      if (name !== "diag") await click("#run");
    }
    if (name === "fizz") {
      const track = () =>
        evaluate('document.querySelector("#paper-track")?.style.height');
      await until(
        async () => parseFloat(await track()) > 180,
        "running paper roll",
      );
      const pos = () => evaluate('document.querySelector("#slip").scrollTop');
      assert.ok((await pos()) > 0, "paper follows new output");
      const center = await evaluate(
        '(() => {const r = document.querySelector("#slip").getBoundingClientRect(); return {x:r.x+r.width/2, y:r.y+r.height/2};})()',
      );
      await command("Input.dispatchMouseEvent", {
        type: "mouseWheel",
        ...center,
        deltaY: -1000,
        deltaX: 0,
      });
      await until(async () => (await pos()) === 0, "wheel scroll to beginning");
      await delay(70);
      const earlier = await evaluate(
        'document.querySelector("#strip").toDataURL()',
      );
      const length = parseFloat(await track());
      await until(
        async () => parseFloat(await track()) > length + 18,
        "paper prints while reading",
      );
      assert.equal(await pos(), 0);
      assert.equal(
        await evaluate('document.querySelector("#strip").toDataURL()'),
        earlier,
      );
      await evaluate(
        'const slip = document.querySelector("#slip"); slip.scrollTop = slip.scrollHeight',
      );
      const oldPos = await pos();
      await until(
        async () => (await pos()) > oldPos + 5,
        "paper resumes following",
      );
    }
    if (name === "diag") {
      await status("halted");
      await click('[data-cmd="5"]');
      await status("halted");
    } else if (name === "emma-dots") await status("halted");
    else await status("End");
    if (name === "fizz") {
      const seconds = (performance.now() - started) / 1000;
      assert.ok(seconds >= 32, "100 lines took only " + seconds + " s");
      console.log(
        "100 FizzBuzz lines took",
        seconds.toFixed(2),
        "s on the live clock",
      );
    }
    await click("#paper-open");
    const readRoll = () =>
      evaluate(`(() => {
      const c = document.querySelector("#roll");
      const rgba = c.getContext("2d").getImageData(0, 0, c.width, c.height).data;
      const stride = Math.ceil(c.width / 8);
      const bytes = new Uint8Array(stride * c.height);
      for (let i = 0; i < c.width * c.height; i++)
        if (rgba[i * 4] < 120) {
          const x = i % c.width, y = Math.floor(i / c.width);
          bytes[y * stride + (x >> 3)] |= 128 >> (x % 8);
        }
      return [c.width, c.height, btoa(Array.from(bytes, b => String.fromCharCode(b)).join(""))];
    })()`);
    const raster = await readRoll();
    assert.deepEqual(raster.slice(0, 2), [96, height]);
    const pbm = join(temp, name + ".pbm");
    execFileSync(
      process.env.HP9815 || "target/release/hp9815",
      [...args, "--fast", "--paper", pbm],
      { stdio: "pipe" },
    );
    assert.deepEqual(
      Buffer.concat([
        Buffer.from("P4\n96 " + height + "\n"),
        Buffer.from(raster[2], "base64"),
      ]),
      await readFile(pbm),
    );
    if (joinedSize) {
      await click("#join");
      const joined = await readRoll();
      assert.deepEqual(joined.slice(0, 2), joinedSize);
      const [width, height] = joinedSize;
      const stride = Math.ceil(width / 8);
      const expected = Buffer.alloc(stride * height);
      const roll = Buffer.from(raster[2], "base64");
      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
          const strip = Math.floor(x / 96);
          const paperY = strip * (height + 10) + y;
          if (roll[paperY * 12 + Math.floor((x % 96) / 8)] & (128 >> x % 8))
            expected[y * stride + (x >> 3)] |= 128 >> x % 8;
        }
      }
      assert.deepEqual(Buffer.from(joined[2], "base64"), expected);
      await click("#join");
    }
    console.log(name, height, "raster rows match the native printout");
    await click("#close");
  }
  const select = (id, value) =>
    evaluate(
      "document.querySelector(" +
        JSON.stringify(id) +
        ").value=" +
        JSON.stringify(value) +
        ";document.querySelector(" +
        JSON.stringify(id) +
        ').dispatchEvent(new Event("change"))',
    );
  // The physical thumbwheel advances the roll with the printer switched off.
  await select("#printer-switch", "OFF");
  await click("#advance");
  await click("#paper-open");
  assert.equal(await evaluate('document.querySelector("#roll").height'), 30);
  await click("#close");
  await select("#paper-supply", "empty");
  await click("#advance");
  await status("OUT OF PAPER");
  await select("#printer-switch", "NORM");
  await select("#sample", "fizz");
  await click("#run");
  await status("OUT OF PAPER");
  await select("#paper-supply", "loaded");
  await until(
    () =>
      evaluate(
        'document.querySelector("#digits").getAttribute("aria-label").includes("----------------")',
      ),
    "140 ms busy display",
  );
  await click("#paper-open");
  await until(
    () => evaluate('document.querySelector("#roll").height >= 10'),
    "printing resumes after refill",
  );
  console.log(
    "manual wheel, paper-out sensor, refill and busy display verified",
  );
} finally {
  ws?.close();
  browser.kill("SIGTERM");
  await closed;
  await rm(temp, { recursive: true, force: true, maxRetries: 4 });
}
