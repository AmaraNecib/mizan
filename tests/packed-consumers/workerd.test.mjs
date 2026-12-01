import assert from "node:assert/strict";
import { test } from "node:test";
import { testWorkerd } from "./workerd.mjs";

test("an explicitly configured missing runtime fails instead of claiming a skip", async () => {
  await assert.rejects(testWorkerd({ cwd: process.cwd(), mode: "core", executable: "mizan-no-such-workerd-executable" }), /configured workerd unavailable/);
});

test("automatic runtime absence is recorded as untested, unless required", async () => {
  const previous = { PATH: process.env.PATH, REQUIRE_WORKERD: process.env.REQUIRE_WORKERD };
  try {
    process.env.PATH = "";
    delete process.env.REQUIRE_WORKERD;
    const outcome = await testWorkerd({ cwd: process.cwd(), mode: "core" });
    assert.match(outcome.cloudflareWorkers, /^untested:/);
    assert.match(outcome.vercelEdgeAdapter, /^untested:/);
    process.env.REQUIRE_WORKERD = "1";
    await assert.rejects(testWorkerd({ cwd: process.cwd(), mode: "core" }), /configured workerd unavailable/);
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  }
});
