import { expect, test } from "bun:test";
import { closeBrowser, Connection, reloadDocument, startBrowser } from "./browser-driver.mjs";

const deferred = () => {
  let resolve;
  const promise = new Promise((accept) => { resolve = accept; });
  return { promise, resolve };
};

const flushMicrotasks = async () => {
  for (let turn = 0; turn < 32; turn++) await Promise.resolve();
};

function manualTimers() {
  let now = 0;
  const scheduled = [];
  return {
    now: () => now,
    setTimeout(callback, delay) {
      const timer = { callback, delay, cancelled: false };
      scheduled.push(timer);
      return timer;
    },
    clearTimeout(timer) { timer.cancelled = true; },
    sleep: async delay => { now += delay; },
    fireNext() {
      const timer = scheduled.find(item => !item.cancelled);
      if (!timer) throw new Error("No pending timer");
      timer.cancelled = true;
      now += timer.delay;
      timer.callback();
    },
  };
}

test("a reload acknowledgement alone does not establish a new main document", async () => {
  const frames = [["main", "old"], ["main", "old"], ["other", "new"], ["main", "new"]];
  const calls = [];
  await reloadDocument({ async send(method, params) {
    calls.push(method);
    if (method === "Page.reload") { expect(params.loaderId).toBe("old"); return {}; }
    const [id, loaderId] = frames.shift();
    return { frameTree: { frame: { id, loaderId } } };
  } });
  expect(calls).toEqual(["Page.getFrameTree", "Page.reload", "Page.getFrameTree", "Page.getFrameTree", "Page.getFrameTree"]);
});

test("a stalled WebSocket handshake times out and closes its socket", async () => {
  const calls = [];
  const timers = manualTimers();
  const socket = { close: () => calls.push("close") };
  const opening = Connection.open("ws://test", { timeoutMs: 5, createSocket: () => socket, timers });
  timers.fireNext();
  await expect(opening).rejects.toThrow("WebSocket connection timed out");
  expect(calls).toEqual(["close"]);
});

test("a synchronous socket send failure clears its pending request and timer", async () => {
  const timers = manualTimers();
  const failure = new Error("socket closed");
  const connection = new Connection();
  connection.socket = { send: () => { throw failure; } };
  await expect(connection.send("Browser.close", {}, { timers })).rejects.toBe(failure);
  expect(connection.pending.size).toBe(0);
  expect(() => timers.fireNext()).toThrow("No pending timer");
});

test("a throwing socket close still settles and clears pending DevTools requests", async () => {
  const timers = manualTimers();
  const failure = new Error("socket close failed");
  const connection = new Connection();
  connection.socket = { send: () => {}, close: () => { throw failure; } };
  const request = connection.send("Browser.close", {}, { timers });
  expect(connection.pending.size).toBe(1);
  expect(() => connection.close()).toThrow(failure);
  expect(connection.pending.size).toBe(0);
  expect(() => timers.fireNext()).toThrow("No pending timer");
  await expect(request).rejects.toThrow("Browser connection closed");
});

test("reload shares its deadline with a stalled DevTools command", async () => {
  const budgets = [];
  const timers = manualTimers();
  const client = { async send(method, _params, { timeoutMs, timers: clock } = {}) {
    budgets.push(timeoutMs);
    if (method === "Page.getFrameTree") return { frameTree: { frame: { id: "main", loaderId: "old" } } };
    return new Promise((_, reject) => clock.setTimeout(() => reject(new Error("DevTools command timed out")), timeoutMs));
  } };
  const reloading = reloadDocument(client, { timeoutMs: 5, timers });
  await flushMicrotasks();
  timers.fireNext();
  await expect(reloading).rejects.toThrow("DevTools command timed out");
  expect(budgets).toHaveLength(2);
  expect(budgets[0]).toBeLessThanOrEqual(5);
  expect(budgets[1]).toBeGreaterThan(0);
  expect(budgets[1]).toBeLessThanOrEqual(budgets[0]);
});

