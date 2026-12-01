import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { serveGallery } from "./server.mjs";

// Uses the browser's DevTools protocol, not a mocked DOM or authorization engine.
class Connection {
  nextId = 0;
  pending = new Map();
  errors = [];

  static async open(url) {
    const connection = new Connection();
    connection.socket = new WebSocket(url);
    await new Promise((accept, reject) => {
      connection.socket.onopen = accept;
      connection.socket.onerror = reject;
    });
    connection.socket.onmessage = ({ data }) => {
      const message = JSON.parse(data);
      if (message.method === "Runtime.exceptionThrown") {
        connection.errors.push(message.params.exceptionDetails);
      }
      if (message.method === "Runtime.consoleAPICalled" && message.params.type === "error") {
        connection.errors.push(message.params.args);
      }
      const pending = connection.pending.get(message.id);
      if (!pending) return;
      connection.pending.delete(message.id);
      clearTimeout(pending.timer);
      if (message.error) pending.reject(new Error(JSON.stringify(message.error)));
      else pending.accept(message.result);
    };
    return connection;
  }

  send(method, params = {}) {
    return new Promise((accept, reject) => {
      const id = ++this.nextId;
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`DevTools timed out: ${method}`));
      }, 10000);
      this.pending.set(id, { accept, reject, timer });
      this.socket.send(JSON.stringify({ id, method, params }));
    });
  }

  close() {
    this.socket.close();
    for (const { reject, timer } of this.pending.values()) {
      clearTimeout(timer);
      reject(new Error("Browser connection closed"));
    }
    this.pending.clear();
  }
}

async function removeProfile(directory) {
  // Chromium helpers and Windows scanners can hold the profile after process exit.
  for (let attempt = 0; ; attempt++) {
    try {
      await rm(directory, { recursive: true, force: true });
      return;
    } catch (error) {
      if (attempt >= 39 || !["EBUSY", "EPERM", "ENOTEMPTY"].includes(error.code)) throw error;
      await Bun.sleep(250);
    }
  }
}

// A reload acknowledgement can arrive while the old document is still interactive.
export async function reloadDocument(client) {
  const mainFrame = async () => (await client.send("Page.getFrameTree")).frameTree.frame;
  const previous = await mainFrame();
  await client.send("Page.reload", { loaderId: previous.loaderId });
  for (let attempt = 0; attempt < 400; attempt++) {
    const frame = await mainFrame();
    if (frame.id === previous.id && frame.loaderId && frame.loaderId !== previous.loaderId) return;
    await Bun.sleep(25);
  }
  throw new Error("Reload did not commit a new main document");
}

export async function closeBrowser(browser, child, server, directory, remove = removeProfile) {
  try {
    await browser.send("Browser.close");
  } catch (error) {
    if (child.exitCode === null) child.kill();
    throw error;
  } finally {
    try { browser.close(); }
    finally {
      try { await child.exited; }
      finally {
        try { server.stop(true); }
        finally { await remove(directory); }
      }
    }
  }
}

