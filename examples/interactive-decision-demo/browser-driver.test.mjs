import { expect, test } from "bun:test";
import { closeBrowser, reloadDocument } from "./browser-driver.mjs";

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

test("a rejected close command still releases every browser test resource", async () => {
  const calls = [];
  const failure = new Error("socket disconnected");
  const browser = { send: async () => { throw failure; }, close: () => calls.push("socket") };
  const child = { exitCode: null, kill: () => calls.push("kill"), get exited() { calls.push("exit"); return Promise.resolve(1); } };
  const server = { stop: () => calls.push("server") };
  await expect(closeBrowser(browser, child, server, "profile", async path => calls.push(path))).rejects.toBe(failure);
  expect(calls).toEqual(["kill", "socket", "exit", "server", "profile"]);
});
