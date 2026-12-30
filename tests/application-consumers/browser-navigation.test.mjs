import assert from "node:assert/strict";
import test from "node:test";
import { navigateDocument } from "./browser-navigation.mjs";

function connection(onNavigate) {
  const socket = new EventTarget();
  const emit = (method, params = {}) => socket.dispatchEvent(new MessageEvent("message", { data: JSON.stringify({ method, params }) }));
  return {
    socket,
    async send(method) {
      if (method === "Page.getFrameTree") return { frameTree: { frame: { id: "main", loaderId: "old" } } };
      assert.equal(method, "Page.navigate");
      return onNavigate(emit);
    },
  };
}
const url = "http://127.0.0.1:3000/";

test("navigation listens before the command so a load before its acknowledgement is retained", async () => {
  const client = connection((emit) => {
    emit("Page.frameNavigated", { frame: { id: "main", loaderId: "new", url } });
    emit("Page.loadEventFired");
    return {};
  });
  await navigateDocument(client, url);
});

test("an immediate navigation error rejects without waiting for a load event", async () => {
  const client = connection(() => ({ errorText: "synthetic navigation failure" }));
  await assert.rejects(navigateDocument(client, url, { timeoutMs: 100 }), { message: "Browser document navigation failed." });
});

test("navigation acknowledgement and an old-document load do not establish a new document", async () => {
  let emitEvent;
  let settled = false;
  const client = connection((emit) => { emitEvent = emit; emit("Page.loadEventFired"); return {}; });
  const pending = navigateDocument(client, url).then(() => { settled = true; });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(settled, false);
  emitEvent("Page.frameNavigated", { frame: { id: "child", loaderId: "new", url } });
  emitEvent("Page.loadEventFired");
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(settled, false);
  emitEvent("Page.frameNavigated", { frame: { id: "main", loaderId: "new", url } });
  emitEvent("Page.loadEventFired");
  await pending;
  assert.equal(settled, true);
});
