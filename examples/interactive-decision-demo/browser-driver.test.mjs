import { expect, test } from "bun:test";
import { closeBrowser, Connection, reloadDocument, startBrowser } from "./browser-driver.mjs";

const deferred = () => {
  let resolve;
  const promise = new Promise((accept) => { resolve = accept; });
  return { promise, resolve };
};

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
  const socket = { close: () => calls.push("close") };
  await expect(Connection.open("ws://test", { timeoutMs: 5, createSocket: () => socket }))
    .rejects.toThrow("WebSocket connection timed out");
  expect(calls).toEqual(["close"]);
});

test("reload shares its deadline with a stalled DevTools command", async () => {
  const budgets = [];
  const client = { async send(method, _params, { timeoutMs } = {}) {
    budgets.push(timeoutMs);
    if (method === "Page.getFrameTree") return { frameTree: { frame: { id: "main", loaderId: "old" } } };
    return new Promise((_, reject) => setTimeout(() => reject(new Error("DevTools command timed out")), timeoutMs));
  } };
  await expect(reloadDocument(client, { timeoutMs: 5 })).rejects.toThrow("DevTools command timed out");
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
  await expect(reloadDocument(client, { timeoutMs: 5, pollIntervalMs: 1, sleep: async () => {} }))
    .rejects.toThrow("main frame has no loader ID");
});

test("reload times out when the main frame loader never changes", async () => {
  const client = { async send(method) {
    if (method === "Page.reload") return {};
    return { frameTree: { frame: { id: "main", loaderId: "same" } } };
  } };
  await expect(reloadDocument(client, { timeoutMs: 5, pollIntervalMs: 1, sleep: async () => {} }))
    .rejects.toThrow("Reload did not commit a new main document");
});

test("close bounds process exit, force-kills a stuck child, and awaits cleanup", async () => {
  const exit = deferred();
  const removal = deferred();
  const calls = [];
  const browser = { send: async () => ({}), close: () => calls.push("socket") };
  const child = { exitCode: null, kill: signal => calls.push(`kill:${signal}`), exited: exit.promise };
  const server = { stop: () => calls.push("server") };
  let settled = false;
  const closing = closeBrowser(browser, child, server, "profile", async () => {
    calls.push("remove");
    await removal.promise;
  }, { timeoutMs: 5 }).finally(() => { settled = true; });
  try {
    await new Promise(resolve => setTimeout(resolve, 30));
    expect(calls).toEqual(["socket", "kill:SIGKILL", "server", "remove"]);
    expect(settled).toBe(false);
  } finally {
    removal.resolve();
  }
  await expect(closing).rejects.toThrow("Chromium did not exit after forced termination");
  expect(settled).toBe(true);
});

test("startup deadline bounds a stalled DevTools port-file discovery", async () => {
  const calls = [];
  await expect(startBrowser({
    executable: "fake-chromium",
    serve: () => ({ stop: () => calls.push("server") }),
    createProfile: async () => "profile",
    spawn: () => ({ exitCode: 0, exited: Promise.resolve(0) }),
    readDebugPort: () => new Promise(() => {}),
    remove: async path => calls.push(path),
    startupTimeoutMs: 5,
  })).rejects.toThrow("Chromium startup timed out");
  expect(calls).toEqual(["server", "profile"]);
});

test("startup failure after acquiring resources awaits server and profile cleanup", async () => {
  const stop = deferred();
  const removal = deferred();
  const calls = [];
  const failure = new Error("handshake failed");
  const startup = startBrowser({
    executable: "fake-chromium",
    serve: () => ({ stop: () => { calls.push("server"); return stop.promise; } }),
    createProfile: async () => "profile",
    spawn: () => ({ exitCode: 0, exited: Promise.resolve(0), kill: () => calls.push("kill") }),
    readDebugPort: async () => "9222\n/devtools/browser/test",
    fetchVersion: async () => ({ webSocketDebuggerUrl: "ws://test" }),
    connect: async () => { throw failure; },
    remove: async () => { calls.push("profile"); await removal.promise; },
    exitTimeoutMs: 5,
  });
  let settled = false;
  const pending = startup.catch(error => error).finally(() => { settled = true; });
  await new Promise(resolve => setTimeout(resolve, 10));
  expect(calls).toEqual(["server"]);
  expect(settled).toBe(false);
  stop.resolve();
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(calls).toEqual(["server", "profile"]);
  expect(settled).toBe(false);
  removal.resolve();
  expect(await pending).toBe(failure);
  expect(settled).toBe(true);
});

test("page setup failure closes the acquired client and disposes its browser context", async () => {
  const calls = [];
  const browser = {
    async send(method) {
      calls.push(method);
      if (method === "Target.createBrowserContext") return { browserContextId: "context" };
      if (method === "Target.createTarget") return { targetId: "target" };
      return {};
    },
    close: () => calls.push("browser socket"),
  };
  const failure = new Error("Runtime.enable failed");
  const driver = await startBrowser({
    executable: "fake-chromium",
    serve: () => ({ url: new URL("http://127.0.0.1:3000"), stop: () => calls.push("server") }),
    createProfile: async () => "profile",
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
  await expect(driver.page()).rejects.toBe(failure);
  expect(calls).toEqual([
    "Target.createBrowserContext", "Target.createTarget", "Runtime.enable", "page socket", "Target.disposeBrowserContext",
  ]);
  await driver.close();
});

test("shutdown waits for child exit before stopping the server", async () => {
  const exit = deferred();
  const calls = [];
  const closing = closeBrowser(
    { send: async () => undefined, close: () => calls.push("socket") },
    { exitCode: null, exited: exit.promise, kill: () => calls.push("kill") },
    { stop: () => calls.push("server") },
    "profile",
    async () => calls.push("profile"),
    { timeoutMs: 100 },
  );
  await new Promise(resolve => setTimeout(resolve, 5));
  expect(calls).toEqual(["socket"]);
  exit.resolve(0);
  await closing;
  expect(calls).toEqual(["socket", "server", "profile"]);
});

test("a failed Browser.close still terminates the child and releases resources", async () => {
  const calls = [];
  const failure = new Error("socket disconnected");
  const browser = { send: async () => { throw failure; }, close: () => calls.push("socket") };
  const child = { exitCode: null, kill: signal => calls.push(`kill:${signal}`), exited: Promise.resolve(1) };
  const server = { stop: () => calls.push("server") };
  await expect(closeBrowser(browser, child, server, "profile", async path => calls.push(path), { timeoutMs: 5 })).rejects.toBe(failure);
  expect(calls).toEqual(["socket", "server", "profile"]);
});
