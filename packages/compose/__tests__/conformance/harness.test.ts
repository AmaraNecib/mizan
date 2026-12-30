import { describe, expect, it } from "bun:test";
import type { Source, SourceOutcome } from "../../src/index.js";
import {
  ConformanceFailure,
  runComposeContracts,
  runConformance,
  type CanonicalContext,
  type CanonicalSourceScenario,
  type ConformanceFixture,
} from "./harness.js";

function completeSource(): Source<CanonicalContext> {
  return {
    contribution: "fixture",
    recognitionDomains: [],
    resolve: (query) => query.partitionKey !== "tenant-a" ? { status: "unavailable", code: "offline" } : ({
      status: "complete",
      binding: { subjectId: query.subjectId, partitionKey: query.partitionKey, action: query.action, scope: query.scope },
      contribution: "fixture",
      recognitionDomains: [],
      snapshot: { facts: query.subjectId === "alice" ? [
        { permission: "records:read", effect: "grant" },
        { permission: "records:read", effect: "deny", scope: { workspace: "red" } },
      ] : [], knownActions: [] },
      assurance: { consistency: "current", dataAsOf: query.startedAt },
    }),
  };
}

function fixture(
  supported: readonly string[],
  source: (scenario: CanonicalSourceScenario) => Source<CanonicalContext> = () => completeSource(),
): ConformanceFixture {
  return { supported, source } as unknown as ConformanceFixture;
}

describe("runner safety and profile boundaries", () => {
  it("runs every advertised adapter profile through the fixture source", async () => {
    for (const profile of ["source-facts", "source-outcomes"] as const) {
      let calls = 0;
      const throwing = fixture([profile], () => {
        calls += 1;
        throw new Error("host schema secret");
      });
      const ruleId = profile === "source-facts" ? "SOURCE.FACTS" : "SOURCE.OUTCOMES";
      await expect(runConformance(throwing, [profile])).rejects.toMatchObject({ ruleId });
      expect(calls > 0).toBe(true);
    }
  });

  it("keeps unimplemented declarations unsupported, including unsupported-only selection", async () => {
    const unimplemented = ["optional-contributors", "cache", "revocation", "management", "import"] as const;
    const report = await runConformance(fixture(unimplemented), unimplemented);
    expect(report.status).toBe("unsupported");
    expect(report.passed).toEqual([]);
    expect(report.unsupported).toEqual(unimplemented);
  });

  it("does not trust mutated semantic errors thrown by a fixture", async () => {
    const forged = new ConformanceFailure("FACTS.GRANT");
    forged.message = "private_schema leaked_value";
    Object.defineProperty(forged, "ruleId", { value: "BINDING.SUBJECT", configurable: true });
    const hostFixture = fixture(["source-facts"], () => { throw forged; });
    const caught = await runConformance(hostFixture, ["source-facts"]).catch((error: unknown) => error);
    expect(caught).toMatchObject({ ruleId: "SOURCE.FACTS", message: "Source fact contract failed." });
    expect(String((caught as Error).message).includes("leaked_value")).toBe(false);
    expect(caught === forged).toBe(false);
  });

  it("normalizes throwing metadata getters and proxy traps", async () => {
    const hostile = Object.defineProperty({}, "supported", {
      get() { throw new Error("secret from supported getter"); },
    });
    const getterError = await runConformance(hostile as ConformanceFixture, ["source-facts"])
      .catch((error: unknown) => error);
    expect(getterError).toMatchObject({ ruleId: "RUNNER.METADATA", message: "Fixture metadata is invalid." });

    const proxyError = await runConformance(new Proxy({}, { getOwnPropertyDescriptor() { throw new Error("proxy secret"); } }) as ConformanceFixture, ["source-facts"])
      .catch((error: unknown) => error);
    expect(proxyError).toMatchObject({ ruleId: "RUNNER.METADATA", message: "Fixture metadata is invalid." });

    const sourceGetter = Object.defineProperties({}, {
      supported: { value: ["source-facts"], enumerable: true },
      source: { get() { throw new Error("private source secret"); } },
    });
    const sourceError = await runConformance(sourceGetter as ConformanceFixture, ["source-facts"])
      .catch((error: unknown) => error);
    expect(sourceError).toMatchObject({ ruleId: "RUNNER.METADATA", message: "Fixture metadata is invalid." });
  });

  it("attributes hostile selection proxy traps to profile selection", async () => {
    const hostError = new Error("private_selection_secret");
    const handlers: ProxyHandler<string[]>[] = [
      { getPrototypeOf() { throw hostError; } },
      { ownKeys() { throw hostError; } },
    ];
    let calls = 0;
    const hostFixture = fixture(["source-facts"], () => { calls += 1; return completeSource(); });
    for (const handler of handlers) {
      const caught = await runConformance(hostFixture, new Proxy(["source-facts"], handler))
        .catch((error: unknown) => error);
      expect(caught).toMatchObject({ ruleId: "RUNNER.INVALID_PROFILE", message: "The selected contract profile is invalid." });
      expect(caught instanceof ConformanceFailure).toBe(true);
      expect(caught === hostError).toBe(false);
      expect(String(caught).includes("private_selection_secret")).toBe(false);
    }
    expect(calls).toBe(0);
  });

  it("omits arbitrary fixture names without invoking their getter", async () => {
    let nameReads = 0;
    const hostFixture = Object.defineProperties({}, {
      supported: { value: ["source-facts"], enumerable: true },
      source: { value: () => completeSource(), enumerable: true },
      name: { get() { nameReads += 1; throw new Error("private tenant name"); } },
    }) as ConformanceFixture;
    const report = await runConformance(hostFixture, ["source-facts"]);
    expect("fixture" in report).toBe(false);
    expect(nameReads).toBe(0);
  });

  it("redacts throwing source-outcome getters and proxy traps", async () => {
    const secret = "private_outcome_secret";
    const hostError = new Error(secret);
    const outcomes = [
      Object.defineProperty({}, "status", { get() { throw hostError; } }),
      new Proxy({}, { get() { throw hostError; } }),
    ];
    for (const outcome of outcomes) {
      const hostile = fixture(["source-facts"], () => ({
        ...completeSource(), resolve: () => outcome as SourceOutcome,
      }));
      const caught = await runConformance(hostile, ["source-facts"]).catch((error: unknown) => error);
      expect(caught).toMatchObject({ ruleId: "SOURCE.FACTS", message: "Source fact contract failed." });
      expect(caught instanceof ConformanceFailure).toBe(true);
      expect(caught === hostError).toBe(false);
      expect(String(caught).includes(secret)).toBe(false);
    }
  });

  it("keeps global Compose contracts separate from adapter reports", async () => {
    const report = await runComposeContracts(["composition", "request-guards"]);
    expect(report.passed).toEqual(["composition", "request-guards"]);
    expect("fixture" in report).toBe(false);
  });
});