test("reload rejects when the main frame has no loader ID", async () => {
  const client = { async send(method) {
    if (method === "Page.reload") return {};
    return { frameTree: { frame: { id: "main" } } };
  } };
  await expect(reloadDocument(client, { timeoutMs: 5, timers: manualTimers() }))
    .rejects.toThrow("main frame has no loader ID");
});

test("reload times out when the main frame loader never changes", async () => {
  const client = { async send(method) {
    if (method === "Page.reload") return {};
    return { frameTree: { frame: { id: "main", loaderId: "same" } } };
  } };
  const timers = manualTimers();
  await expect(reloadDocument(client, { timeoutMs: 5, timers }))
    .rejects.toThrow("Reload did not commit a new main document");
});

test("close force-kills a stuck child and retains its live profile", async () => {
  const timers = manualTimers();
  const exit = deferred();
  const calls = [];
  const browser = { send: async () => ({}), close: () => calls.push("socket") };
  const child = { exitCode: null, kill: signal => calls.push(`kill:${signal}`), exited: exit.promise };
  const server = { stop: () => calls.push("server") };
  let settled = false;
  const closing = closeBrowser(browser, child, server, "profile", async path => calls.push(`remove:${path}`), { timeoutMs: 5, timers })
    .finally(() => { settled = true; });
  await flushMicrotasks();
  timers.fireNext();
  await flushMicrotasks();
  timers.fireNext();
  await flushMicrotasks();
  expect(calls).toEqual(["socket", "kill:SIGKILL", "server"]);
  await expect(closing).rejects.toThrow("profile retained at profile");
  expect(settled).toBe(true);
});

test("shutdown removes the profile when the child exits after forced termination", async () => {
  const timers = manualTimers();
  const exit = deferred();
  const calls = [];
  const child = {
    exitCode: null,
    exited: exit.promise,
    kill(signal) {
      calls.push(`kill:${signal}`);
    },
  };
  let settled = false;
  const closing = closeBrowser(
    { send: async () => ({}), close: () => calls.push("socket") },
    child,
    { stop: () => calls.push("server") },
    "profile",
    async path => calls.push(`remove:${path}`),
    { timeoutMs: 6, timers },
  ).finally(() => { settled = true; });
  await flushMicrotasks();
  timers.fireNext();
  await flushMicrotasks();
  expect(calls).toEqual(["socket", "kill:SIGKILL"]);
  expect(settled).toBe(false);
  exit.resolve(0);
  await closing;
  expect(calls).toEqual(["socket", "kill:SIGKILL", "server", "remove:profile"]);
  expect(timers.now()).toBe(2);
});

test("shutdown shares one deadline across Browser.close and child termination", async () => {
  const timers = manualTimers();
  const calls = [];
  const closing = closeBrowser(
    { send: () => new Promise(() => {}), close: () => calls.push("socket") },
    { exitCode: null, exited: new Promise(() => {}), kill: () => calls.push("kill") },
    { stop: () => calls.push("server") },
    "profile",
    async path => calls.push(`remove:${path}`),
    { timeoutMs: 6, timers },
  );
  await flushMicrotasks();
  timers.fireNext();
  await flushMicrotasks();
  timers.fireNext();
  await flushMicrotasks();
  timers.fireNext();
  const error = await closing.catch(failure => failure);
  expect(error.errors.some(item => item.message === "Chromium shutdown timed out during Browser.close")).toBe(true);
  expect(timers.now()).toBeLessThanOrEqual(6);
  expect(calls).toEqual(["socket", "kill", "server"]);
});

test("stalled server stop leaves the profile removal budget available", async () => {
  const timers = manualTimers();
  const calls = [];
  const cleanup = closeBrowser(
    null,
    { exitCode: 0 },
    { stop: () => new Promise(() => {}) },
    "profile",
    async path => calls.push(`remove:${path}`),
    { timeoutMs: 10, timers },
  );
  await flushMicrotasks();
  timers.fireNext();
  const error = await cleanup.catch(failure => failure);
  expect(error.message).toBe("Chromium shutdown timed out during server stop");
  expect(calls).toEqual(["remove:profile"]);
  expect(timers.now()).toBe(5);
});

