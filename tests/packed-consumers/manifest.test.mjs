import assert from "node:assert/strict";
import { test } from "node:test";
import { validateManifest } from "./manifest.mjs";

const core = {
  name: "@mizan/core", version: "0.1.0", type: "module",
  exports: { ".": { types: "./src/index.ts", import: "./dist/index.js", bun: "./src/index.ts", default: "./dist/index.js" },
    "./normalization": { types: "./src/normalization.ts", import: "./dist/normalization.js", bun: "./src/normalization.ts", default: "./dist/normalization.js" } },
};
const files = ["package/package.json", "package/src/index.ts", "package/dist/index.js", "package/src/normalization.ts", "package/dist/normalization.js"];

test("accepts a runtime-independent core with all advertised archive targets", () => {
  validateManifest(core, files);
});
test("rejects a workspace protocol left in an actual consumer dependency", () => {
  assert.throws(() => validateManifest({ name: "@mizan/compose", dependencies: { "@mizan/core": "workspace:*" } }, files), /workspace/);
});
test("rejects runtime dependencies in core", () => {
  assert.throws(() => validateManifest({ ...core, dependencies: { "@mizan/compose": "0.1.0" } }, files), /runtime depend/);
});
test("rejects missing packed export targets", () => {
  assert.throws(() => validateManifest(core, files.filter((f) => !f.endsWith("dist/index.js"))), /missing.*dist\/index.js/);
});
test("rejects absent public entry points", () => {
  assert.throws(() => validateManifest({ ...core, exports: { ".": core.exports["."] } }, files), /normalization/);
});
