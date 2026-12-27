import { describe, expect, it } from "bun:test";
import * as core from "../src/index.ts";

describe("@mizan/core public exports", () => {
  it("exposes direct evaluation, normalization-adjacent inspection and schedules", () => {
    expect(core.evaluate({
      action: "records:read",
      at: 1_000,
      snapshot: { knownActions: ["records:read"], facts: [{ permission: "records:read", effect: "grant" }] },
    })).toEqual({ outcome: "allow", code: "granted", recognition: "known" });
    expect(core.inspectAccess).toBeInstanceOf(Function);
    expect(core.defineStates).toBeInstanceOf(Function);
  });

  it("does not export the retired execution API", () => {
    const retired = ["createMizan", "Mizan", "PrincipalEvaluator", "can", "decide", "matchesPermission"];
    for (const name of retired) expect(name in core).toBe(false);
  });
});