test("shutdown does not start asynchronous cleanup after its deadline", async () => {
  const timers = manualTimers();
  const calls = [];
  await expect(closeBrowser(
    null,
    null,
    { stop: () => { calls.push("server"); return Promise.reject(new Error("late cleanup failure")); } },
    null,
    async () => {},
    { timeoutMs: 0, timers },
  )).rejects.toThrow("Chromium shutdown deadline expired before server stop");
  expect(calls).toEqual([]);
});

test("startup deadline bounds a stalled DevTools port-file discovery", async () => {
  const calls = [];
  const timers = manualTimers();
  const startup = startBrowser({
    executable: "fake-chromium",
    serve: () => ({ stop: () => calls.push("server") }),
    createProfile: () => "profile",
    spawn: () => ({ exitCode: 0, exited: Promise.resolve(0) }),
    readDebugPort: () => new Promise(() => {}),
    remove: async path => calls.push(path),
    startupTimeoutMs: 5,
    timers,
  });
  await flushMicrotasks();
  timers.fireNext();
  await expect(startup).rejects.toThrow("Chromium startup timed out");
  expect(calls).toEqual(["server", "profile"]);
});

test("startup deadline also bounds version fetch and browser handshake", async () => {
  for (const stalledStage of ["version fetch", "browser handshake"]) {
    const calls = [];
    const timers = manualTimers();
    const startup = startBrowser({
      executable: "fake-chromium",
      serve: () => ({ stop: () => calls.push("server") }),
      createProfile: () => "profile",
      spawn: () => ({ exitCode: 0, exited: Promise.resolve(0) }),
      readDebugPort: async () => "9222\n/devtools/browser/test",
      fetchVersion: () => stalledStage === "version fetch"
        ? new Promise(() => {})
        : Promise.resolve({ webSocketDebuggerUrl: "ws://test" }),
      connect: () => new Promise(() => {}),
      remove: async () => calls.push("profile"),
      startupTimeoutMs: 5,
      timers,
    });
    await flushMicrotasks();
    timers.fireNext();
    await expect(startup).rejects.toThrow("Chromium startup timed out");
    expect(calls).toEqual(["server", "profile"]);
  }
});

test("startup failure after acquiring resources awaits server and profile cleanup", async () => {
  const stop = deferred();
  const removal = deferred();
  const calls = [];
  const timers = manualTimers();
  const failure = new Error("handshake failed");
  const startup = startBrowser({
    executable: "fake-chromium",
    serve: () => ({ stop: () => { calls.push("server"); return stop.promise; } }),
    createProfile: () => "profile",
    spawn: () => ({ exitCode: 0, exited: Promise.resolve(0), kill: () => calls.push("kill") }),
    readDebugPort: async () => "9222\n/devtools/browser/test",
    fetchVersion: async () => ({ webSocketDebuggerUrl: "ws://test" }),
    connect: async () => { throw failure; },
    remove: async () => { calls.push("profile"); await removal.promise; },
    exitTimeoutMs: 5,
    timers,
  });
  let settled = false;
  const pending = startup.catch(error => error).finally(() => { settled = true; });
  await flushMicrotasks();
  expect(calls).toEqual(["server"]);
  expect(settled).toBe(false);
  stop.resolve();
  await flushMicrotasks();
  expect(calls).toEqual(["server", "profile"]);
  expect(settled).toBe(false);
  removal.resolve();
  expect(await pending).toBe(failure);
  expect(settled).toBe(true);
});

