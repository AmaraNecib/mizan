import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { requiredJobs } from "./verify-aggregate.mjs";

function parseJobs(workflow) {
  const jobs = new Map();
  let current;
  let inJobs = false;
  for (const line of workflow.split(/\r?\n/)) {
    if (line === "jobs:") { inJobs = true; continue; }
    if (!inJobs) continue;
    const header = /^  ([a-zA-Z0-9_-]+):\s*$/.exec(line);
    if (header) {
      current = header[1];
      jobs.set(current, []);
    } else if (current) {
      jobs.get(current).push(line);
    }
  }
  return new Map([...jobs].map(([name, lines]) => [name, lines.join("\n")]));
}

// This reads the workflow's simple run steps, not arbitrary YAML or shell syntax.
// Require literal command lines so comments cannot stand in for executed checks.
function runCommands(jobText) {
  const commands = [];
  const lines = jobText.split(/\r?\n/);
  for (let index = 0; index < lines.length; index += 1) {
    const run = /^(\s*)(?:-\s+)?run:\s*(.*)$/.exec(lines[index]);
    if (!run) continue;
    if (run[2] !== "|") {
      commands.push(run[2].trim());
      continue;
    }
    const indentation = run[1].length;
    for (index += 1; index < lines.length; index += 1) {
      const line = lines[index];
      if (line.trim() && line.search(/\S/) <= indentation) { index -= 1; break; }
      const command = line.trim();
      if (command && !command.startsWith("#")) commands.push(command);
    }
  }
  const literalCommands = new Set([
    "bun install --frozen-lockfile", "bun run typecheck", "bun run lint", "bun run test:application",
    "bun run build", "bun run test:packed-runner", "bun run verify:packed --skip-build",
    "node --test scripts/ci/verify-ci.test.mjs", "node scripts/ci/verify-aggregate.mjs",
  ]);
  for (const command of commands) {
    if (!literalCommands.has(command)
      && !/^bun run --filter=['"]?@[a-zA-Z0-9_./-]+['"]? test$/.test(command)) {
      throw new Error(`CI inventory requires literal standalone commands, not shell control flow: ${command}`);
    }
  }
  return commands;
}

function packageTestCommands(jobText) {
  return runCommands(jobText).flatMap((command) => {
    const match = /^bun run --filter=['"]?([^'"\s]+)['"]?\s+test$/.exec(command);
    return match ? [match[1]] : [];
  });
}

function requireCommands(jobs, jobName, commands) {
  const jobText = jobs.get(jobName);
  if (!jobText) throw new Error(`CI job ${jobName} is missing`);
  for (const command of commands) {
    if (!runCommands(jobText).includes(command)) {
      throw new Error(`CI job ${jobName} is missing command: ${command}`);
    }
  }
}

export async function verifyInventory({ root, workflow }) {
  const rootPath = root instanceof URL ? fileURLToPath(root) : root;
  const rootManifest = JSON.parse(await readFile(join(rootPath, "package.json"), "utf8"));
  const workspaces = [];
  for (const pattern of rootManifest.workspaces ?? []) {
    const prefix = pattern.replace(/\/\*$/, "");
    for (const entry of await readdir(join(rootPath, prefix), { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const manifestPath = join(rootPath, prefix, entry.name, "package.json");
      let manifest;
      try {
        manifest = JSON.parse(await readFile(manifestPath, "utf8"));
      } catch (error) {
        if (error.code === "ENOENT") continue;
        throw error;
      }
      if (typeof manifest.scripts?.test === "string") {
        if (typeof manifest.name !== "string") {
          throw new Error(`${manifestPath} has a test script but no package name`);
        }
        workspaces.push(manifest.name);
      }
    }
  }

  // Preserve GitHub's default fail-fast shell rather than interpreting overrides.
  if (/(?:^|\n)\s*shell:/.test(workflow)) {
    throw new Error("CI inventory does not allow shell overrides; use the default fail-fast shell");
  }
  const jobs = parseJobs(workflow);
  const assigned = new Map();
  for (const [jobName, jobText] of jobs) {
    for (const packageName of packageTestCommands(jobText)) {
      if (!workspaces.includes(packageName)) {
        throw new Error(`CI assigns unknown or non-test workspace ${packageName}`);
      }
      if (!requiredJobs.includes(jobName)) {
        throw new Error(`${packageName} is assigned to a job outside the required aggregate`);
      }
      const previous = assigned.get(packageName);
      if (previous) throw new Error(`${packageName} is assigned to both ${previous} and ${jobName}`);
      assigned.set(packageName, jobName);
    }
  }

  const missing = workspaces.filter((name) => !assigned.has(name));
  if (missing.length) throw new Error(`Test workspaces are unassigned: ${missing.join(", ")}`);
  if (assigned.get("@mizan/core") !== "core_memory"
    || assigned.get("@mizan/memory") !== "core_memory"
    || assigned.get("@mizan/compose") !== "compose"
    || assigned.get("@mizan/interactive-decision-demo") !== "gallery") {
    throw new Error("Core/memory, compose, and gallery tests must use their assigned jobs");
  }

  for (const jobName of [...requiredJobs, "verify"]) {
    const jobText = jobs.get(jobName);
    const lines = jobText?.split(/\r?\n/) ?? [];
    if (!lines.includes("    runs-on: ubuntu-latest")) {
      throw new Error(`CI job ${jobName} must use an independent hosted runner`);
    }
    if (!lines.includes("          persist-credentials: false")) {
      throw new Error(`CI job ${jobName} must disable persisted checkout credentials`);
    }
    if (jobName !== "verify") {
      if (!lines.includes("          bun-version: 1.3.14")) {
        throw new Error(`CI job ${jobName} must use the pinned Bun version`);
      }
      requireCommands(jobs, jobName, ["bun install --frozen-lockfile"]);
    }
    if (jobName !== "verify" && jobText.includes("needs:")) {
      throw new Error(`Prerequisite job ${jobName} must not wait on another verification job`);
    }
    if (jobName !== "verify" && /(?:^|\n)\s*(?:-\s+)?if:/.test(jobText)) {
      throw new Error(`Prerequisite job ${jobName} must not have a job or step condition that can skip its tests`);
    }
  }

  requireCommands(jobs, "core_memory", [
    "bun run typecheck", "bun run lint", "node --test scripts/ci/verify-ci.test.mjs", "bun run test:application",
  ]);
  requireCommands(jobs, "gallery", [
    "bun run --filter='@mizan/interactive-decision-demo' test",
  ]);
  requireCommands(jobs, "packaging", [
    "bun run build", "bun run test:packed-runner", "bun run verify:packed --skip-build",
  ]);
  requireCommands(jobs, "verify", ["node scripts/ci/verify-aggregate.mjs"]);

  const aggregate = jobs.get("verify");
  for (const line of aggregate.split(/\r?\n/)) {
    if (/^\s*(?:-\s+)?if:/.test(line) && line !== "    if: ${{ always() }}") {
      throw new Error("Aggregate validation steps cannot be conditional");
    }
  }
  for (const declaration of [
    "    needs: [core_memory, compose, gallery, packaging]",
    "    if: ${{ always() }}", "    name: Verify (typecheck + test + build)",
    "          NEEDS_JSON: ${{ toJSON(needs) }}",
  ]) {
    if (!aggregate.split(/\r?\n/).includes(declaration)) {
      throw new Error(`Aggregate is missing required declaration: ${declaration.trim()}`);
    }
  }
  for (const prerequisite of requiredJobs) {
    if (!aggregate.includes(prerequisite)) {
      throw new Error(`Aggregate does not depend on ${prerequisite}`);
    }
  }
  if (!/^  push:\r?\n    branches: \[main, develop\]$/m.test(workflow)
    || !/^  pull_request:\r?\n    branches: \[main, develop\]$/m.test(workflow)
    || !/^  workflow_dispatch:\s*$/m.test(workflow)
    || /(?:^|\n)\s*paths(?:-ignore)?:/.test(workflow)
    || /(?:^|\n)\s*continue-on-error:/.test(workflow)) {
    throw new Error("CI triggers, checkout settings, or install configuration changed");
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const root = new URL("../../", import.meta.url);
  const workflow = await readFile(new URL(".github/workflows/ci.yml", root), "utf8");
  await verifyInventory({ root, workflow });
  console.log("CI test inventory and required commands match workspace manifests.");
}
