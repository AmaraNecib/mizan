import { describe, expect, it } from "bun:test";
import { runComposeContracts } from "./harness.js";

describe("global Compose contracts", () => {
  it("runs fallback, all, and denial precedence outside adapter conformance", async () => {
    const report = await runComposeContracts(["composition"]);
    expect(report.status).toBe("passed");
    expect(report.passed).toEqual(["composition"]);
  });

  it("runs guard denial, outage, short-circuit, and per-call checks outside adapter conformance", async () => {
    const report = await runComposeContracts(["request-guards"]);
    expect(report.status).toBe("passed");
    expect(report.passed).toEqual(["request-guards"]);
  });
});
