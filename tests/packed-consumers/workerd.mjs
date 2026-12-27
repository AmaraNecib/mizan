import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { readdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

export async function stopWorkerd(child, closed, waitMs = 2000) {
  const running = () => child.pid != null && child.exitCode === null && child.signalCode === null;
  let confirmed = false;
  let signalError;
  try {
    for (const signal of ["SIGTERM", "SIGKILL"]) {
      if (running()) {
        try { child.kill(signal); }
        catch (error) { signalError = error; } // Close may already be queued after an exit race.
      }
      let timer;
      try {
        confirmed = await Promise.race([closed.then(() => true), new Promise(resolve => {
          timer = setTimeout(() => resolve(false), waitMs);
        })]);
      } finally { clearTimeout(timer); }
      if (confirmed) return;
    }
    throw new Error(`workerd did not close after forced shutdown (pid ${child.pid})`, { cause: signalError });
  } finally {
    if (!confirmed) {
      child.stdout.destroy();
      child.stderr.destroy();
      child.unref();
    }
  }
}

export function packageNamesForMode(mode) {
  if (mode === "core") return ["core"];
  if (mode === "compose") return ["core", "compose"];
  if (mode === "memory") return ["core", "compose", "memory"];
  throw new TypeError(`Unsupported packed consumer mode: ${mode}`);
}

export function packageModuleEntries(packages) {
  return packages.flatMap(({ name, files }) => [
    `(name = ${JSON.stringify(`@mizan/${name}`)}, esModule = ${JSON.stringify(`export * from './${name}/index.js';`)})`,
    ...files.filter((file) => file.endsWith(".js")).map((file) =>
      `(name = ${JSON.stringify(`@mizan/${name}/${file}`)}, esModule = embed ${JSON.stringify(`node_modules/@mizan/${name}/dist/${file}`)})`),
  ]);
}

export async function testWorkerd({ cwd, mode, executable, spawnChild = spawn, shutdownWaitMs }) {
  const binary = executable ?? "workerd";
  const version = spawnSync(binary, ["--version"], { encoding: "utf8", timeout: 10_000 });
  if (version.status !== 0) {
    const absent = version.error?.code === "ENOENT";
    assert(absent && !executable && process.env.REQUIRE_WORKERD !== "1", `configured workerd unavailable: ${version.error ?? version.stderr}`);
    return { cloudflareWorkers: "untested: workerd not installed on PATH", vercelEdgeAdapter: "untested: no local workerd" };
  }
  const packageNames = packageNamesForMode(mode);
  const modules = packageModuleEntries(packageNames.map((name) => ({
    name,
    files: readdirSync(join(cwd, "node_modules/@mizan", name, "dist")),
  })));
  modules.push('(name = "@mizan/core/normalization", esModule = "export * from \'./normalization.js\';")');
  // workerd resolves a bare import relative to its containing virtual directory.
  if (mode !== "core") modules.push('(name = "@mizan/compose/@mizan/core", esModule = "export * from \'../../core/index.js\';")');
  if (mode === "memory") {
    modules.push('(name = "@mizan/memory/@mizan/core", esModule = "export * from \'../../core/index.js\';")');
    modules.push('(name = "@mizan/memory/@mizan/core/normalization", esModule = "export * from \'../../../core/normalization.js\';")');
  }
  const consumerNames = packageNames;
  for (const name of consumerNames) {
    modules.push(`(name = "${name}-consumer.js", esModule = embed "out/${name}-consumer.js")`);
  }
  writeFileSync(join(cwd, "worker.js"), `
// Recent workerd versions expose some Node globals even without compatibility flags.
// Mask them before importing the actual package graph, including module initialization.
for (const name of ["process", "Bun", "Buffer", "require"]) {
  Object.defineProperty(globalThis, name, { value: undefined, configurable: true });
}
async function edgeHandler() {
  if (typeof process !== "undefined" || typeof Bun !== "undefined" || typeof Buffer !== "undefined" || typeof require !== "undefined") {
    throw Error("Node/Bun globals were not masked");
  }
  const { run: core } = await import("./core-consumer.js");
  await core();
  ${mode !== "core" ? 'const { run: compose } = await import("./compose-consumer.js"); await compose();' : ""}
  ${mode === "memory" ? 'const { run: memory } = await import("./memory-consumer.js"); await memory();' : ""}
  return Response.json({ passed: true, nodeCompatibility: false });
}
export default { fetch: edgeHandler };
`);
  modules.unshift('(name = "worker.js", esModule = embed "worker.js")');
  writeFileSync(join(cwd, "worker.capnp"), `using Workerd = import "/workerd/workerd.capnp";
const config :Workerd.Config = (
  services = [(name = "consumer", worker = (
    compatibilityDate = "2026-10-12",
    modules = [${modules.join(",\n")}]
  ))],
  sockets = [(name = "http", address = "127.0.0.1", http = (), service = "consumer")]
);
`);
  const reservation = createServer();
  reservation.listen(0, "127.0.0.1");
  await once(reservation, "listening");
  const port = reservation.address().port;
  await new Promise((resolve, reject) => reservation.close((error) => error ? reject(error) : resolve()));
  const child = spawnChild(binary, ["serve", "worker.capnp", "--socket-addr", `http=127.0.0.1:${port}`], { cwd, stdio: ["ignore", "pipe", "pipe"] });
  let output = "";
  child.stdout.on("data", (chunk) => { output += chunk; });
  child.stderr.on("data", (chunk) => { output += chunk; });
  let spawnError;
  child.on("error", (error) => { spawnError = error; });
  const closed = new Promise(resolve => child.once("close", resolve));
  let verificationError;
  try {
    let response;
    const deadline = Date.now() + 15_000;
    while (Date.now() < deadline && child.exitCode === null && !spawnError) {
      try { response = await fetch(`http://127.0.0.1:${port}/`, { signal: AbortSignal.timeout(2_000) }); break; }
      catch { await delay(50); }
    }
    assert(response, `workerd did not become ready: ${spawnError ?? output}`);
    assert.equal(response.status, 200, `workerd fixture failed: ${await response.clone().text()}\n${output}`);
    assert.deepEqual(await response.json(), { passed: true, nodeCompatibility: false });
    return { cloudflareWorkers: "passed in local workerd, not deployed", workerdVersion: version.stdout.trim(),
      compatibilityDate: "2026-10-12", compatibilityFlags: [], vercelEdgeAdapter: "passed Web Request/Response handler in workerd only, not Vercel" };
  } catch (error) {
    verificationError = error;
    throw error;
  } finally {
    try { await stopWorkerd(child, closed, shutdownWaitMs); }
    catch (error) {
      if (verificationError) throw new AggregateError([verificationError, error], "workerd verification and shutdown failed");
      throw error;
    }
    finally { writeFileSync(join(cwd, "workerd.log"), output); }
  }
}