test("page setup timeout disposes the context when target discovery stalls", async () => {
  const calls = [];
  const timers = manualTimers();
  const browser = {
    async send(method) {
      calls.push(method);
      if (method === "Target.createBrowserContext") return { browserContextId: "context" };
      if (method === "Target.createTarget") return { targetId: "target" };
      return {};
    },
    close: () => calls.push("browser socket"),
  };
  const driver = await startBrowser({
    executable: "fake-chromium",
    serve: () => ({ stop: () => calls.push("server") }),
    createProfile: () => "profile",
    spawn: () => ({ exitCode: 0, exited: Promise.resolve(0) }),
    readDebugPort: async () => "9222\n/devtools/browser/test",
    fetchVersion: async () => ({ webSocketDebuggerUrl: "ws://test" }),
    fetchTargets: () => new Promise(() => {}),
    connect: async () => browser,
    remove: async () => calls.push("profile"),
    startupTimeoutMs: 5,
    timers,
  });
  const page = driver.page();
  await flushMicrotasks();
  timers.fireNext();
  await expect(page).rejects.toThrow("Timed out reading Chromium page targets");
  expect(calls).toEqual(["Target.createBrowserContext", "Target.createTarget", "Target.disposeBrowserContext"]);
  await driver.close();
});

test("page setup deadline bounds page WebSocket and protocol enable calls", async () => {
  for (const stalledStage of ["page WebSocket", "Runtime.enable"]) {
    const calls = [];
    const timers = manualTimers();
    const browser = {
      async send(method) {
        calls.push(method);
        if (method === "Target.createBrowserContext") return { browserContextId: "context" };
        if (method === "Target.createTarget") return { targetId: "target" };
        return {};
      },
      close: () => calls.push("browser socket"),
    };
    const pageClient = {
      send(method, _params, { timeoutMs, timers: clock } = {}) {
        calls.push(method);
        if (method === stalledStage) return new Promise((_, reject) => clock.setTimeout(() => reject(new Error("setup timed out")), timeoutMs));
        return Promise.resolve({});
      },
      close: () => calls.push("page socket"),
    };
    const driver = await startBrowser({
      executable: "fake-chromium",
      serve: () => ({ stop: () => calls.push("server") }),
      createProfile: () => "profile",
      spawn: () => ({ exitCode: 0, exited: Promise.resolve(0) }),
      readDebugPort: async () => "9222\n/devtools/browser/test",
      fetchVersion: async () => ({ webSocketDebuggerUrl: "ws://browser" }),
      fetchTargets: async () => [{ id: "target", webSocketDebuggerUrl: "ws://page" }],
      connect: async url => url === "ws://browser" ? browser : stalledStage === "page WebSocket" ? new Promise(() => {}) : pageClient,
      remove: async () => calls.push("profile"),
      startupTimeoutMs: 5,
      timers,
    });
    const page = driver.page();
    await flushMicrotasks();
    timers.fireNext();
    await expect(page).rejects.toThrow(stalledStage === "page WebSocket" ? "Timed out connecting to Chromium page" : "setup timed out");
    expect(calls.slice(-2)).toEqual(stalledStage === "page WebSocket"
      ? ["Target.createTarget", "Target.disposeBrowserContext"]
      : ["page socket", "Target.disposeBrowserContext"]);
    await driver.close();
  }
});

test("page wait applies one timeout to all DevTools polls", async () => {
  const calls = [];
  const timers = manualTimers();
  const browser = {
    async send(method) {
      calls.push(method);
      if (method === "Target.createBrowserContext") return { browserContextId: "context" };
      if (method === "Target.createTarget") return { targetId: "target" };
      return {};
    },
    close: () => {},
  };
  const client = {
    errors: [],
    send(method, _params, { timeoutMs, timers: clock } = {}) {
      calls.push(method);
      if (method === "Runtime.evaluate") return new Promise((_, reject) => clock.setTimeout(() => reject(new Error("DevTools timed out")), timeoutMs));
      return Promise.resolve({});
    },
    close: () => {},
  };
  const driver = await startBrowser({
    executable: "fake-chromium",
    serve: () => ({ stop: () => {} }),
    createProfile: () => "profile",
    spawn: () => ({ exitCode: 0, exited: Promise.resolve(0) }),
    readDebugPort: async () => "9222\n/devtools/browser/test",
    fetchVersion: async () => ({ webSocketDebuggerUrl: "ws://browser" }),
    fetchTargets: async () => [{ id: "target", webSocketDebuggerUrl: "ws://page" }],
    connect: async url => url === "ws://browser" ? browser : client,
    remove: async () => {},
    startupTimeoutMs: 5,
    timers,
  });
  const page = await driver.page();
  const waiting = page.wait("false", { timeoutMs: 5 });
  await flushMicrotasks();
  timers.fireNext();
  await expect(waiting).rejects.toThrow("Browser condition timed out: false");
  await driver.close();
});

