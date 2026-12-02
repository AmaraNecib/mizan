import { mkdtempSync } from "node:fs";
import { readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { serveGallery } from "./server.mjs";

const DEFAULT_TIMEOUT_MS = 10_000;
const BROWSER_SHUTDOWN_TIMEOUT_MS = 15_000;
const systemTimers = {
  now: () => Date.now(),
  setTimeout: (callback, delay) => setTimeout(callback, delay),
  clearTimeout: (timer) => clearTimeout(timer),
  sleep: (delay) => Bun.sleep(delay),
};

function waitFor(promise, timeoutMs, timers = systemTimers) {
  let timer;
  return Promise.race([
    Promise.resolve(promise).then(() => true),
    new Promise((resolve) => { timer = timers.setTimeout(() => resolve(false), timeoutMs); }),
  ]).finally(() => timers.clearTimeout(timer));
}

function withTimeout(promise, timeoutMs, message, timers = systemTimers) {
  let timer;
  return Promise.race([
    Promise.resolve(promise),
    new Promise((_, reject) => { timer = timers.setTimeout(() => reject(new Error(message)), timeoutMs); }),
  ]).finally(() => timers.clearTimeout(timer));
}

// Uses the browser's DevTools protocol, not a mocked DOM or authorization engine.
export class Connection {
  nextId = 0;
  pending = new Map();
  errors = [];

  static async open(url, { timeoutMs = DEFAULT_TIMEOUT_MS, createSocket = (address) => new WebSocket(address), timers = systemTimers } = {}) {
    const connection = new Connection();
    connection.timers = timers;
    connection.socket = createSocket(url);
    let timer;
    try {
      await new Promise((accept, reject) => {
        const fail = (error) => reject(error instanceof Error ? error : new Error("WebSocket connection failed"));
        connection.socket.onopen = accept;
        connection.socket.onerror = fail;
        connection.socket.onclose = () => fail(new Error("WebSocket closed before opening"));
        timer = timers.setTimeout(() => reject(new Error("WebSocket connection timed out")), timeoutMs);
      });
    } catch (error) {
      try { connection.socket.close(); }
      catch (closeError) { throw new AggregateError([error, closeError], "WebSocket handshake and socket cleanup failed"); }
      throw error;
    } finally {
      timers.clearTimeout(timer);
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
      pending.timers.clearTimeout(pending.timer);
      if (message.error) pending.reject(new Error(JSON.stringify(message.error)));
      else pending.accept(message.result);
    };
    return connection;
  }

  send(method, params = {}, { timeoutMs = DEFAULT_TIMEOUT_MS, timers = this.timers ?? systemTimers } = {}) {
    return new Promise((accept, reject) => {
      const id = ++this.nextId;
      const timer = timers.setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`DevTools timed out: ${method}`));
      }, timeoutMs);
      this.pending.set(id, { accept, reject, timer, timers });
      try { this.socket.send(JSON.stringify({ id, method, params })); }
      catch (error) {
        this.pending.delete(id);
        timers.clearTimeout(timer);
        reject(error);
      }
    });
  }

  close() {
    let socketError;
    try { this.socket.close(); }
    catch (error) { socketError = error; }

    const pendingRequests = [...this.pending.values()];
    this.pending.clear();
    const cleanupErrors = [];
    for (const { reject, timer, timers } of pendingRequests) {
      try { timers.clearTimeout(timer); }
      catch (error) { cleanupErrors.push(error); }
      reject(new Error("Browser connection closed"));
    }

    if (socketError && cleanupErrors.length) throw new AggregateError([socketError, ...cleanupErrors], "Browser socket cleanup failed");
    if (socketError) throw socketError;
    if (cleanupErrors.length === 1) throw cleanupErrors[0];
    if (cleanupErrors.length > 1) throw new AggregateError(cleanupErrors, "Browser request cleanup failed");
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
export async function reloadDocument(client, { timeoutMs = DEFAULT_TIMEOUT_MS, pollIntervalMs = 25, sleep, timers = systemTimers } = {}) {
  sleep ??= timers.sleep;
  const deadline = timers.now() + timeoutMs;
  const send = (method, params = {}) => {
    const remaining = deadline - timers.now();
    if (remaining <= 0) throw new Error("Reload did not commit a new main document before timeout");
    return client.send(method, params, { timeoutMs: remaining, timers });
  };
  const mainFrame = async () => (await send("Page.getFrameTree")).frameTree.frame;
  const previous = await mainFrame();
  if (!previous.id || !previous.loaderId) throw new Error("Reload main frame has no loader ID");
  await send("Page.reload", { loaderId: previous.loaderId });
  do {
    const frame = await mainFrame();
    if (frame.id === previous.id && frame.loaderId && frame.loaderId !== previous.loaderId) return;
    if (timers.now() >= deadline) break;
    await sleep(Math.min(pollIntervalMs, Math.max(0, deadline - timers.now())));
  } while (timers.now() < deadline);
  throw new Error("Reload did not commit a new main document");
}

export async function closeBrowser(browser, child, server, directory, remove = removeProfile, { timeoutMs = DEFAULT_TIMEOUT_MS, timers = systemTimers } = {}) {
  const errors = [];
  const deadline = timers.now() + timeoutMs;
  const cleanupReserveMs = Math.max(2, Math.floor(timeoutMs / 10));
  const remaining = () => Math.max(0, deadline - timers.now());
  const remainingForProcess = () => Math.max(0, remaining() - cleanupReserveMs);
  const attempt = async (cleanup) => {
    try { await cleanup(); }
    catch (error) { errors.push(error); }
  };
  const bounded = (stage, operation, budget = remaining()) => {
    if (budget <= 0 || remaining() <= 0) {
      return Promise.reject(new Error(`Chromium shutdown deadline expired before ${stage}`));
    }
    return withTimeout(operation(), Math.min(budget, remaining()), `Chromium shutdown timed out during ${stage}`, timers);
  };

  if (browser) {
    const closeBudget = Math.min(10_000, Math.ceil(timeoutMs * 2 / 3), remainingForProcess());
    await attempt(() => bounded("Browser.close", () => browser.send("Browser.close", {}, { timeoutMs: closeBudget, timers }), closeBudget));
    await attempt(() => browser.close());
  }
  let processStopped = !child || child.exitCode !== null;
  if (child && !processStopped) {
    const gracefulExitBudget = Math.ceil(remainingForProcess() / 2);
    try { processStopped = await waitFor(child.exited, gracefulExitBudget, timers); }
    catch (error) { errors.push(error); }
    processStopped ||= child.exitCode !== null;
    if (!processStopped) {
      await attempt(() => child.kill("SIGKILL"));
      try { processStopped = await waitFor(child.exited, remainingForProcess(), timers); }
      catch (error) { errors.push(error); }
      processStopped ||= child.exitCode !== null;
      if (!processStopped) errors.push(new Error(`Chromium did not exit after forced termination; profile retained at ${directory}`));
    }
  }
  if (server) await attempt(() => bounded("server stop", () => server.stop(true), Math.floor(remaining() / 2)));
  if (directory && processStopped) await attempt(() => bounded("profile removal", () => remove(directory)));

  if (errors.length === 1) throw errors[0];
  if (errors.length > 1) throw new AggregateError(errors, "Browser cleanup failed");
}

export async function startBrowser({
  connect = (url, options) => Connection.open(url, options),
  serve = serveGallery,
  createProfile = () => mkdtempSync(join(tmpdir(), "mizan-gallery-")),
  spawn = (...args) => Bun.spawn(...args),
  readDebugPort = (path) => readFile(join(path, "DevToolsActivePort"), "utf8"),
  fetchVersion = async (port, timeoutMs) => (await fetch(`http://127.0.0.1:${port}/json/version`, { signal: AbortSignal.timeout(timeoutMs) })).json(),
  fetchTargets = async (port, timeoutMs) => (await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(timeoutMs) })).json(),
  executable = process.env.BROWSER_EXECUTABLE ?? Bun.which("google-chrome") ?? Bun.which("chromium") ?? Bun.which("chromium-browser"),
  remove = removeProfile,
  startupTimeoutMs = DEFAULT_TIMEOUT_MS,
  exitTimeoutMs = BROWSER_SHUTDOWN_TIMEOUT_MS,
  timers = systemTimers,
} = {}) {
  if (!executable) throw new Error("Set BROWSER_EXECUTABLE to an installed Chromium executable. See README.md.");
  const server = serve({ root: process.env.GALLERY_ROOT ?? import.meta.dir });
  let directory;
  let child;
  let browser;
  try {
    const startupDeadline = timers.now() + startupTimeoutMs;
    const remainingStartupTime = () => Math.max(0, startupDeadline - timers.now());
    const duringStartup = (operation) => withTimeout(operation, remainingStartupTime(), "Chromium startup timed out", timers);
    directory = createProfile();
    if (remainingStartupTime() <= 0) throw new Error("Chromium startup timed out");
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
      await duringStartup(timers.sleep(Math.min(100, remainingStartupTime())));
    }
    if (!port) throw new Error("Chromium did not start before the startup deadline");
    const info = await duringStartup(fetchVersion(port, remainingStartupTime()));
    browser = await duringStartup(connect(info.webSocketDebuggerUrl, { timeoutMs: remainingStartupTime(), timers }));
    return {
      async page() {
        let browserContextId;
        let client;
        const pageDeadline = timers.now() + startupTimeoutMs;
        const remainingPageTime = () => Math.max(0, pageDeadline - timers.now());
        const sendDuringPageSetup = (connection, method, params = {}) => {
          const timeoutMs = remainingPageTime();
          if (timeoutMs <= 0) throw new Error("Browser page setup timed out");
          return connection.send(method, params, { timeoutMs, timers });
        };
        try {
          ({ browserContextId } = await sendDuringPageSetup(browser, "Target.createBrowserContext"));
          const { targetId } = await sendDuringPageSetup(browser, "Target.createTarget", { url: "about:blank", browserContextId });
          const targetTimeout = remainingPageTime();
          if (targetTimeout <= 0) throw new Error("Browser page setup timed out");
          const targets = await withTimeout(fetchTargets(port, targetTimeout), targetTimeout, "Timed out reading Chromium page targets", timers);
          const target = targets.find((item) => item.id === targetId);
          if (!target?.webSocketDebuggerUrl) throw new Error("Chromium did not expose the new page target");
          const connectTimeout = remainingPageTime();
          if (connectTimeout <= 0) throw new Error("Browser page setup timed out");
          client = await withTimeout(connect(target.webSocketDebuggerUrl, { timeoutMs: connectTimeout, timers }), connectTimeout, "Timed out connecting to Chromium page", timers);
          await sendDuringPageSetup(client, "Runtime.enable");
          await sendDuringPageSetup(client, "Page.enable");
          await sendDuringPageSetup(client, "Network.enable");
          // The gallery's optional web fonts must not make local tests depend on the internet.
          await sendDuringPageSetup(client, "Network.setBlockedURLs", { urls: ["https://*"] });
          // Screenshot capture hides scrollbars. Hide them before measuring to avoid reflow.
          await sendDuringPageSetup(client, "Emulation.setScrollbarsHidden", { hidden: true });
          await sendDuringPageSetup(client, "Emulation.setDeviceMetricsOverride", { width: 1280, height: 1100, deviceScaleFactor: 1, mobile: false });
        const page = {
          errors: client.errors,
          async evaluate(expression, { timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
            const result = await client.send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true }, { timeoutMs, timers });
            if (result.exceptionDetails) throw new Error(JSON.stringify(result.exceptionDetails));
            return result.result.value;
          },
          async wait(expression, { timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
            const deadline = timers.now() + timeoutMs;
            while (timers.now() < deadline) {
              const remaining = deadline - timers.now();
              try {
                if (await page.evaluate(expression, { timeoutMs: remaining })) return;
              } catch (error) {
                if (timers.now() >= deadline) throw new Error(`Browser condition timed out: ${expression}`, { cause: error });
                throw error;
              }
              await timers.sleep(Math.min(25, Math.max(0, deadline - timers.now())));
            }
            throw new Error(`Browser condition timed out: ${expression}; errors: ${JSON.stringify(client.errors)}`);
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
          async settle({ timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
            await page.evaluate("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))", { timeoutMs });
          },
          async open({ timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
            const deadline = timers.now() + timeoutMs;
            const duringOpen = (stage, operation) => {
              const remaining = deadline - timers.now();
              if (remaining <= 0) throw new Error(`Browser page open timed out during ${stage}`);
              return withTimeout(operation(remaining), remaining, `Browser page open timed out during ${stage}`, timers);
            };
            await duringOpen("navigation", remaining => client.send("Page.navigate", { url: server.url.href }, { timeoutMs: remaining, timers }));
            await duringOpen("gallery readiness", remaining => page.wait("document.querySelectorAll('#cars-tbody tr[data-car-id]').length > 0 && document.querySelectorAll('#perm-summary li').length === 5", { timeoutMs: remaining }));
            await duringOpen("font readiness", remaining => page.evaluate("document.fonts.ready.then(() => true)", { timeoutMs: remaining }));
            await duringOpen("render settling", remaining => page.settle({ timeoutMs: remaining }));
          },
          async reload() {
            await reloadDocument(client, { timers });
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
            const errors = [];
            try { client.close(); } catch (error) { errors.push(error); }
            try { await browser.send("Target.disposeBrowserContext", { browserContextId }, { timeoutMs: DEFAULT_TIMEOUT_MS, timers }); }
            catch (error) { errors.push(error); }
            if (errors.length === 1) throw errors[0];
            if (errors.length > 1) throw new AggregateError(errors, "Browser page cleanup failed");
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
        await closeBrowser(browser, child, server, directory, remove, { timeoutMs: exitTimeoutMs, timers });
      },
    };
  } catch (error) {
    try {
      await closeBrowser(browser, child, server, directory, remove, { timeoutMs: exitTimeoutMs, timers });
    } catch (cleanupError) {
      throw new AggregateError([error, cleanupError], "Browser startup and cleanup failed");
    }
    throw error;
  }
}
