import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { serveGallery } from "./server.mjs";

const DEFAULT_TIMEOUT_MS = 10_000;

function waitFor(promise, timeoutMs) {
  let timer;
  return Promise.race([
    Promise.resolve(promise).then(() => true),
    new Promise((resolve) => { timer = setTimeout(() => resolve(false), timeoutMs); }),
  ]).finally(() => clearTimeout(timer));
}

function withTimeout(promise, timeoutMs, message) {
  let timer;
  return Promise.race([
    Promise.resolve(promise),
    new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(message)), timeoutMs); }),
  ]).finally(() => clearTimeout(timer));
}

// Uses the browser's DevTools protocol, not a mocked DOM or authorization engine.
export class Connection {
  nextId = 0;
  pending = new Map();
  errors = [];

  static async open(url, { timeoutMs = DEFAULT_TIMEOUT_MS, createSocket = (address) => new WebSocket(address) } = {}) {
    const connection = new Connection();
    connection.socket = createSocket(url);
    let timer;
    try {
      await new Promise((accept, reject) => {
        const fail = (error) => reject(error instanceof Error ? error : new Error("WebSocket connection failed"));
        connection.socket.onopen = accept;
        connection.socket.onerror = fail;
        connection.socket.onclose = () => fail(new Error("WebSocket closed before opening"));
        timer = setTimeout(() => reject(new Error("WebSocket connection timed out")), timeoutMs);
      });
    } catch (error) {
      try { connection.socket.close(); }
      catch (closeError) { throw new AggregateError([error, closeError], "WebSocket handshake and socket cleanup failed"); }
      throw error;
    } finally {
      clearTimeout(timer);
    }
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

  send(method, params = {}, { timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
    return new Promise((accept, reject) => {
      const id = ++this.nextId;
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`DevTools timed out: ${method}`));
      }, timeoutMs);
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
export async function reloadDocument(client, { timeoutMs = DEFAULT_TIMEOUT_MS, pollIntervalMs = 25, sleep = Bun.sleep } = {}) {
  const deadline = Date.now() + timeoutMs;
  const send = (method, params = {}) => {
    const remaining = deadline - Date.now();
    if (remaining <= 0) throw new Error("Reload did not commit a new main document before timeout");
    return client.send(method, params, { timeoutMs: remaining });
  };
  const mainFrame = async () => (await send("Page.getFrameTree")).frameTree.frame;
  const previous = await mainFrame();
  if (!previous.id || !previous.loaderId) throw new Error("Reload main frame has no loader ID");
  await send("Page.reload", { loaderId: previous.loaderId });
  do {
    const frame = await mainFrame();
    if (frame.id === previous.id && frame.loaderId && frame.loaderId !== previous.loaderId) return;
    if (Date.now() >= deadline) break;
    await sleep(Math.min(pollIntervalMs, Math.max(0, deadline - Date.now())));
  } while (Date.now() < deadline);
  throw new Error("Reload did not commit a new main document");
}

export async function closeBrowser(browser, child, server, directory, remove = removeProfile, { timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
  const errors = [];
  const attempt = async (cleanup) => {
    try { await cleanup(); }
    catch (error) { errors.push(error); }
  };

  if (browser) {
    await attempt(() => browser.send("Browser.close"));
    await attempt(() => browser.close());
  }
  if (child && child.exitCode === null) {
    let exited = false;
    try { exited = await waitFor(child.exited, timeoutMs); }
    catch (error) { errors.push(error); exited = true; }
    exited ||= child.exitCode !== null;
    if (!exited) {
      await attempt(() => child.kill("SIGKILL"));
      try { exited = await waitFor(child.exited, timeoutMs); }
      catch (error) { errors.push(error); exited = true; }
      exited ||= child.exitCode !== null;
      if (!exited) errors.push(new Error("Chromium did not exit after forced termination"));
    }
  }
  if (server) await attempt(() => server.stop(true));
  if (directory) await attempt(() => remove(directory));

  if (errors.length === 1) throw errors[0];
  if (errors.length > 1) throw new AggregateError(errors, "Browser cleanup failed");
}

export async function startBrowser({
  connect = (url) => Connection.open(url),
  serve = serveGallery,
  createProfile = () => mkdtemp(join(tmpdir(), "mizan-gallery-")),
  spawn = (...args) => Bun.spawn(...args),
  readDebugPort = (path) => readFile(join(path, "DevToolsActivePort"), "utf8"),
  fetchVersion = async (port, timeoutMs) => (await fetch(`http://127.0.0.1:${port}/json/version`, { signal: AbortSignal.timeout(timeoutMs) })).json(),
  fetchTargets = async (port) => (await fetch(`http://127.0.0.1:${port}/json/list`)).json(),
  executable = process.env.BROWSER_EXECUTABLE ?? Bun.which("google-chrome") ?? Bun.which("chromium") ?? Bun.which("chromium-browser"),
  remove = removeProfile,
  startupTimeoutMs = DEFAULT_TIMEOUT_MS,
  exitTimeoutMs = DEFAULT_TIMEOUT_MS,
} = {}) {
  if (!executable) throw new Error("Set BROWSER_EXECUTABLE to an installed Chromium executable. See README.md.");
  const server = serve({ root: process.env.GALLERY_ROOT ?? import.meta.dir });
  let directory;
  let child;
  let browser;
  try {
    const startupDeadline = Date.now() + startupTimeoutMs;
    const remainingStartupTime = () => Math.max(0, startupDeadline - Date.now());
    const duringStartup = (operation) => withTimeout(operation, remainingStartupTime(), "Chromium startup timed out");
    directory = await duringStartup(createProfile());
    child = spawn([executable, "--headless", "--no-sandbox", "--disable-gpu", "--remote-debugging-port=0", `--user-data-dir=${directory}`, "about:blank"], { stdout: "ignore", stderr: "ignore" });
    let port;
    for (let attempt = 0; attempt < 100 && remainingStartupTime() > 0; attempt++) {
      try {
        port = (await duringStartup(readDebugPort(directory))).split("\n")[0];
        if (port) break;
      } catch (error) {
        if (remainingStartupTime() <= 0) throw new Error("Chromium startup timed out", { cause: error });
      }
      if (child.exitCode !== null) throw new Error(`Chromium exited: ${child.exitCode}`);
      await duringStartup(Bun.sleep(Math.min(100, remainingStartupTime())));
    }
    if (!port) throw new Error("Chromium did not start before the startup deadline");
    const info = await duringStartup(fetchVersion(port, remainingStartupTime()));
    browser = await duringStartup(connect(info.webSocketDebuggerUrl, { timeoutMs: remainingStartupTime() }));
    return {
      async page() {
        let browserContextId;
        let client;
        try {
          ({ browserContextId } = await browser.send("Target.createBrowserContext"));
          const { targetId } = await browser.send("Target.createTarget", { url: "about:blank", browserContextId });
          const targets = await fetchTargets(port);
          const target = targets.find((item) => item.id === targetId);
          if (!target?.webSocketDebuggerUrl) throw new Error("Chromium did not expose the new page target");
          client = await connect(target.webSocketDebuggerUrl, { timeoutMs: startupTimeoutMs });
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
        } catch (error) {
          const cleanupErrors = [];
          try { client?.close(); } catch (cleanupError) { cleanupErrors.push(cleanupError); }
          if (browserContextId) {
            try { await browser.send("Target.disposeBrowserContext", { browserContextId }); }
            catch (cleanupError) { cleanupErrors.push(cleanupError); }
          }
          if (cleanupErrors.length) throw new AggregateError([error, ...cleanupErrors], "Browser page setup and cleanup failed");
          throw error;
        }
      },
      async close() {
        await closeBrowser(browser, child, server, directory, remove, { timeoutMs: exitTimeoutMs });
      },
    };
  } catch (error) {
    try {
      await closeBrowser(browser, child, server, directory, remove, { timeoutMs: exitTimeoutMs });
    } catch (cleanupError) {
      throw new AggregateError([error, cleanupError], "Browser startup and cleanup failed");
    }
    throw error;
  }
}
