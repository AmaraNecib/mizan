import { describe, expect, it } from "bun:test";
import { accept, AuthorizationFault, createAuthorizer, forAction, type Guard, type Source } from "@mizan/compose";

const context = { userId: "owner-a", tenantId: "tenant-a" };
const policy = { riskLevels: ["low"] } as const;
const requirements = { consistency: "current", maxAgeMs: 1_000 } as const;
type File = { readonly id: string };
type Context = typeof context;
const isFile = (value: unknown): value is File => typeof value === "object" && value !== null && "id" in value;

function sourceFor(snapshot: { readonly knownActions: readonly string[]; readonly facts: readonly { readonly permission: string; readonly effect: "grant" | "deny" }[] }): Source<Context> {
  return {
    contribution: "permissions",
    recognitionDomains: ["catalog"],
    resolve: (query) => ({
      status: "complete",
      binding: {
        subjectId: query.context.userId,
        partitionKey: query.context.tenantId,
        action: query.action,
        scope: { tenant: query.context.tenantId },
      },
      contribution: "permissions",
      recognitionDomains: ["catalog"],
      snapshot,
      assurance: { consistency: "current", dataAsOf: 1_000 },
    }),
  };
}
type Observation =
  | { readonly status: "match" }
  | { readonly status: "no-match" }
  | { readonly status: "deny" }
  | { readonly status: "grant-unavailable"; readonly code: string }
  | { readonly status: "unavailable"; readonly code: string };
type ObservationQuery = { readonly action: "files.edit"; readonly context: Context; readonly resource: File };
function create(
  source: Source<Context>,
  observe: (query: ObservationQuery) => Observation | PromiseLike<Observation>,
  guards: readonly Guard<Context>[] = [],
  clock: () => number = () => 1_000,
) {
  const plan = accept(source, requirements);
  const rule = forAction<Context>().action("files.edit", isFile).observe(observe);
  return createAuthorizer({
    policy,
    bindContext: (value: Context) => ({ subjectId: value.userId, partitionKey: value.tenantId, scope: { tenant: value.tenantId } }),
    actions: { "files.edit": { source: plan, recognitionRequirements: ["catalog"], guards, grant: rule } },
    clock,
  });
}

