import { resolve, sep } from "node:path";

export function serveGallery({ root = import.meta.dir, port = 0 } = {}) {
  root = resolve(root);
  return Bun.serve({
    port,
    hostname: "127.0.0.1",
    async fetch(request) {
      let name;
      try { name = decodeURIComponent(new URL(request.url).pathname); }
      catch { return new Response("Invalid path", { status: 400 }); }
      const path = resolve(root, `.${name === "/" ? "/index.html" : name}`);
      if (!path.startsWith(root + sep)) return new Response("Not found", { status: 404 });
      const file = Bun.file(path);
      return await file.exists() ? new Response(file) : new Response("Not found", { status: 404 });
    },
  });
}

if (import.meta.main) {
  const server = serveGallery({ port: Number(process.env.PORT ?? 3000) });
  console.log(`Gallery: ${server.url}`);
}
