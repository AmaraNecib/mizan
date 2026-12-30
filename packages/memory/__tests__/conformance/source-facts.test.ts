import { describe, expect, it } from "bun:test";
import { MemoryAdapter } from "../../src/index.js";
import type { Source, SourceOutcome } from "../../../compose/src/index.js";
import {
  runConformance,
  type CanonicalContext,
  type CanonicalSourceScenario,
  type ConformanceFixture,
  type SemanticRuleId,
} from "../../../compose/__tests__/conformance/harness.js";

const now = 1_800_000_000_000;
type NamedFixture = ConformanceFixture & { readonly name: string };

function memoryFixture(): ConformanceFixture {
  return {
    supported: ["source-facts"],
    source: (scenario: CanonicalSourceScenario) => {
      const { setup } = scenario;
      const adapter = new MemoryAdapter({
        partitionKey: setup.partitionKey,
        directFacts: setup.entries.map(({ subjectId, fact }) => ({ principalId: subjectId, fact })),
      });
      return adapter.source as Source<CanonicalContext>;
    },
  };
}

function customReadOnlyFixture(consistency: "current" | "snapshot" = "current", factsDataAsOf = now): ConformanceFixture {
  return {
    supported: ["source-facts", "source-outcomes"],
    source: (scenario: CanonicalSourceScenario): Source<CanonicalContext> => ({
      contribution: "custom-read-only",
      recognitionDomains: [],
      resolve: (query): SourceOutcome => {
        if (scenario.kind === "miss") return { status: "miss" };
        if (scenario.kind === "unavailable") return { status: "unavailable", code: "offline" };
        if (query.partitionKey !== scenario.setup.partitionKey) return { status: "unavailable", code: "offline" };
        const facts = scenario.kind === "complete-empty" ? []
          : scenario.setup.entries.filter(({ subjectId }) => subjectId === query.subjectId).map(({ fact }) => fact);
        return {
          status: "complete",
          binding: { subjectId: query.subjectId, partitionKey: query.partitionKey, action: query.action, scope: query.scope },
          contribution: "custom-read-only",
          recognitionDomains: [],
          snapshot: { facts, knownActions: [] },
          assurance: {
            consistency,
            dataAsOf: scenario.kind === "age-max" ? now - 100
              : scenario.kind === "too-old" ? now - 101
                : scenario.kind === "future" ? now + 1 : scenario.kind === "facts" ? factsDataAsOf : now,
          },
        };
      },
    }),
  };
}

function brokenFixture(name: string, defect: (outcome: Extract<SourceOutcome, { status: "complete" }>, subjectId: string) => Extract<SourceOutcome, { status: "complete" }>): NamedFixture {
  const base = customReadOnlyFixture();
  return {
    name,
    supported: base.supported,
    source: (setup) => {
      const source = base.source(setup);
      return {
        ...source,
        resolve: async (query) => {
          const outcome = await source.resolve(query);
          return outcome.status === "complete" ? defect(outcome, query.subjectId) : outcome;
        },
      };
    },
  };
}

function crossPartitionFixture(mode: "misbound" | "complete-empty" | "miss" | "malformed-unavailable"
  | "empty-unavailable" | "extra-unavailable" | "extra-miss" | "extra-complete"): NamedFixture {
  const base = customReadOnlyFixture();
  return {
    name: `cross-partition-${mode}`,
    supported: ["source-facts"],
    source: (scenario) => {
      const source = base.source(scenario);
      return {
        ...source,
        resolve: async (query): Promise<SourceOutcome> => {
          if (query.partitionKey === scenario.setup.partitionKey) return source.resolve(query);
          if (mode === "miss") return { status: "miss" };
          if (mode === "empty-unavailable") return { status: "unavailable", code: "" };
          if (mode === "extra-unavailable") return { status: "unavailable", code: "offline", extra: true } as unknown as SourceOutcome;
          if (mode === "extra-miss") return { status: "miss", extra: true } as unknown as SourceOutcome;
          if (mode === "malformed-unavailable") {
            return { status: "unavailable", code: undefined } as unknown as SourceOutcome;
          }
          const original = await source.resolve({
            ...query,
            partitionKey: scenario.setup.partitionKey,
            context: { ...query.context, partitionKey: scenario.setup.partitionKey },
          });
          if (original.status !== "complete") return original;
          const outcome: SourceOutcome = {
            ...original,
            binding: { ...original.binding, partitionKey: mode === "misbound" ? scenario.setup.partitionKey : query.partitionKey },
            snapshot: { ...original.snapshot, facts: [] },
          };
          return mode === "extra-complete" ? { ...outcome, extra: true } as unknown as SourceOutcome : outcome;
        },
      };
    },
  };
}