export async function startBrowser() {
  const executable = process.env.BROWSER_EXECUTABLE ?? Bun.which("google-chrome") ?? Bun.which("chromium") ?? Bun.which("chromium-browser");
  if (!executable) throw new Error("Set BROWSER_EXECUTABLE to an installed Chromium executable. See README.md.");
  const server = serveGallery({ root: process.env.GALLERY_ROOT ?? import.meta.dir });
  const directory = await mkdtemp(join(tmpdir(), "mizan-gallery-"));
  const child = Bun.spawn([executable, "--headless", "--no-sandbox", "--disable-gpu", "--remote-debugging-port=0", `--user-data-dir=${directory}`, "about:blank"], { stdout: "ignore", stderr: "ignore" });
  let browser;
  try {
    let port;
    for (let attempt = 0; attempt < 100; attempt++) {
      try {
        port = (await readFile(join(directory, "DevToolsActivePort"), "utf8")).split("\n")[0];
        if (port) break;
      } catch { /* Chromium has not written its debugging port yet. */ }
      if (child.exitCode !== null) throw new Error(`Chromium exited: ${child.exitCode}`);
      await Bun.sleep(100);
    }
    if (!port) throw new Error("Chromium did not start within 10 seconds");
    const info = await (await fetch(`http://127.0.0.1:${port}/json/version`)).json();
    browser = await Connection.open(info.webSocketDebuggerUrl);
    return {
      async page() {
        const { browserContextId } = await browser.send("Target.createBrowserContext");
        const { targetId } = await browser.send("Target.createTarget", { url: "about:blank", browserContextId });
        const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
        const target = targets.find((item) => item.id === targetId);
        const client = await Connection.open(target.webSocketDebuggerUrl);
        await client.send("Runtime.enable");
        await client.send("Page.enable");
        await client.send("Network.enable");
        // The gallery's optional web fonts must not make local tests depend on the internet.
        await client.send("Network.setBlockedURLs", { urls: ["https://*"] });
        // Screenshot capture hides scrollbars. Hide them before measuring to avoid reflow.
        await client.send("Emulation.setScrollbarsHidden", { hidden: true });
        await client.send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 1100, deviceScaleFactor: 1, mobile: false });
        const page = {
          errors: client.errors,
          async evaluate(expression) {
            const result = await client.send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
            if (result.exceptionDetails) throw new Error(JSON.stringify(result.exceptionDetails));
            return result.result.value;
          },
          async wait(expression) {
            for (let attempt = 0; attempt < 400; attempt++) {
              if (await page.evaluate(expression)) return;
              await Bun.sleep(25);
            }
            throw new Error(`Browser condition timed out: ${expression}; ${await page.evaluate("JSON.stringify({url:location.href,body:document.body?.innerText,html:document.documentElement?.outerHTML.slice(-500)})")}; errors: ${JSON.stringify(client.errors)}`);
          },
          async click(selector) {
            await page.evaluate(`document.querySelector(${JSON.stringify(selector)})?.scrollIntoView({block:'center',behavior:'instant'})`);
            await page.settle();
            const point = await page.evaluate(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el || el.disabled || !el.checkVisibility()) throw Error('Control unavailable: ' + ${JSON.stringify(selector)}); const r = el.getBoundingClientRect(); const x=r.x+r.width/2, y=r.y+r.height/2; if (!el.contains(document.elementFromPoint(x,y))) throw Error('Control obscured: ' + ${JSON.stringify(selector)}); return {x,y}; })()`);
            await client.send("Input.dispatchMouseEvent", { type: "mousePressed", button: "left", clickCount: 1, ...point });
            await client.send("Input.dispatchMouseEvent", { type: "mouseReleased", button: "left", clickCount: 1, ...point });
            await page.settle();
          },
          async fill(selector, value) {
            await page.evaluate(`(() => { const el=document.querySelector(${JSON.stringify(selector)}); el.focus(); el.value=${JSON.stringify(value)}; el.dispatchEvent(new Event('input',{bubbles:true})); })()`);
          },
          async change(selector, value) {
            await page.fill(selector, value);
            await page.evaluate(`document.querySelector(${JSON.stringify(selector)}).dispatchEvent(new Event('change',{bubbles:true}))`);
            await page.settle();
          },
          async settle() {
            await page.evaluate("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))");
          },
          async open() {
            await client.send("Page.navigate", { url: server.url.href });
            await page.wait("document.querySelectorAll('#cars-tbody tr[data-car-id]').length > 0 && document.querySelectorAll('#perm-summary li').length === 5");
            await page.evaluate("document.fonts.ready.then(() => true)");
            await page.settle();
          },
          async reload() {
            await reloadDocument(client);
            await page.wait("document.readyState === 'complete' && document.querySelectorAll('#cars-tbody tr[data-car-id]').length > 0");
            await page.evaluate("document.fonts.ready.then(() => true)");
            await page.settle();
          },
          async resize(width) {
            await client.send("Emulation.setDeviceMetricsOverride", { width, height: 1100, deviceScaleFactor: 1, mobile: false });
            await page.settle();
          },
          async screenshot(selector, path) {
            const clip = await page.evaluate(`(() => {const el=document.querySelector(${JSON.stringify(selector)}); el.scrollIntoView({block:'center'});const r=el.getBoundingClientRect();return {x:r.x+scrollX,y:r.y+scrollY,width:r.width,height:r.height,scale:1};})()`);
            const { data } = await client.send("Page.captureScreenshot", { format: "png", clip, captureBeyondViewport: true });
            await Bun.write(path, Buffer.from(data, "base64"));
          },
          async close() {
            client.close();
            await browser.send("Target.disposeBrowserContext", { browserContextId });
          },
        };
        return page;
      },
      async close() {
        await closeBrowser(browser, child, server, directory);
      },
    };
  } catch (error) {
    browser?.close();
    child.kill();
    await child.exited;
    server.stop(true);
    await removeProfile(directory);
    throw error;
  }
}
