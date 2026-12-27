import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { validateManifest } from "./manifest.mjs";
import { testWorkerd } from "./workerd.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const fixtures = join(root, "tests/packed-consumers/fixtures");
const evidence = resolve(process.env.PACKED_EVIDENCE_DIR ?? join(root, ".scratch/evidence/65/packed"));
mkdirSync(evidence, { recursive: true });
const external = realpathSync(mkdtempSync(join(tmpdir(), "mizan-packed-")));
const inside = (parent, child) => {
  const r = relative(parent, child);
  return !r.startsWith("..") && !isAbsolute(r);
};
assert(!inside(root, external), "consumer must live outside the repository");
const env = { ...process.env, NODE_PATH: "", NODE_OPTIONS: "", npm_config_offline: "true" };
const report = { head: "", dirty: "", external, versions: {}, archives: {}, consumers: {}, limitations: [
  "No hosted execution or deployment was performed.",
  "Vercel Node and Vercel Edge platform execution is untested. Local adapter tests are not platform certification.",
  "Only the recorded Node, Bun and TypeScript versions were tested; engines and peer ranges are not a tested matrix.",
] };
function command(bin, args, cwd = root) {
  // Invoke npm's installed CLI directly on Windows, without shell interpolation.
  const windowsNpm = process.platform === "win32" && bin === "npm";
  const npmCli = join(dirname(process.execPath), "node_modules/npm/bin/npm-cli.js");
  if (windowsNpm) assert(existsSync(npmCli), `npm CLI not found next to Node: ${npmCli}`);
  const result = spawnSync(windowsNpm ? process.execPath : bin, windowsNpm ? [npmCli, ...args] : args, {
    cwd, env, encoding: "utf8", timeout: 180_000, maxBuffer: 10 * 1024 * 1024,
  });
  const output = `${result.stdout ?? ""}${result.stderr ?? ""}`;
  process.stdout.write(output);
  assert.equal(result.status, 0, `${bin} ${args.join(" ")} failed: ${result.error ?? output}`);
  return output.trim();
}
function json(path, value) { writeFileSync(path, JSON.stringify(value, null, 2) + "\n"); }
function hash(path) { return createHash("sha256").update(readFileSync(path)).digest("hex"); }
function sourceFiles(path) {
  return readdirSync(path, { withFileTypes: true }).flatMap((entry) => entry.isDirectory()
    ? sourceFiles(join(path, entry.name)) : [join(path, entry.name)]);
}
try {
  report.head = command("git", ["rev-parse", "HEAD"]);
  report.dirty = command("git", ["status", "--porcelain"]);
  report.versions.node = process.version;
  report.versions.bun = command("bun", ["--version"]);
  report.versions.npm = command("npm", ["--version"]);
  const tsc = join(root, "node_modules/typescript/bin/tsc");
  report.versions.typescript = command(process.execPath, [tsc, "--version"]);
  if (!process.argv.includes("--skip-build")) command("bun", ["run", "build"]);
  const archives = {};
  for (const name of ["core", "compose", "memory"]) {
    const archive = join(evidence, `${name}.tgz`);
    command("bun", ["pm", "pack", "--ignore-scripts", "--filename", archive], join(root, "packages", name));
    const files = command("tar", ["-tzf", archive]).split(/\r?\n/);
    const unpacked = join(external, `inventory-${name}`);
    mkdirSync(unpacked);
    command("tar", ["-xzf", archive, "-C", unpacked]);
    const manifest = JSON.parse(readFileSync(join(unpacked, "package/package.json"), "utf8"));
    validateManifest(manifest, files);
    archives[name] = archive;
    report.archives[name] = { sha256: hash(archive), files, manifest };
  }
  for (const mode of ["core", "compose", "memory"]) {
    const cwd = join(external, mode);
    mkdirSync(cwd);
    const packages = mode === "core" ? ["core"] : mode === "compose" ? ["core", "compose"] : ["core", "compose", "memory"];
    json(join(cwd, "package.json"), { name: `mizan-proof-${mode}`, private: true, type: "module",
      dependencies: Object.fromEntries(packages.map((p) => [`@mizan/${p}`, `file:${archives[p].replaceAll("\\", "/")}`])) });
    command("npm", ["install", "--offline", "--ignore-scripts", "--legacy-peer-deps", "--no-audit", "--no-fund", "--package-lock=false"], cwd);
    for (const p of packages) {
      const installed = realpathSync(join(cwd, "node_modules/@mizan", p));
      assert(inside(cwd, installed), "installed packages must not be workspace symlinks");
      // Compare every installed file with the extracted archive, including export targets.
      const unpacked = join(external, `inventory-${p}/package`);
      for (const file of sourceFiles(unpacked)) {
        assert.equal(hash(join(installed, relative(unpacked, file))), hash(file), `installed bytes changed: ${file}`);
      }
    }
    if (mode === "core") {
      assert(!existsSync(join(cwd, "node_modules/@mizan/compose")) && !existsSync(join(cwd, "node_modules/@mizan/memory")));
    } else if (mode === "compose") {
      assert(!existsSync(join(cwd, "node_modules/@mizan/memory")));
    }
    const names = mode === "core" ? ["core-consumer.ts"] : mode === "compose"
      ? ["core-consumer.ts", "compose-consumer.ts", "types.ts"]
      : ["core-consumer.ts", "compose-consumer.ts", "memory-consumer.ts", "types.ts"];
    for (const name of names) copyFileSync(join(fixtures, name), join(cwd, name));
    const options = { target: "ES2022", module: "NodeNext", moduleResolution: "NodeNext", strict: true,
      skipLibCheck: false, types: [], lib: ["ES2022"], outDir: "out" };
    json(join(cwd, "tsconfig.json"), { compilerOptions: options, include: names });
    command(process.execPath, [tsc, "-p", "tsconfig.json"], cwd);
    command(process.execPath, [tsc, "-p", "tsconfig.json", "--noEmit", "--module", "ESNext", "--moduleResolution", "bundler"], cwd);
    const imports = mode === "core" ? 'import { run } from "./out/core-consumer.js";' : mode === "compose"
      ? 'import { run as core } from "./out/core-consumer.js"; import { run } from "./out/compose-consumer.js";'
      : 'import { run as core } from "./out/core-consumer.js"; import { run as compose } from "./out/compose-consumer.js"; import { run } from "./out/memory-consumer.js";';
    const calls = mode === "core" ? "await run();" : mode === "compose"
      ? "await core(); await run();"
      : "await core(); await compose(); await run();";
    const run = `${imports} ${calls}`;
    writeFileSync(join(cwd, "run.mjs"), run + '\nconsole.log("Consumer assertions passed");\n');
    command(process.execPath, ["run.mjs"], cwd);
    command("bun", ["run.mjs"], cwd);
    // Bun's package condition selects shipped TypeScript, unlike Node's built JavaScript.
    writeFileSync(join(cwd, "run-source.ts"), run.replaceAll("./out/", "./").replaceAll("-consumer.js", "-consumer.ts"));
    command("bun", ["run-source.ts"], cwd);
    // Exercise a Vercel-shaped Node handler locally. This is not a hosted Vercel runtime.
    writeFileSync(join(cwd, "vercel-node.mjs"), imports + `\nexport default async function handler(_request, response) { ${calls} response.status(200).json({ passed: true }); }\n`);
    writeFileSync(join(cwd, "node-adapter.mjs"), 'import handler from "./vercel-node.mjs"; let status, body; await handler({}, { status(value) { status = value; return this; }, json(value) { body = value; } }); if (status !== 200 || body?.passed !== true) throw Error("Node handler failed");\n');
    command(process.execPath, ["node-adapter.mjs"], cwd);
    const worker = await testWorkerd({ cwd, mode, executable: process.env.WORKERD_PATH });
    report.consumers[mode] = { path: cwd, node: "passed", bun: "passed", types: ["NodeNext", "bundler"],
      vercelNodeAdapter: "passed locally under Node only", ...worker };
  }
  for (const [name, archive] of Object.entries(archives)) assert.equal(hash(archive), report.archives[name].sha256);
  report.status = "passed";
} catch (error) {
  report.status = "failed";
  report.error = String(error.stack ?? error);
  throw error;
} finally {
  json(join(evidence, "report.json"), report);
  console.log(`Packed evidence: ${join(evidence, "report.json")}`);
  console.log(`External consumers retained: ${external}`);
}