function malformedCapturedFixture(subjectId: string, occurrence: number, partitionKey?: string): NamedFixture {
  const base = customReadOnlyFixture();
  return {
    name: `malformed-captured-${subjectId}-${occurrence}${partitionKey === undefined ? "" : `-${partitionKey}`}`,
    supported: ["source-facts"],
    source: (scenario) => {
      const source = base.source(scenario);
      let matchingCalls = 0;
      return {
        ...source,
        resolve: async (query): Promise<SourceOutcome> => {
          const outcome = await source.resolve(query);
          const matches = query.subjectId === subjectId && (partitionKey === undefined || query.partitionKey === partitionKey);
          if (matches) matchingCalls += 1;
          return matches && matchingCalls === occurrence
            ? { ...outcome, extra: true } as unknown as SourceOutcome : outcome;
        },
      };
    },
  };
}

const brokenCases: readonly { fixture: NamedFixture; ruleId: SemanticRuleId }[] = [
  { fixture: malformedCapturedFixture("alice", 1), ruleId: "SOURCE.COMPLETENESS" },
  { fixture: malformedCapturedFixture("bob", 2), ruleId: "SOURCE.COMPLETENESS" },
  { fixture: malformedCapturedFixture("alice", 2, "tenant-b"), ruleId: "BINDING.PARTITION" },
  { fixture: crossPartitionFixture("misbound"), ruleId: "BINDING.PARTITION" },
  { fixture: crossPartitionFixture("malformed-unavailable"), ruleId: "BINDING.PARTITION" },
  { fixture: crossPartitionFixture("empty-unavailable"), ruleId: "BINDING.PARTITION" },
  { fixture: crossPartitionFixture("extra-unavailable"), ruleId: "BINDING.PARTITION" },
  { fixture: crossPartitionFixture("extra-miss"), ruleId: "BINDING.PARTITION" },
  { fixture: crossPartitionFixture("extra-complete"), ruleId: "BINDING.PARTITION" },
  {
    fixture: brokenFixture("wrong-subject-binding", (outcome) => ({
      ...outcome, binding: { ...outcome.binding, subjectId: "mallory" },
    })),
    ruleId: "BINDING.SUBJECT",
  },
  {
    fixture: brokenFixture("wrong-action-binding", (outcome) => ({
      ...outcome, binding: { ...outcome.binding, action: "records:write" },
    })),
    ruleId: "BINDING.ACTION",
  },
  {
    fixture: brokenFixture("fixed-read-action-binding", (outcome) => ({
      ...outcome, binding: { ...outcome.binding, action: "records:read" },
    })),
    ruleId: "BINDING.ACTION",
  },
  {
    fixture: brokenFixture("wrong-partition-binding", (outcome) => ({
      ...outcome, binding: { ...outcome.binding, partitionKey: "tenant-b" },
    })),
    ruleId: "BINDING.PARTITION",
  },
  {
    fixture: brokenFixture("scope-extra-key", (outcome) => ({
      ...outcome, binding: { ...outcome.binding, scope: { workspace: "blue", organization: "unexpected" } },
    })),
    ruleId: "BINDING.SCOPE",
  },
  {
    fixture: brokenFixture("scope-missing-key", (outcome) => ({
      ...outcome, binding: { ...outcome.binding, scope: {} },
    })),
    ruleId: "BINDING.SCOPE",
  },
  {
    fixture: brokenFixture("scope-wrong-value", (outcome) => ({
      ...outcome, binding: { ...outcome.binding, scope: { workspace: "green" } },
    })),
    ruleId: "BINDING.SCOPE",
  },
  {
    fixture: brokenFixture("denial-dropped", (outcome) => ({
      ...outcome, snapshot: { ...outcome.snapshot, facts: outcome.snapshot.facts.filter((fact) => fact.effect !== "deny") },
    })),
    ruleId: "FACTS.DENY_PRECEDENCE",
  },
  {
    fixture: brokenFixture("subject-leak", (outcome, subjectId) => subjectId === "bob" ? {
      ...outcome,
      snapshot: { ...outcome.snapshot, facts: [
        { permission: "records:read", effect: "grant" },
      ] },
    } : outcome),
    ruleId: "FACTS.SUBJECT_ISOLATION",
  },
  {
    fixture: brokenFixture("wrong-contribution", (outcome) => ({ ...outcome, contribution: "other" })),
    ruleId: "SOURCE.CONTRIBUTION",
  },
  {
    fixture: brokenFixture("wrong-recognition-domain", (outcome) => ({
      ...outcome, recognitionDomains: ["unexpected"],
    })),
    ruleId: "SOURCE.RECOGNITION",
  },
  {
    fixture: brokenFixture("incomplete-snapshot", (outcome) => ({
      ...outcome, snapshot: undefined,
    } as unknown as typeof outcome)),
    ruleId: "SOURCE.COMPLETENESS",
  },
];

