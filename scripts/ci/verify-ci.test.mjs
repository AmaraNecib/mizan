import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { verifyInventory } from "./verify-inventory.mjs";
import { evaluateNeeds, requiredJobs } from "./verify-aggregate.mjs";

const root = new URL("../../", import.meta.url);
const workflow = (await readFile(new URL(".github/workflows/ci.yml", root), "utf8")).replaceAll("\r\n", "\n");

function mutateJob(job, before, after) {
  const start = workflow.indexOf(`  ${job}:\n`);
  assert.notEqual(start, -1, `Job must exist: ${job}`);
  const next = workflow.slice(start + 3).search(/\n  [a-z_]+:\n/);
  const end = next < 0 ? workflow.length : start + 3 + next;
  const body = workflow.slice(start, end);
  assert.equal(body.split(before).length, 2, `One mutation target required in ${job}: ${before}`);
  const changed = workflow.slice(0, start) + body.replace(before, after) + workflow.slice(end);
  assert.notEqual(changed, workflow);
  return changed;
}

const expectedJobs = ["core_memory", "compose", "gallery", "packaging"];
const needs = (patch = {}) => JSON.stringify(Object.fromEntries(
  expectedJobs.map((job) => [job, { result: patch[job] ?? "success" }]),
));

test("aggregate accepts exactly the successful required jobs", () => {
  assert.deepEqual(requiredJobs, expectedJobs);
  assert.equal(evaluateNeeds(needs()), true);
});

test("aggregate CLI exits zero only for complete success", () => {
  const script = fileURLToPath(new URL("./verify-aggregate.mjs", import.meta.url));
  const success = spawnSync(process.execPath, [script], {
    env: { ...process.env, NEEDS_JSON: needs() },
  });
  assert.equal(success.status, 0, success.stderr.toString());

  const failure = spawnSync(process.execPath, [script], {
    env: { ...process.env, NEEDS_JSON: needs({ gallery: "cancelled" }) },
  });
  assert.equal(failure.status, 1, failure.stderr.toString());
});

test("aggregate rejects every non-success outcome for each required job", () => {
  for (const job of expectedJobs) {
    for (const result of ["failure", "cancelled", "skipped", "unknown", ""]) {
      assert.equal(evaluateNeeds(needs({ [job]: result })), false, `${job}: ${result}`);
    }
  }
});

test("aggregate rejects missing, extra, and malformed needs", () => {
  for (const raw of ["", "{", "[]", "null", "{}", JSON.stringify({
    ...JSON.parse(needs()), unknown_job: { result: "success" },
  })]) {
    assert.equal(evaluateNeeds(raw), false, raw);
  }
  for (const job of expectedJobs) {
    for (const invalid of [undefined, null, {}, { result: null }]) {
      const raw = JSON.stringify({ ...JSON.parse(needs()), [job]: invalid });
      assert.equal(evaluateNeeds(raw), false, `${job}: ${raw}`);
    }
  }
});

test("inventory matches every manifest test script to one configured CI job", async () => {
  await assert.doesNotReject(() => verifyInventory({ root, workflow }));
});

test("inventory requires focused application tests in the required core job", async () => {
  const missing = workflow.replace("        run: bun run test:application\n", "        run: bun run lint\n");
  assert.notEqual(missing, workflow, "Application test step must exist");
  await assert.rejects(() => verifyInventory({ root, workflow: missing }), {
    message: "CI job core_memory is missing command: bun run test:application",
  });
});

test("inventory rejects missing, duplicate, unknown, and unassigned test workspaces", async () => {
  const duplicate = workflow.replace(
    "bun run --filter='@mizan/compose' test",
    "bun run --filter='@mizan/core' test",
  );
  await assert.rejects(() => verifyInventory({ root, workflow: duplicate }));

  const missing = workflow.replace("bun run --filter='@mizan/memory' test\n", "");
  await assert.rejects(() => verifyInventory({ root, workflow: missing }));

  const unknown = workflow.replace(
    "bun run --filter='@mizan/compose' test",
    "bun run --filter='@mizan/not-a-workspace' test",
  );
  await assert.rejects(() => verifyInventory({ root, workflow: unknown }));

  const wrongAssignment = workflow
    .replace("bun run --filter='@mizan/compose' test", "bun run --filter='@mizan/core' test")
    .replace("bun run --filter='@mizan/core' test\n", "bun run --filter='@mizan/compose' test\n");
  await assert.rejects(() => verifyInventory({ root, workflow: wrongAssignment }));

  const unassigned = workflow.replace(
    "bun run --filter='@mizan/compose' test",
    "echo no package tests",
  );
  await assert.rejects(() => verifyInventory({ root, workflow: unassigned }));
});

