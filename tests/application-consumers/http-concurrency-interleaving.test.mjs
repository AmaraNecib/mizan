import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import test from "node:test";

test("actual PATCH handler rejects deterministic policy and resource races in an isolated Bun process", () => {
  const fixture = fileURLToPath(new URL("./fixtures/http-concurrency-interleaving.fixture.ts", import.meta.url));
  const bun = process.versions.bun ? process.execPath : process.env.BUN_EXECUTABLE ?? "bun";
  const result = spawnSync(bun, ["test", fixture], {
    encoding: "utf8", timeout: 30_000,
    env: { ...process.env, NODE_OPTIONS: "", BUN_OPTIONS: "" },
  });
  assert.ifError(result.error);
  assert.equal(result.status, 0, `${result.stdout ?? ""}\n${result.stderr ?? ""}`);
  assert.match(`${result.stdout}\n${result.stderr}`, /6 pass/);
  assert.match(`${result.stdout}\n${result.stderr}`, /0 fail/);
});
