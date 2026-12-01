import { describe, expect, it } from "bun:test";
import { accept, all, createAuthorizer, fallback, type Decision, type Source } from "@mizan/compose";

const binding = { subjectId: "u1", partitionKey: "p1", scope: { tenant: "a" } } as const;
const validate = (value: unknown): value is { id: string } => typeof value === "object" && value !== null && "id" in value && typeof value.id === "string";

const cases: readonly { name: string; grantExpires?: number; denialStarts?: number; receiptAge?: number; guardUntil?: number; expected: Decision }[] = [
  { name: "new denial from a separate required receipt", denialStarts: 1_001, expected: { outcome: "deny", code: "explicit-deny" } },
  { name: "grant expiry", grantExpires: 1_001, expected: { outcome: "deny", code: "no-applicable-grant" } },
  { name: "each receipt's own acceptance budget", receiptAge: 0, expected: { outcome: "indeterminate", code: "assurance-unmet" } },
  { name: "guard expiry before evidence expiry", guardUntil: 1_001, receiptAge: 0, expected: { outcome: "indeterminate", code: "guard-expired" } },
  { name: "unchanged acceptable evidence", expected: { outcome: "allow", code: "granted", recognition: "known" } },
];

describe("integrated retained receipts and resource waits", () => {
  for (const scenario of cases) {
    it(`rechecks ${scenario.name} without resolving the chosen fallback again`, async () => {
      let now = 1_000;
      let acquisitions = 0;
      const grants: Source<unknown> = {
        contribution: "grants", recognitionDomains: [], resolve: (query) => {
          acquisitions += 1;
          return {
            status: "complete", binding: { ...binding, action: query.action }, contribution: "grants", recognitionDomains: [],
            snapshot: { knownActions: [], facts: [{ permission: query.action, effect: "grant",
              ...(scenario.grantExpires === undefined ? {} : { expiresAt: scenario.grantExpires }),
            }] }, assurance: { consistency: "current", dataAsOf: 1_000 },
          };
        },
      };
      const denials: Source<unknown> = {
        contribution: "denials", recognitionDomains: [], resolve: (query) => {
          acquisitions += 1;
          return {
            status: "complete", binding: { ...binding, action: query.action }, contribution: "denials", recognitionDomains: [],
            snapshot: { knownActions: [], facts: scenario.denialStarts === undefined ? [] : [
              { permission: "*", effect: "deny", startsAt: scenario.denialStarts },
            ] }, assurance: { consistency: "current", dataAsOf: 1_000 },
          };
        },
      };
      const chosen = fallback([
        accept({ ...grants, resolve: () => ({ status: "miss" }) }, { consistency: "snapshot", maxAgeMs: 100_000 }),
        accept(grants, { consistency: "current", maxAgeMs: 10_000 }),
      ]);
      const plan = all({ chosen, denials: accept(denials, { consistency: "current", maxAgeMs: scenario.receiptAge ?? 10_000 }) });
      let release!: () => void;
      let enter!: () => void;
      const entered = new Promise<void>((resolve) => { enter = resolve; });
      const waiting = new Promise<void>((resolve) => { release = resolve; });
      const auth = createAuthorizer({ policy: { riskLevels: ["low"] }, bindContext: () => binding, clock: () => now, actions: {
        "files.read": { source: plan, recognitionRequirements: [],
          guards: [() => ({ status: "pass" as const, ...(scenario.guardUntil === undefined ? {} : { validUntil: scenario.guardUntil }) })],
          condition: { validate, test: async () => { enter(); await waiting; return { status: "pass" as const }; } },
        },
      } });
      const pending = auth.forContext({}).decide("files.read", { id: "f1" });
      await entered;
      now = 1_001;
      release();
      await expect(pending).resolves.toEqual(scenario.expected);
      expect(acquisitions).toBe(2);
    });
  }
});
