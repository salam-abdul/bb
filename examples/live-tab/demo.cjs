const { chromium } = require(
  process.cwd() + "/tests/render-invariants/node_modules/playwright-core",
);
const { createServer } = require("node:http");
const { once } = require("node:events");
const { isIPv4 } = require("node:net");
const { readFileSync, mkdtempSync } = require("node:fs");
const assert = require("node:assert/strict");
const host = process.env.DEMO_HOST || "127.0.0.1";
const peer = process.env.DEMO_PEER || "127.0.0.1";
const tailnet = (ip) =>
  isIPv4(ip) &&
  ip.split(".")[0] === "100" &&
  Number(ip.split(".")[1]) >= 64 &&
  Number(ip.split(".")[1]) < 128;
assert(
  (host === "127.0.0.1" && peer === host) ||
    (tailnet(host) && tailnet(peer) && peer !== host),
);
const native = process.argv[2] === "--desktop";
if (native)
  assert.equal(
    host,
    "127.0.0.1",
    "Desktop checks run only with a local test viewer",
  );
const viewer = readFileSync(__dirname + "/viewer.html");
const source = readFileSync(__dirname + "/source.html");
async function run() {
  const launching = chromium.launch({
    handleSIGINT: false,
    handleSIGHUP: false,
    handleSIGTERM: false,
    args: ["--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1"],
  });
  let visits = 0,
    frames = 0,
    taps = 0;
  const local = createServer((req, res) => {
    if (req.url !== "/" || req.method !== "GET")
      return res.writeHead(404).end();
    visits++;
    res
      .writeHead(200, { "Content-Type": "text/html; charset=utf-8" })
      .end(source);
  });
  let relay, remote;
  let stopping;
  const cleanup = async () => {
    relay?.close();
    relay?.closeAllConnections();
    local.close();
    local.closeAllConnections();
    try {
      remote?.close();
    } finally {
      await (await launching).close();
    }
  };
  const stop = () => (stopping ??= cleanup());
  const interrupt = () => {
    stop().then(
      () => process.exit(130),
      (error) => {
        console.error(error);
        process.exit(1);
      },
    );
  };
  for (const signal of ["SIGINT", "SIGHUP", "SIGTERM"])
    process.on(signal, interrupt);
  try {
    const browser = await launching;
    if (stopping) return;
    let page, box, origin;
    if (native) {
      remote = require("./desktop.cjs")(
        process.argv[3],
        process.argv[4],
        source,
      );
      box = remote.box;
    } else {
      local.listen(0, "127.0.0.1");
      await once(local, "listening");
      origin = "http://127.0.0.1:" + local.address().port + "/";
      page = await browser.newPage({
        viewport: { width: 720, height: 480 },
        serviceWorkers: "block",
      });
      await page.route("**/*", (r) =>
        r.request().url() === origin ? r.continue() : r.abort(),
      );
      await page.goto(origin);
      box = await page.getByRole("button").boundingBox();
    }
    const width = box.w ?? 720,
      height = box.h ?? 480;
    const viewerPage = viewer
      .toString()
      .replace(
        'width="720" height="480"',
        'width="' + width + '" height="' + height + '"',
      );
    const start = performance.now();
    let busy = false,
      controller = null,
      expires = 0,
      lastFrame = 0;
    const capture = async () => {
      if (remote) {
        frames++;
        return remote.capture();
      }
      assert.equal(page.url(), origin);
      const jpg = await page.screenshot({ type: "jpeg", quality: 72 });
      frames++;
      return jpg;
    };
    let address;
    relay = createServer(async (req, res) => {
      const reject = (code) => res.writeHead(code).end();
      if (req.socket.remoteAddress !== peer) {
        console.warn("Wrong peer");
        return reject(403);
      }
      if (req.headers.host !== address) {
        console.warn("Wrong host");
        return reject(403);
      }
      res.setHeader("Cache-Control", "no-store");
      res.setHeader(
        "Content-Security-Policy",
        "default-src 'none'; frame-ancestors 'none'; img-src blob:; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'",
      );
      res.setHeader("Referrer-Policy", "no-referrer");
      if (req.method === "GET" && req.url === "/")
        return res
          .writeHead(200, { "Content-Type": "text/html; charset=utf-8" })
          .end(viewerPage);
      if (req.method !== "POST" || req.headers.origin !== "http://" + address) {
        console.warn("Wrong method or origin");
        return reject(403);
      }
      if (
        req.headers["transfer-encoding"] ||
        (req.headers["content-length"] ?? "0") !== "0"
      ) {
        console.warn("Unexpected body");
        return reject(403);
      }
      const id = req.headers["x-demo"];
      if (typeof id !== "string" || !/^\d{1,16}$/.test(id)) {
        console.warn("Missing viewer ID");
        return reject(403);
      }
      if (
        req.url === "/save" &&
        (controller !== id || Date.now() >= expires || taps)
      )
        return reject(409);
      if (busy) return reject(429);
      busy = true;
      try {
        if (Date.now() >= expires) controller = null;
        if (req.url === "/take" && (!controller || controller === id)) {
          controller = id;
          expires = Date.now() + 5000;
          return res.writeHead(204).end();
        }
        if (req.url === "/release" && controller === id) {
          controller = null;
          return res.writeHead(204).end();
        }
        if (req.url === "/frame") {
          if (Date.now() - lastFrame < 200) return reject(429);
          lastFrame = Date.now();
          const jpg = await capture();
          if (frames === 1) console.log("First frame sent");
          if (controller === id) expires = Date.now() + 5000;
          res.setHeader("X-Control", controller === id ? "yes" : "no");
          return res.writeHead(200, { "Content-Type": "image/jpeg" }).end(jpg);
        }
        if (req.url === "/save" && controller === id && !taps) {
          const x = Number(req.headers["x-tap-x"]) * width,
            y = Number(req.headers["x-tap-y"]) * height;
          if (!(
            x >= box.x &&
            x <= box.x + box.width &&
            y >= box.y &&
            y <= box.y + box.height
          ))
            return reject(400);
          if (remote) remote.save(x, y);
          else {
            await page.mouse.click(x, y);
            await page
              .getByText("Saved once", { exact: true })
              .waitFor({ timeout: 1200 });
          }
          taps++;
          controller = null;
          console.log("Saved once in the original page", {
            ...(remote ? { desktop: true } : { visits }),
            frames,
            taps,
          });
          return res.writeHead(204).end();
        }
        return reject(409);
      } catch (error) {
        if (native) console.error(error.message);
        reject(500);
      } finally {
        busy = false;
      }
    });
    relay.listen(0, host);
    await once(relay, "listening");
    address = host + ":" + relay.address().port;
    console.log("http://" + address + "/");
    if (host !== "127.0.0.1") {
      await new Promise((resolve) => setTimeout(resolve, 900000));
      console.log("Demo finished", { visits, frames, taps });
      return;
    }
    const phone = await browser.newPage({
      viewport: { width: 390, height: 844 },
      isMobile: true,
      hasTouch: true,
    });
    const output = mkdtempSync(require("node:os").tmpdir() + "/live-tab-");
    console.log("Screenshots", output);
    await phone.goto("http://" + address + "/");
    await phone.waitForFunction(
      () => document.querySelector("canvas").dataset.frames >= 4,
    );
    await phone.screenshot({ path: output + "/viewer.png" });
    const canvas = await phone.locator("canvas").boundingBox();
    const tap = () =>
      phone.touchscreen.tap(
        canvas.x + ((box.x + box.width / 2) * canvas.width) / width,
        canvas.y + ((box.y + box.height / 2) * canvas.height) / height,
      );
    const denied = await phone.evaluate(
      async ({ x, y }) => {
        const response = await fetch("/save", {
          method: "POST",
          headers: {
            "X-Demo": "1234",
            "X-Tap-X": String(x),
            "X-Tap-Y": String(y),
          },
        });
        return response.status;
      },
      {
        x: (box.x + box.width / 2) / width,
        y: (box.y + box.height / 2) / height,
      },
    );
    assert.equal(denied, 409);
    await tap();
    assert.equal(taps, 0);
    const button = phone.getByRole("button", { name: "Take control" });
    await button.tap();
    await phone.getByRole("button", { name: "Release control" }).waitFor();
    const before = frames;
    await tap();
    await button.waitFor({ timeout: 20000 });
    await phone.waitForFunction(
      (min) => Number(document.querySelector("canvas").dataset.frames) >= min,
      before + 2,
    );
    await phone.screenshot({ path: output + "/saved.png" });
    assert.equal(taps, 1);
    if (!remote) assert.equal(visits, 1);
    assert(frames >= 5);
    console.log("Elapsed ms", Math.round(performance.now() - start));
    console.log("Verified read-only, control, tap and release", {
      ...(remote ? { desktop: true } : { visits }),
      frames,
      taps,
    });
  } finally {
    await stop();
  }
}
run().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
