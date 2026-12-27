import assert from "node:assert/strict";
import { mock, test } from "node:test";
import childProcess from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
import { packageModuleEntries, packageNamesForMode, testWorkerd } from "./workerd.mjs";

test("memory workerd mode generates every package root and built module registration", () => {
  const names = packageNamesForMode("memory");
  assert.deepEqual(names, ["core", "compose", "memory"]);
  const entries = packageModuleEntries(names.map((name) => ({ name, files: ["index.js", "index.d.ts"] })));
  assert.deepEqual(entries, [
    `(name = "@mizan/core", esModule = "export * from './core/index.js';")`,
    `(name = "@mizan/core/index.js", esModule = embed "node_modules/@mizan/core/dist/index.js")`,
    `(name = "@mizan/compose", esModule = "export * from './compose/index.js';")`,
    `(name = "@mizan/compose/index.js", esModule = embed "node_modules/@mizan/compose/dist/index.js")`,
    `(name = "@mizan/memory", esModule = "export * from './memory/index.js';")`,
    `(name = "@mizan/memory/index.js", esModule = embed "node_modules/@mizan/memory/dist/index.js")`,
  ]);
});

test("an explicitly configured missing runtime fails instead of claiming a skip", async () => {
  await assert.rejects(testWorkerd({ cwd: process.cwd(), mode: "core", executable: "mizan-no-such-workerd-executable" }), /configured workerd unavailable/);
});

test("a discovered runtime with a failed version probe is an error, not an optional skip", async () => {
  // Mock only the external process seam. The helper still owns the skip/fail decision.
  const probe = mock.method(childProcess, "spawnSync", () => ({ status: 1, stdout: "", stderr: "broken runtime" }));
  syncBuiltinESMExports();
  try {
    await assert.rejects(testWorkerd({ cwd: process.cwd(), mode: "core" }), /workerd unavailable/);
  } finally {
    probe.mock.restore();
    syncBuiltinESMExports();
  }
});

test("a runtime probe timeout cannot downgrade to optional absence", async () => {
  const error = Object.assign(new Error("probe timed out"), { code: "ETIMEDOUT" });
  const probe = mock.method(childProcess, "spawnSync", () => ({ status: null, error }));
  syncBuiltinESMExports();
  try {
    await assert.rejects(testWorkerd({ cwd: process.cwd(), mode: "core" }), /workerd unavailable/);
  } finally {
    probe.mock.restore();
    syncBuiltinESMExports();
  }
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
