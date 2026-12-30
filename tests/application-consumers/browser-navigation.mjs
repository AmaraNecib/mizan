export async function navigateDocument(client, url, { timeoutMs = 10_000 } = {}) {
  const deadline = Date.now() + timeoutMs;
  const remaining = () => Math.max(0, deadline - Date.now());
  const previous = (await client.send("Page.getFrameTree", {}, { timeoutMs: remaining() })).frameTree.frame;
  let listener;
  let timer;
  const loaded = new Promise((resolve, reject) => {
    let committed = false;
    listener = ({ data }) => {
      let message;
      try { message = JSON.parse(data); } catch { return; }
      if (message.method === "Page.frameNavigated") {
        const frame = message.params?.frame;
        if (frame?.id === previous.id && frame.loaderId && frame.loaderId !== previous.loaderId && frame.url === url) committed = true;
      }
      if (committed && message.method === "Page.loadEventFired") resolve();
    };
    client.socket.addEventListener("message", listener);
    timer = setTimeout(() => reject(new Error("Browser document navigation timed out.")), remaining());
  });
  try {
    await Promise.all([
      client.send("Page.navigate", { url }, { timeoutMs: remaining() }).then((result) => {
        if (result.errorText) throw new Error("Browser document navigation failed.");
      }),
      loaded,
    ]);
  } finally {
    clearTimeout(timer);
    client.socket.removeEventListener("message", listener);
  }
}
