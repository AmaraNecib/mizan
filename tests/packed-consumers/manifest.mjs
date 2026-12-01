import assert from "node:assert/strict";

// Inspect the packed manifest, not the workspace manifest that Bun rewrites.
export function validateManifest(manifest, files) {
  for (const [name, version] of Object.entries(manifest.dependencies ?? {})) {
    assert(!version.startsWith("workspace:"), `${name} still uses workspace protocol`);
  }
  if (manifest.name === "@mizan/core") {
    assert.equal(Object.keys(manifest.dependencies ?? {}).length, 0, "core must have no runtime dependencies");
    assert(manifest.exports?.["./normalization"], "missing normalization public entry point");
  }
  assert(manifest.exports?.["."], "missing root public entry point");
  for (const [entry, conditions] of Object.entries(manifest.exports)) {
    for (const condition of ["types", "bun", "import", "default"]) {
      const target = conditions[condition];
      assert.equal(typeof target, "string", `${entry} missing ${condition} target`);
      assert(target.startsWith("./") && !target.includes(".."), `${entry} has invalid target ${target}`);
      assert(files.includes(`package/${target.slice(2)}`), `${entry} missing packed target ${target}`);
    }
  }
}