test("page open shares one deadline and names the stalled lifecycle stage", async () => {
  const timers = manualTimers();
  const browser = {
    async send(method) {
      if (method === "Target.createBrowserContext") return { browserContextId: "context" };
      if (method === "Target.createTarget") return { targetId: "target" };
      return {};
    },
    close: () => {},
  };
  const client = {
    errors: [],
    send(method, params) {
      if (method === "Page.navigate") return timers.sleep(3);
      if (method === "Runtime.evaluate" && params.expression.includes("document.fonts.ready")) return new Promise(() => {});
      if (method === "Runtime.evaluate") return Promise.resolve({ result: { value: true } });
      return Promise.resolve({});
    },
    close: () => {},
  };
  const driver = await startBrowser({
    executable: "fake-chromium",
    serve: () => ({ url: new URL("http://127.0.0.1:3000"), stop: () => {} }),
    createProfile: () => "profile",
    spawn: () => ({ exitCode: 0, exited: Promise.resolve(0) }),
    readDebugPort: async () => "9222\\n/devtools/browser/test",
    fetchVersion: async () => ({ webSocketDebuggerUrl: "ws://browser" }),
    fetchTargets: async () => [{ id: "target", webSocketDebuggerUrl: "ws://page" }],
    connect: async url => url === "ws://browser" ? browser : client,
    remove: async () => {},
    startupTimeoutMs: 5,
    timers,
  });
  const page = await driver.page();
  const opening = page.open({ timeoutMs: 5 });
  await flushMicrotasks();
  expect(timers.now()).toBe(3);
  timers.fireNext();
  expect(timers.now()).toBe(5);
  await expect(opening).rejects.toThrow("Browser page open timed out during font readiness");
  await page.close();
  await driver.close();
});

test("page setup failure closes the acquired client and disposes its browser context", async () => {
  const calls = [];
  const disposal = deferred();
  const browser = {
    async send(method) {
      calls.push(method);
      if (method === "Target.createBrowserContext") return { browserContextId: "context" };
      if (method === "Target.createTarget") return { targetId: "target" };
      if (method === "Target.disposeBrowserContext") return disposal.promise;
      return {};
    },
    close: () => calls.push("browser socket"),
  };
  const failure = new Error("Runtime.enable failed");
  const driver = await startBrowser({
    executable: "fake-chromium",
    serve: () => ({ url: new URL("http://127.0.0.1:3000"), stop: () => calls.push("server") }),
    createProfile: () => "profile",
    spawn: () => ({ exitCode: 0, exited: Promise.resolve(0) }),
    readDebugPort: async () => "9222\n/devtools/browser/test",
    fetchVersion: async () => ({ webSocketDebuggerUrl: "ws://test" }),
    fetchTargets: async () => [{ id: "target", webSocketDebuggerUrl: "ws://page" }],
    connect: async url => url === "ws://test" ? browser : ({
      async send(method) {
        calls.push(method);
        if (method === "Runtime.enable") throw failure;
      },
      close: () => calls.push("page socket"),
    }),
  });
  let settled = false;
  const pageSetup = driver.page().catch(error => error).finally(() => { settled = true; });
  await flushMicrotasks();
  expect(calls).toEqual([
    "Target.createBrowserContext", "Target.createTarget", "Runtime.enable", "page socket", "Target.disposeBrowserContext",
  ]);
  expect(settled).toBe(false);
  disposal.resolve();
  expect(await pageSetup).toBe(failure);
  expect(settled).toBe(true);
  await driver.close();
});