describe("source conformance profiles", () => {
  it("runs shared source facts for MemoryAdapter and reports unsupported profiles", async () => {
    const report = await runConformance(memoryFixture(), [
      "source-facts", "source-outcomes", "cache", "revocation", "management", "import",
    ]);
    expect(report.status).toBe("passed");
    expect(report.passed).toEqual(["source-facts"]);
    expect(report.unsupported).toEqual(["source-outcomes", "cache", "revocation", "management", "import"]);
  });

  it("runs fact and outcome scenarios against a custom read-only source", async () => {
    const report = await runConformance(customReadOnlyFixture(), [
      "source-facts", "source-outcomes", "cache", "revocation", "management", "import",
    ]);
    expect(report.status).toBe("passed");
    expect(report.passed).toEqual(["source-facts", "source-outcomes"]);
    expect(report.unsupported).toEqual(["cache", "revocation", "management", "import"]);
  });

  it("checks snapshot-consistent facts without selecting freshness", async () => {
    const report = await runConformance(customReadOnlyFixture("snapshot", now - 1_000), ["source-facts"]);
    expect(report.passed).toEqual(["source-facts"]);
  });

  it("checks snapshot-consistent outcomes alone and alongside facts", async () => {
    for (const selected of [["source-outcomes"], ["source-facts", "source-outcomes"]] as const) {
      const report = await runConformance(customReadOnlyFixture("snapshot"), selected);
      expect(report.passed).toEqual(selected);
    }
  });

  it("rejects stale age-max evidence when the outcome contract is selected", async () => {
    const base = customReadOnlyFixture();
    const stale: ConformanceFixture = {
      supported: ["source-outcomes"],
      source: (scenario) => {
        const source = base.source(scenario);
        return {
          ...source,
          resolve: async (query): Promise<SourceOutcome> => {
            const outcome = await source.resolve(query);
            return scenario.kind === "age-max" && outcome.status === "complete"
              ? { ...outcome, assurance: { ...outcome.assurance, dataAsOf: now - 101 } } : outcome;
          },
        };
      },
    };
    await expect(runConformance(stale, ["source-outcomes"])).rejects.toMatchObject({ ruleId: "OUTCOME.FRESHNESS" });
  });

  for (const kind of ["age-max", "too-old", "future"] as const) {
    it(`rejects a substituted timestamp for the ${kind} scenario`, async () => {
      const base = customReadOnlyFixture();
      const substituted: ConformanceFixture = {
        supported: ["source-outcomes"],
        source: (scenario) => {
          const source = base.source(scenario);
          return {
            ...source,
            resolve: async (query): Promise<SourceOutcome> => {
              const outcome = await source.resolve(query);
              return scenario.kind === kind && outcome.status === "complete"
                ? { ...outcome, assurance: { ...outcome.assurance, dataAsOf: kind === "age-max" ? now : now - 102 } }
                : outcome;
            },
          };
        },
      };
      await expect(runConformance(substituted, ["source-outcomes"])).rejects.toMatchObject({ ruleId: "OUTCOME.FRESHNESS" });
    });
  }

  it("uses each captured freshness outcome without resolving its source again", async () => {
    const base = customReadOnlyFixture();
    const calls = new Map<string, number>();
    const once: ConformanceFixture = {
      supported: ["source-outcomes"],
      source: (scenario) => {
        const source = base.source(scenario);
        return {
          ...source,
          resolve(query) {
            if (["age-max", "too-old", "future"].includes(scenario.kind)) {
              const count = (calls.get(scenario.kind) ?? 0) + 1;
              calls.set(scenario.kind, count);
              if (count > 1) throw new Error("freshness source resolved twice");
            }
            return source.resolve(query);
          },
        };
      },
    };
    await runConformance(once, ["source-outcomes"]);
    expect([...calls.entries()]).toEqual([["age-max", 1], ["too-old", 1], ["future", 1]]);
  });

  for (const status of ["miss", "unavailable"] as const) {
    it(`accepts an action-limited source returning ${status} for the alternate action`, async () => {
      const base = customReadOnlyFixture();
      let alternateCalls = 0;
      const limited: ConformanceFixture = {
        supported: ["source-facts"],
        source: (scenario) => {
          const source = base.source(scenario);
          return {
            ...source,
            resolve(query) {
              if (query.action === "records:write") {
                alternateCalls += 1;
                return status === "miss" ? { status: "miss" } : { status: "unavailable", code: "unsupported-action" };
              }
              return source.resolve(query);
            },
          };
        },
      };
      const report = await runConformance(limited, ["source-facts"]);
      expect(report.passed).toEqual(["source-facts"]);
      expect(alternateCalls).toBe(1);
    });
  }

  it("marks an unsupported-only matrix as unsupported, not passed", async () => {
    const report = await runConformance(memoryFixture(), ["source-outcomes", "cache"]);
    expect(report.status).toBe("unsupported");
    expect(report.passed).toEqual([]);
    expect(report.unsupported).toEqual(["source-outcomes", "cache"]);
  });

  for (const mode of ["complete-empty", "miss"] as const) {
    it(`accepts a valid cross-partition ${mode} without requiring unavailable`, async () => {
      const report = await runConformance(crossPartitionFixture(mode), ["source-facts"]);
      expect(report.status).toBe("passed");
      expect(report.passed).toEqual(["source-facts"]);
    });
  }

  it("invokes fixture resolvers with the canonical frozen Source receiver", async () => {
    const base = customReadOnlyFixture();
    const fixture: ConformanceFixture = {
      supported: ["source-facts"],
      source: (scenario) => {
        const original = base.source(scenario);
        return {
          ...original,
          resolve(query) {
            if (!Object.isFrozen(this) || !Object.isFrozen(this.recognitionDomains)) {
              return { status: "unavailable", code: "wrong-receiver" };
            }
            return original.resolve(query);
          },
        };
      },
    };
    const report = await runConformance(fixture, ["source-facts"]);
    expect(report.status).toBe("passed");
  });

  it("isolates scenario queries and setup from a mutating fixture factory", async () => {
    const base = customReadOnlyFixture();
    let laterSubject = "unset";
    let laterPermission = "unset";
    let laterScope = "unset";
    const mutating: ConformanceFixture = {
      supported: ["source-outcomes"],
      source: (scenario) => {
        if (scenario.kind === "miss") {
          expect(Object.isFrozen(scenario.setup)).toBe(true);
          expect(Object.isFrozen(scenario.setup.entries)).toBe(true);
          expect(Object.isFrozen(scenario.setup.entries[0]!.fact)).toBe(true);
          expect(Object.isFrozen(scenario.setup.entries[1]!.fact.scope)).toBe(true);
          try {
            (scenario.setup.entries[0]!.fact as { permission: string }).permission = "poisoned:permission";
          } catch {}
          try {
            (scenario.setup.entries[1]!.fact.scope as { workspace: string }).workspace = "poisoned";
          } catch {}
          const source = base.source(scenario);
          return {
            ...source,
            resolve: (request) => {
              expect(Object.isFrozen(request)).toBe(true);
              expect(Object.isFrozen(request.context)).toBe(true);
              expect(Object.isFrozen(request.scope)).toBe(true);
              expect(request.context.scope === request.scope).toBe(true);
              try {
                (request as { subjectId: string }).subjectId = "mallory";
              } catch {}
              expect(request.subjectId).toBe("alice");
              return source.resolve(request);
            },
          };
        }
        const source = base.source(scenario);
        if (scenario.kind !== "unavailable") return source;
        laterPermission = scenario.setup.entries[0]!.fact.permission;
        laterScope = scenario.setup.entries[1]!.fact.scope?.workspace ?? "missing";
        return {
          ...source,
          resolve: (request) => {
            laterSubject = request.subjectId;
            return source.resolve(request);
          },
        };
      },
    };

    const report = await runConformance(mutating, ["source-outcomes"]);
    expect(report.passed).toEqual(["source-outcomes"]);
    expect(laterSubject).toBe("alice");
    expect(laterPermission).toBe("records:read");
    expect(laterScope).toBe("red");
    const laterRun = await runConformance(base, ["source-facts", "source-outcomes"]);
    expect(laterRun.passed).toEqual(["source-facts", "source-outcomes"]);
  });

  for (const { fixture, ruleId } of brokenCases) {
    it(`rejects the ${fixture.name} source with a safe semantic rule`, async () => {
      await expect(runConformance(fixture, ["source-facts"])).rejects.toMatchObject({ ruleId });
    });
  }
});