test("inventory rejects conditions that can hide required test jobs", async () => {
  const conditional = workflow.replace(
    "    name: Gallery browser tests\n    runs-on:",
    "    name: Gallery browser tests\n    if: false\n    runs-on:",
  );
  await assert.rejects(() => verifyInventory({ root, workflow: conditional }));
  await assert.rejects(() => verifyInventory({
    root, workflow: workflow.replace("permissions:", "permissions:\n  contents: read\n  paths: []"),
  }));
});

test("inventory rejects commented commands and skippable test steps", async () => {
  const commented = workflow.replace(
    "        run: bun run --filter='@mizan/compose' test",
    "        run: echo omitted\n        # bun run --filter='@mizan/compose' test",
  );
  await assert.rejects(() => verifyInventory({ root, workflow: commented }));
  const skipped = workflow.replace(
    "      - name: Test compose\n",
    "      - name: Test compose\n        if: false\n",
  );
  await assert.rejects(() => verifyInventory({ root, workflow: skipped }));
});

test("inventory rejects test assignment to a job outside the required aggregate", async () => {
  const unrequired = workflow
    .replace("  compose:\n", "  optional_compose:\n")
    .concat("\n  compose:\n    runs-on: ubuntu-latest\n    steps:\n      - run: echo empty\n");
  await assert.rejects(() => verifyInventory({ root, workflow: unrequired }));
});

test("inventory rejects self-hosted labels and incomplete per-job setup", async () => {
  for (const job of requiredJobs) {
    for (const [before, after, diagnostic] of [
      ["runs-on: ubuntu-latest", "runs-on: [self-hosted, ubuntu-latest]", `CI job ${job} must use an independent hosted runner`],
      ["bun-version: 1.3.14", "bun-version: 1.4.4", `CI job ${job} must use the pinned Bun version`],
      ["persist-credentials: false", "persist-credentials: true", `CI job ${job} must disable persisted checkout credentials`],
      ["bun install --frozen-lockfile", "bun run lint", `CI job ${job} is missing command: bun install --frozen-lockfile`],
    ]) {
      const changed = mutateJob(job, before, after);
      await assert.rejects(
        () => verifyInventory({ root, workflow: changed }),
        { message: diagnostic },
        `${job}: ${before}`,
      );
    }
  }
});

test("inventory rejects aggregate runner and checkout credential drift", async () => {
  const start = workflow.indexOf("  verify:\n");
  assert.notEqual(start, -1);
  const body = workflow.slice(start);
  for (const [before, after] of [
    ["runs-on: ubuntu-latest", "runs-on: [self-hosted, ubuntu-latest]"],
    ["persist-credentials: false", "persist-credentials: true"],
  ]) {
    const changed = workflow.slice(0, start) + body.replace(before, after);
    assert.notEqual(changed, workflow, `Mutation must change aggregate ${before}`);
    await assert.rejects(() => verifyInventory({ root, workflow: changed }), before);
  }
});

test("inventory rejects conditional shell blocks that suppress a required command", async () => {
  const conditional = workflow.replace(
    "          bun run --filter='@mizan/core' test",
    "          if false; then\n          bun run --filter='@mizan/core' test\n          fi",
  );
  await assert.rejects(() => verifyInventory({ root, workflow: conditional }));
});

test("inventory rejects shell overrides that can suppress an earlier command failure", async () => {
  const customStep = workflow.replace(
    "      - name: Test core and memory\n",
    "      - name: Test core and memory\n        shell: bash {0}\n",
  );
  await assert.rejects(() => verifyInventory({ root, workflow: customStep }));
  const customDefault = workflow.replace(
    "jobs:\n",
    "defaults:\n  run:\n    shell: bash {0}\n\njobs:\n",
  );
  await assert.rejects(() => verifyInventory({ root, workflow: customDefault }));
});