test("page close disposes context even when the local socket close throws", async () => {
  const disposal = deferred();
  const calls = [];
  const failure = new Error("socket close failed");
  const browser = {
    async send(method) {
      calls.push(method);
      if (method === "Target.createBrowserContext") return { browserContextId: "context" };
      if (method === "Target.createTarget") return { targetId: "target" };
      if (method === "Target.disposeBrowserContext") return disposal.promise;
      return {};
    },
    close: () => {},
  };
  const client = {
    errors: [],
    send: async () => ({}),
    close: () => { throw failure; },
  };
  const driver = await startBrowser({
    executable: "fake-chromium",
    serve: () => ({ stop: () => {} }),
    createProfile: () => "profile",
    spawn: () => ({ exitCode: 0, exited: Promise.resolve(0) }),
    readDebugPort: async () => "9222\n/devtools/browser/test",
    fetchVersion: async () => ({ webSocketDebuggerUrl: "ws://browser" }),
    fetchTargets: async () => [{ id: "target", webSocketDebuggerUrl: "ws://page" }],
    connect: async url => url === "ws://browser" ? browser : client,
    remove: async () => {},
  });
  const page = await driver.page();
  let settled = false;
  const closing = page.close().catch(error => error).finally(() => { settled = true; });
  await flushMicrotasks();
  expect(calls.at(-1)).toBe("Target.disposeBrowserContext");
  expect(settled).toBe(false);
  disposal.resolve();
  expect(await closing).toBe(failure);
  expect(settled).toBe(true);
  await driver.close();
});

test("shutdown awaits child exit and profile cleanup before returning", async () => {
  const exit = deferred();
  const removal = deferred();
  const timers = manualTimers();
  const calls = [];
  const closing = closeBrowser(
    { send: async () => undefined, close: () => calls.push("socket") },
    { exitCode: null, exited: exit.promise, kill: () => calls.push("kill") },
    { stop: () => calls.push("server") },
    "profile",
    async () => { calls.push("profile"); await removal.promise; },
    { timeoutMs: 100, timers },
  );
  await flushMicrotasks();
  expect(calls).toEqual(["socket"]);
  exit.resolve(0);
  await flushMicrotasks();
  expect(calls).toEqual(["socket", "server", "profile"]);
  removal.resolve();
  await closing;
  expect(calls).toEqual(["socket", "server", "profile"]);
});

test("server stop errors remain visible while profile removal is still awaited", async () => {
  const removal = deferred();
  const calls = [];
  const failure = new Error("server stop failed");
  let settled = false;
  const closing = closeBrowser(
    { send: async () => undefined, close: () => calls.push("socket") },
    { exitCode: 0 },
    { stop: () => { calls.push("server"); throw failure; } },
    "profile",
    async () => { calls.push("profile"); await removal.promise; },
  ).catch(error => error).finally(() => { settled = true; });
  await flushMicrotasks();
  expect(calls).toEqual(["socket", "server", "profile"]);
  expect(settled).toBe(false);
  removal.resolve();
  expect(await closing).toBe(failure);
  expect(settled).toBe(true);
});

test("a failed Browser.close still terminates the child and releases resources", async () => {
  const calls = [];
  const failure = new Error("socket disconnected");
  const browser = { send: async () => { throw failure; }, close: () => calls.push("socket") };
  const child = { exitCode: null, kill: signal => calls.push(`kill:${signal}`), exited: Promise.resolve(1) };
  const server = { stop: () => calls.push("server") };
  await expect(closeBrowser(browser, child, server, "profile", async path => calls.push(path), {
    timeoutMs: 5, timers: manualTimers(),
  })).rejects.toBe(failure);
  expect(calls).toEqual(["socket", "server", "profile"]);
});