describe("exact-action joint grant observations", () => {
  it("runs one final host observation and uses its confirmed grant", async () => {
    let owner = "owner-a";
    let frozen = false;
    let observations = 0;
    const authorize = create(sourceFor({ knownActions: ["files.edit"], facts: [] }), ({ context: current, resource }) => {
      observations += 1;
      return owner === current.userId && !frozen && resource.id === "file-1" ? { status: "match" as const } : { status: "no-match" as const };
    });
    const result = await authorize.forContext(context).decide("files.edit", { id: "file-1" });
    expect(result).toMatchObject({ outcome: "allow", code: "granted" });
    expect(observations).toBe(1);
    owner = "owner-b";
    const formerOwner = await authorize.forContext(context).decide("files.edit", { id: "file-1" });
    expect(formerOwner).toMatchObject({ outcome: "deny", code: "no-applicable-grant" });
    expect(observations).toBe(2);
  });

  it("runs the joint observation once after guards and required evidence", async () => {
    const order: string[] = [];
    const base = sourceFor({ knownActions: ["files.edit"], facts: [] });
    const source: Source<Context> = {
      ...base,
      resolve: async (query) => {
        order.push("evidence");
        return base.resolve(query);
      },
    };
    const guard: Guard<Context> = () => {
      order.push("guard");
      return { status: "pass" };
    };
    let observations = 0;
    const authorize = create(source, async () => {
      observations += 1;
      order.push("joint-observation");
      return { status: "match" };
    }, [guard]);
    await expect(authorize.forContext(context).decide("files.edit", { id: "file-1" }))
      .resolves.toMatchObject({ outcome: "allow" });
    expect(order).toEqual(["guard", "evidence", "guard", "joint-observation"]);
    expect(observations).toBe(1);
  });

  it("rejects an owner from stale acquisition data when the final observation sees a transfer", async () => {
    let owner = "owner-a";
    const base = sourceFor({ knownActions: ["files.edit"], facts: [] });
    const transferDuringEvidence: Source<Context> = {
      ...base,
      resolve: async (query) => {
        owner = "owner-b";
        return base.resolve(query);
      },
    };
    let observations = 0;
    const authorize = create(transferDuringEvidence, ({ context: current }) => {
      observations += 1;
      return owner === current.userId ? { status: "match" as const } : { status: "no-match" as const };
    });
    await expect(authorize.forContext(context).decide("files.edit", { id: "file-1" }))
      .resolves.toMatchObject({ outcome: "deny", code: "no-applicable-grant" });
    const newOwner = await authorize.forContext({ ...context, userId: "owner-b" }).decide("files.edit", { id: "file-1" });
    expect(newOwner).toMatchObject({ outcome: "allow", code: "granted" });
    expect(observations).toBe(2);
  });

  it("rejects a shared freeze in the same host observation", async () => {
    let frozen = true;
    let observations = 0;
    const authorize = create(sourceFor({ knownActions: ["files.edit"], facts: [] }), ({ context: current }) => {
      observations += 1;
      return frozen && current.userId === "owner-a" ? { status: "deny" as const } : { status: "match" as const };
    });
    await expect(authorize.forContext(context).decide("files.edit", { id: "file-1" }))
      .resolves.toEqual({ outcome: "deny", code: "condition-denied" });
    frozen = false;
    await expect(authorize.forContext(context).decide("files.edit", { id: "file-1" }))
      .resolves.toMatchObject({ outcome: "allow", code: "granted" });
    expect(observations).toBe(2);
  });

  it("rejects mismatched registry keys and malformed callback outcomes", async () => {
    const plan = accept(sourceFor({ knownActions: ["files.edit"], facts: [] }), requirements);
    const rule = forAction<Context>().action("files.edit", isFile).observe(() => ({ status: "match" as const }));
    expect(() => createAuthorizer({
      policy,
      bindContext: (value: Context) => ({ subjectId: value.userId, partitionKey: value.tenantId, scope: { tenant: value.tenantId } }),
      actions: { "files.delete": { source: plan, recognitionRequirements: ["catalog"], grant: rule } },
    } as never)).toThrow(AuthorizationFault);
    expect(() => createAuthorizer({
      policy,
      bindContext: (value: Context) => ({ subjectId: value.userId, partitionKey: value.tenantId, scope: { tenant: value.tenantId } }),
      actions: { "files.edit": { source: plan, recognitionRequirements: ["catalog"], grant: undefined } },
    } as never)).toThrow(AuthorizationFault);
    const malformed = create(sourceFor({ knownActions: ["files.edit"], facts: [] }), () => ({ status: "pass" } as unknown as Observation));
    await expect(malformed.forContext(context).decide("files.edit", { id: "file-1" })).rejects.toBeInstanceOf(AuthorizationFault);
  });

  it("keeps explicit denials authoritative without invoking the observation", async () => {
    let observations = 0;
    const authorize = create(sourceFor({
      knownActions: ["files.edit"], facts: [{ permission: "files.edit", effect: "deny" }],
    }), () => { observations += 1; return { status: "match" as const }; });
    await expect(authorize.forContext(context).decide("files.edit", { id: "file-1" }))
      .resolves.toEqual({ outcome: "deny", code: "explicit-deny" });
    expect(observations).toBe(0);
  });

  it("does not allow a failed shared restriction or unavailable required evidence", async () => {
    let observations = 0;
    const blocked = create(sourceFor({ knownActions: ["files.edit"], facts: [] }), () => {
      observations += 1;
      return { status: "deny" as const };
    });
    await expect(blocked.forContext(context).decide("files.edit", { id: "file-1" }))
      .resolves.toMatchObject({ outcome: "deny", code: "condition-denied" });
    const unavailableSource: Source<Context> = {
      contribution: "permissions", recognitionDomains: ["catalog"], resolve: () => ({ status: "unavailable", code: "offline" }),
    };
    const unavailable = create(unavailableSource, () => { observations += 1; return { status: "match" as const }; });
    await expect(unavailable.forContext(context).decide("files.edit", { id: "file-1" }))
      .resolves.toEqual({ outcome: "indeterminate", code: "evidence-unavailable" });
    expect(observations).toBe(1);
  });

  it("preserves an independent grant only when the joint observation confirms shared restrictions", async () => {
    const independent = sourceFor({ knownActions: ["files.edit"], facts: [{ permission: "files.edit", effect: "grant" }] });
    const optionalUnavailable = create(independent, () => ({ status: "grant-unavailable", code: "owner-read-offline" }));
    await expect(optionalUnavailable.forContext(context).decide("files.edit", { id: "file-1" }))
      .resolves.toMatchObject({ outcome: "allow", code: "granted" });
    const restrictionUnavailable = create(independent, () => ({ status: "unavailable", code: "freeze-read-offline" }));
    await expect(restrictionUnavailable.forContext(context).decide("files.edit", { id: "file-1" }))
      .resolves.toEqual({ outcome: "indeterminate", code: "condition-unavailable" });
    const noIndependentGrant = create(sourceFor({ knownActions: ["files.edit"], facts: [] }), () => ({
      status: "grant-unavailable", code: "owner-read-offline",
    }));
    await expect(noIndependentGrant.forContext(context).decide("files.edit", { id: "file-1" }))
      .resolves.toEqual({ outcome: "indeterminate", code: "grant-unavailable" });
  });

  it("rechecks the original receipt age and cancellation after the final observation", async () => {
    let now = 1_000;
    let observations = 0;
    const expiring = createAuthorizer({
      policy, bindContext: (value: Context) => ({ subjectId: value.userId, partitionKey: value.tenantId, scope: { tenant: value.tenantId } }),
      actions: {
        "files.edit": {
          source: accept(sourceFor({ knownActions: ["files.edit"], facts: [] }), { consistency: "current", maxAgeMs: 0 }),
          recognitionRequirements: ["catalog"],
          grant: forAction<Context>().action("files.edit", isFile).observe(async () => {
            observations += 1;
            now = 1_001;
            return { status: "match" };
          }),
        },
      }, clock: () => now,
    });
    await expect(expiring.forContext(context).decide("files.edit", { id: "file-1" }))
      .resolves.toEqual({ outcome: "indeterminate", code: "assurance-unmet" });
    let guardTime = 1_000;
    const retainedGuard = () => ({ status: "pass" as const, validUntil: 1_001 });
    const guardExpiry = create(sourceFor({ knownActions: ["files.edit"], facts: [] }), () => {
      guardTime = 1_001;
      return { status: "match" };
    }, [retainedGuard], () => guardTime);
    await expect(guardExpiry.forContext(context).decide("files.edit", { id: "file-1" }))
      .resolves.toEqual({ outcome: "indeterminate", code: "guard-expired" });
    let aborted = false;
    const cancellation = create(sourceFor({ knownActions: ["files.edit"], facts: [] }), () => {
      aborted = true;
      return { status: "match" };
    });
    const signal = { get aborted() { return aborted; } };
    await expect(cancellation.forContext(context, { signal }).decide("files.edit", { id: "file-1" }))
      .resolves.toEqual({ outcome: "indeterminate", code: "cancelled" });
    expect(observations).toBe(1);
  });

  it("charges a candidate against the exact combined fact budget", async () => {
    const makeFacts = (count: number) => Array.from({ length: count }, () => ({ permission: "other.action", effect: "grant" as const }));
    const exact = create(sourceFor({ knownActions: ["files.edit"], facts: makeFacts(9_999) }), () => ({ status: "match" }));
    await expect(exact.forContext(context).decide("files.edit", { id: "file-1" }))
      .resolves.toMatchObject({ outcome: "allow", code: "granted" });
    const over = create(sourceFor({ knownActions: ["files.edit"], facts: makeFacts(10_000) }), () => ({ status: "match" }));
    await expect(over.forContext(context).decide("files.edit", { id: "file-1" }))
      .resolves.toEqual({ outcome: "indeterminate", code: "grant-unavailable" });
  });
});