test("inventory rejects skipped aggregate validation steps", async () => {
  const skipped = workflow.replace(
    "      - name: Require every verification job to succeed\n",
    "      - name: Require every verification job to succeed\n        if: false\n",
  );
  await assert.rejects(() => verifyInventory({ root, workflow: skipped }));
});

test("inventory retains push, pull-request, and dispatch trigger coverage", async () => {
  for (const [before, after] of [
    ["  push:\n    branches: [main, develop]", "  push:\n    branches: [main]"],
    ["  pull_request:\n    branches: [main, develop]", "  pull_request:\n    branches: [main]"],
    ["  workflow_dispatch:", "  schedule:"],
  ]) {
    const changed = workflow.replace(before, after);
    assert.notEqual(changed, workflow, `Mutation must change ${before}`);
    await assert.rejects(() => verifyInventory({ root, workflow: changed }), before);
  }
});

test("inventory retains the exact required Verify aggregate contract", async () => {
  for (const [before, after] of [
    ["    needs: [core_memory, compose, gallery, packaging]", "    needs: [core_memory, compose, packaging]"],
    ["    if: ${{ always() }}", "    if: ${{ success() }}"],
    ["    name: Verify (typecheck + test + build)", "    name: Optional verification"],
    ["          NEEDS_JSON: ${{ toJSON(needs) }}", "          NEEDS_JSON: '{}'"],
  ]) {
    const changed = workflow.replace(before, after);
    assert.notEqual(changed, workflow, `Mutation must change ${before}`);
    await assert.rejects(() => verifyInventory({ root, workflow: changed }), before);
  }
});

test("inventory rejects a future test-bearing workspace until CI assigns it", async () => {
  const temporaryRoot = await mkdtemp(join(tmpdir(), "mizan-ci-inventory-"));
  try {
    await writeFile(join(temporaryRoot, "package.json"), await readFile(new URL("package.json", root)));
    for (const workspace of [
      "packages/core", "packages/memory", "packages/compose", "examples/interactive-decision-demo",
    ]) {
      await mkdir(join(temporaryRoot, workspace), { recursive: true });
      await writeFile(
        join(temporaryRoot, workspace, "package.json"),
        await readFile(new URL(`${workspace}/package.json`, root)),
      );
    }
    await assert.doesNotReject(() => verifyInventory({ root: temporaryRoot, workflow }));
    await mkdir(join(temporaryRoot, "packages", "future"), { recursive: true });
    await writeFile(join(temporaryRoot, "packages", "future", "package.json"), JSON.stringify({
      name: "@future/test-bearing", scripts: { test: "node --test" },
    }));
    await assert.rejects(
      () => verifyInventory({ root: temporaryRoot, workflow }),
      { message: "Test workspaces are unassigned: @future/test-bearing" },
    );
  } finally {
    await rm(temporaryRoot, { recursive: true, force: true });
  }
});

test("inventory diagnoses each missing required verification command", async () => {
  for (const [job, command, replacement] of [
    ["core_memory", "bun run typecheck", "bun run lint"],
    ["core_memory", "bun run lint", "bun run typecheck"],
    ["core_memory", "node --test scripts/ci/verify-ci.test.mjs", "bun run lint"],
    ["gallery", "bun run --filter='@mizan/interactive-decision-demo' test", 'bun run --filter="@mizan/interactive-decision-demo" test'],
    ["packaging", "bun run build", "bun run lint"],
    ["packaging", "bun run test:packed-runner", "bun run lint"],
    ["packaging", "bun run verify:packed --skip-build", "bun run lint"],
    ["verify", "node scripts/ci/verify-aggregate.mjs", "bun run lint"],
  ]) {
    // Both gallery spellings preserve assignment; this targets its canonical command check.
    const changed = mutateJob(job, command, replacement);
    await assert.rejects(
      () => verifyInventory({ root, workflow: changed }),
      { message: `CI job ${job} is missing command: ${command}` },
      `${job}: ${command}`,
    );
  }
});
