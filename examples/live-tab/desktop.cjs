const { execFileSync } = require("node:child_process");
const assert = require("node:assert/strict");

function bb(...args) {
  return JSON.parse(
    execFileSync(
      "bb",
      args.includes("--")
        ? args.toSpliced(args.indexOf("--"), 0, "--json")
        : [...args, "--json"],
      {
        encoding: "utf8",
        maxBuffer: 3000000,
        timeout: 25000,
      },
    ),
  );
}

module.exports = function desktop(host, instance, html) {
  assert(host && instance, "Supply a machine ID and desktop instance ID");
  assert(
    bb("browser", "instances", "--host", host).instances.some(
      (d) => d.instanceId === instance,
    ),
  );
  let terminal, session;
  const close = () => {
    try {
      if (session) bb("browser-automation", "close", session);
    } finally {
      if (terminal) bb("terminal", "close", terminal, "--if-clean");
    }
  };
  try {
    const fixture = `const server=require("node:http").createServer((req,res)=>{
      if(req.url!=="/sample"){res.writeHead(404).end();return;}
      res.writeHead(200,{"content-type":"text/html; charset=utf-8"}).end(Buffer.from("${html.toString("base64")}","base64"))
    });server.listen(0,"127.0.0.1",()=>console.log("Fixture listening "+server.address().port));setTimeout(()=>process.exit(),180000)`;
    const started = bb(
      "terminal",
      "run",
      "--machine",
      host,
      "--title",
      "Live tab fixture",
      "--regex",
      "Fixture listening [0-9]+",
      "--timeout",
      "10s",
      "--",
      "node",
      "-e",
      fixture,
    );
    terminal = started.terminalId;
    console.log("Sample terminal", terminal);
    const port = started.output.match(/Fixture listening (\d+)/)?.[1];
    assert(
      port && started.hostId === host,
      "The disposable server did not start",
    );
    const url = "http://127.0.0.1:" + port + "/sample";
    const opened = bb(
      "browser-automation",
      "open",
      "--backend",
      "desktop",
      "--machine",
      host,
      "--desktop",
      instance,
    );
    session = opened.id;
    console.log("Sample session", session);
    assert(session && opened.hostId === host, "Expected a new desktop session");
    const run = (script, initial = false) => {
      const target = JSON.stringify(url);
      const response = bb(
        "browser-automation",
        "run",
        session,
        "--script",
        'const p=await browser.getPage("main");' +
          (initial ? "await p.goto(" + target + ");" : "") +
          "if(await p.url()!==" +
          target +
          ')throw Error("Sample page closed");' +
          script,
      );
      assert.equal(response.hostId, host);
      assert.equal(response.exitCode, 0);
      return response;
    };
    const layout = run(
      'console.log(JSON.stringify(await p.evaluate(()=>{const b=document.querySelector("button").getBoundingClientRect();return {x:b.x,y:b.y,width:b.width,height:b.height,w:innerWidth,h:innerHeight}})))',
      true,
    );
    const box = JSON.parse(layout.text);
    assert(box.w > 0 && box.h > 0);
    return {
      box,
      close,
      capture() {
        const result = run(
          'await p.shot({type:"jpeg",maxEdge:960,quality:70});undefined',
        );
        const file = bb("file", "read", result.images[0].path, "--host", host);
        assert.equal(file.contentEncoding, "base64");
        return Buffer.from(file.content, "base64");
      },
      save(x, y) {
        const snapshot = run("console.log(await p.snapshot())").text;
        const ref = snapshot.match(/button "Save changes" \[ref=(e\d+)\]/)?.[1];
        assert(ref);
        const result = run(
          "if(!await p.evaluate(()=>document.elementFromPoint(" +
            x +
            "," +
            y +
            ')===document.querySelector("button")))throw Error("Layout changed");await p.click("ref/' +
            ref +
            '");console.log(await p.snapshot())',
        );
        assert(result.text.includes("Saved once"));
      },
    };
  } catch (error) {
    console.warn(
      "If startup timed out, check bb browser-automation list and bb terminal list --machine",
      host,
    );
    close();
    throw error;
  }
};
