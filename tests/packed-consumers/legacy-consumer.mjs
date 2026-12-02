import assert from "node:assert/strict";
import * as core from "@mizan/core";
import { MemoryAdapter, useMemoryAdapter } from "@mizan/memory";

for (const name of ["createMizan", "Mizan", "PrincipalEvaluator", "can", "decide", "matchesPermission"]) {
  assert.equal(typeof core[name], "function", `legacy export ${name} must remain available`);
}
const mizan = core.createMizan();
useMemoryAdapter(mizan, new MemoryAdapter({ facts: [
  { permission: "files.read", effect: "grant" },
  { permission: "files.delete", effect: "grant" },
  { permission: "files.delete", effect: "deny" },
] }));
const principal = mizan.forPrincipal("local-user");
assert(principal instanceof core.PrincipalEvaluator);
assert.equal(await principal.can("files.read"), true);
const denied = await principal.decide("files.delete");
assert.equal(denied.decision, "deny");
assert.equal(denied.reason, "matching-denial");
assert.equal((await principal.decide("files.unknown")).reason, "no-grant");
assert.equal(await core.can("files.unknown"), false);
assert.equal((await core.decide("files.unknown")).decision, "deny");
assert.equal(core.matchesPermission("files.read", "files.*"), true);
console.log("Legacy packed core/memory exports and decision shape preserved");
