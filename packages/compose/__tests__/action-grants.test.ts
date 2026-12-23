import { describe, expect, it } from "bun:test";
import {
  accept,
  all,
  AuthorizationFault,
  createAuthorizer,
  forAction,
  type ActionGrantConfirmation,
  type ActionGrantObservation,
  type ActionGrantQuery,
  type EvidencePlan,
  type Source,
} from "@mizan/compose";

const context = { userId: "owner-a", tenantId: "tenant-a" };
const policy = { riskLevels: ["low"] } as const;
const requirements = { consistency: "current", maxAgeMs: 1_000 } as const;
type File = { readonly id: string };
type Context = typeof context;
const isFile = (value: unknown): value is File => typeof value === "object" && value !== null && "id" in value;

function sourceFor(
  snapshot: { readonly knownActions: readonly string[]; readonly facts: readonly { readonly permission: string; readonly effect: "grant" | "deny"; readonly scope?: Readonly<Record<string, string>>; readonly startsAt?: number }[] },
  contribution = "permissions",
  dataAsOf = 1_000,
): Source<Context> {
  return {
    contribution,
    recognitionDomains: ["catalog"],
    resolve: (query) => ({
      status: "complete",
      binding: {
        subjectId: query.context.userId,
        partitionKey: query.context.tenantId,
        action: query.action,
        scope: { tenant: query.context.tenantId },
      },
      contribution,
      recognitionDomains: ["catalog"],
      snapshot,
      assurance: { consistency: "current", dataAsOf },
    }),
  };
}
type Observation = ActionGrantObservation<Context, "files.edit", File>;
type ObservationQuery = ActionGrantQuery<Context, "files.edit", File>;
function confirmed(status: "match" | "no-match" = "match", result: ActionGrantConfirmation = { status: "confirmed" }): Observation {
  return { status, confirmCurrent: () => result };
}
function create(
  source: Source<Context>,
  observe: (query: ObservationQuery) => Observation | PromiseLike<Observation>,
  clock: () => number = () => 1_000,
) {
  return createWithPlan(accept(source, requirements), observe, clock);
}

function createWithPlan(
  plan: EvidencePlan<Context>,
  observe: (query: ObservationQuery) => Observation | PromiseLike<Observation>,
  clock: () => number = () => 1_000,
) {
  const rule = forAction<Context>().action("files.edit", isFile).observe(observe);
  return createAuthorizer({
    policy,
    bindContext: (value: Context) => ({ subjectId: value.userId, partitionKey: value.tenantId, scope: { tenant: value.tenantId } }),
    actions: { "files.edit": { source: plan, recognitionRequirements: ["catalog"], grant: rule } },
    clock,
  });
}

function budgetPlan(...sources: readonly Source<Context>[]): EvidencePlan<Context> {
  // Exercise the authorizer's budget, not the separate validation in plan combinators.
  return {
    contributions: sources.map((source) => source.contribution),
    recognitionDomains: ["catalog"],
    resolve: async (query) => ({
      status: "complete",
      selected: await Promise.all(sources.map(async (source) => {
        const evidence = await source.resolve(query);
        if (evidence.status !== "complete") throw new Error("Budget fixture requires complete evidence");
        return { evidence, requirements };
      })),
    }),
  };
}

describe("exact-action joint grant observations", () => {
  it("runs one final host observation and uses its confirmed grant", async () => {
    let owner = "owner-a";
    let frozen = false;
    let observations = 0;
    const authorize = create(sourceFor({ knownActions: ["files.edit"], facts: [] }), ({ context: current, resource }) => {
      observations += 1;
      return owner === current.userId && !frozen && resource.id === "file-1" ? confirmed("match") : confirmed("no-match");
    });
    const result = await authorize.forContext(context).decide("files.edit", { id: "file-1" });
    expect(result).toMatchObject({ outcome: "allow", code: "granted" });
    expect(observations).toBe(1);
    owner = "owner-b";
    const formerOwner = await authorize.forContext(context).decide("files.edit", { id: "file-1" });
    expect(formerOwner).toMatchObject({ outcome: "deny", code: "no-applicable-grant" });
    expect(observations).toBe(2);
  });

  it("grants only to the current owner who manages the file's own team", async () => {
    const fileState = { ownerId: "owner-a", creatorId: "creator-c", teamId: "team-a" };
    const managedTeams = new Map([
      ["owner-a", "team-b"],
      ["creator-c", "team-a"],
    ]);
    let observations = 0;
    const authorize = create(sourceFor({ knownActions: ["files.edit"], facts: [] }), ({ context: actor, resource }) => {
      observations += 1;
      const ownsFile = resource.id === "file-1" && fileState.ownerId === actor.userId;
      const managesFileTeam = managedTeams.get(actor.userId) === fileState.teamId;
      return confirmed(ownsFile && managesFileTeam ? "match" : "no-match");
    });
    const file = { id: "file-1" };

    await expect(authorize.forContext(context).decide("files.edit", file))
      .resolves.toMatchObject({ outcome: "deny", code: "no-applicable-grant" });
    await expect(authorize.forContext({ ...context, userId: fileState.creatorId }).decide("files.edit", file))
      .resolves.toMatchObject({ outcome: "deny", code: "no-applicable-grant" });

    managedTeams.set(context.userId, fileState.teamId);
    await expect(authorize.forContext(context).decide("files.edit", file))
      .resolves.toMatchObject({ outcome: "allow", code: "granted" });
    expect(observations).toBe(3);
  });

  it("binds confirmation to this frozen request, resource, and selected receipt", async () => {
    const resource = { id: "file-1" };
    let confirmations = 0;
    let previousIdentity: object | undefined;
    const authorize = create(sourceFor({ knownActions: ["files.edit"], facts: [] }), ({ confirmation, resource: observedResource }) => ({
      status: "match",
      confirmCurrent: (binding) => {
        confirmations += 1;
        expect(Object.isFrozen(binding)).toBe(true);
        expect(binding).toBe(confirmation);
        expect(binding.request.action).toBe("files.edit");
        expect(binding.resource).toBe(observedResource);
        expect(Object.isFrozen(observedResource)).toBe(true);
        expect((observedResource as File).id).toBe(resource.id);
        expect(binding.receipts.length).toBe(1);
        expect(binding.receipts[0]?.contribution).toBe("permissions");
        expect(Object.isFrozen(binding.receipts[0]?.identity)).toBe(true);
        if (previousIdentity) expect(binding.receipts[0]?.identity !== previousIdentity).toBe(true);
        previousIdentity = binding.receipts[0]?.identity;
        return { status: "confirmed" };
      },
    }));
    await expect(authorize.forContext(context).decide("files.edit", resource)).resolves.toMatchObject({ outcome: "allow" });
    await expect(authorize.forContext(context).decide("files.edit", resource)).resolves.toMatchObject({ outcome: "allow" });
    expect(confirmations).toBe(2);
  });

  it("freezes a bounded resource copy before evidence can yield", async () => {
    const resource = { id: "file-1" };
    const base = sourceFor({ knownActions: ["files.edit"], facts: [] });
    const source: Source<Context> = {
      ...base,
      resolve: (query) => {
        resource.id = "file-2";
        return base.resolve(query);
      },
    };
    let observedId = "";
    const authorize = create(source, ({ resource: observedResource }) => {
      observedId = observedResource.id;
      return confirmed("match");
    });
    await expect(authorize.forContext(context).decide("files.edit", resource)).resolves.toMatchObject({ outcome: "allow" });
    expect(resource.id).toBe("file-2");
    expect(observedId).toBe("file-1");
  });

  it("runs the joint observation after evidence, with no separate guard await", async () => {
    const order: string[] = [];
    const base = sourceFor({ knownActions: ["files.edit"], facts: [] });
    const source: Source<Context> = {
      ...base,
      resolve: async (query) => {
        order.push("evidence");
        return base.resolve(query);
      },
    };
    let observations = 0;
    let confirmations = 0;
    const authorize = create(source, async () => {
      observations += 1;
      order.push("observe");
      return {
        status: "match",
        confirmCurrent: () => {
          confirmations += 1;
          order.push("confirm");
          return { status: "confirmed" };
        },
      };
    });
    await expect(authorize.forContext(context).decide("files.edit", { id: "file-1" }))
      .resolves.toMatchObject({ outcome: "allow" });
    expect(order).toEqual(["evidence", "observe", "confirm"]);
    expect(observations).toBe(1);
    expect(confirmations).toBe(1);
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
      return owner === current.userId ? confirmed("match") : confirmed("no-match");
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
      return frozen && current.userId === "owner-a" ? { status: "deny" } : confirmed("match");
    });
    await expect(authorize.forContext(context).decide("files.edit", { id: "file-1" }))
      .resolves.toEqual({ outcome: "deny", code: "condition-denied" });
    frozen = false;
    await expect(authorize.forContext(context).decide("files.edit", { id: "file-1" }))
      .resolves.toMatchObject({ outcome: "allow", code: "granted" });
    expect(observations).toBe(2);
  });

  it("honors a retained denial that activates while the observation is pending", async () => {
    let now = 1_000;
    let markStarted!: () => void;
    let completeObservation!: (value: Observation) => void;
    const started = new Promise<void>((resolve) => { markStarted = resolve; });
    const observation = new Promise<Observation>((resolve) => { completeObservation = resolve; });
    const authorize = create(sourceFor({
      knownActions: ["files.edit"],
      facts: [{ permission: "files.edit", effect: "deny", startsAt: 1_001 }],
    }), () => {
      markStarted();
      return observation;
    }, () => now);

    const decision = authorize.forContext(context).decide("files.edit", { id: "file-1" });
    await Promise.race([started, decision.then(() => { throw new Error("Decision completed before observation"); })]);
    now = 1_001;
    completeObservation(confirmed("match"));
    await expect(decision).resolves.toEqual({ outcome: "deny", code: "explicit-deny" });
  });

  it("re-evaluates retained denials at the latest time after confirmation", async () => {
    let now = 1_000;
    const order: string[] = [];
    const authorize = create(sourceFor({
      knownActions: ["files.edit"],
      facts: [{ permission: "files.edit", effect: "deny", startsAt: 1_001 }],
    }), () => {
      order.push("observe");
      return {
        status: "match",
        confirmCurrent: () => {
          order.push("confirm");
          now = 1_001;
          return { status: "confirmed" };
        },
      };
    }, () => now);
    await expect(authorize.forContext(context).decide("files.edit", { id: "file-1" }))
      .resolves.toEqual({ outcome: "deny", code: "explicit-deny" });
    expect(order).toEqual(["observe", "confirm"]);
  });

  it("rejects mismatched registry keys and malformed callback outcomes", async () => {
    const plan = accept(sourceFor({ knownActions: ["files.edit"], facts: [] }), requirements);
    const rule = forAction<Context>().action("files.edit", isFile).observe(() => confirmed("match"));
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
    const missingConfirmation = create(sourceFor({ knownActions: ["files.edit"], facts: [] }), () => ({ status: "match" } as unknown as Observation));
    await expect(missingConfirmation.forContext(context).decide("files.edit", { id: "file-1" })).rejects.toBeInstanceOf(AuthorizationFault);
    const asyncConfirmation = create(sourceFor({ knownActions: ["files.edit"], facts: [] }), () => ({
      status: "match", confirmCurrent: async () => ({ status: "confirmed" }),
    } as unknown as Observation));
    await expect(asyncConfirmation.forContext(context).decide("files.edit", { id: "file-1" })).rejects.toBeInstanceOf(AuthorizationFault);
  });

  it("rejects standalone and inherited guards on grant actions", () => {
    const plan = accept(sourceFor({ knownActions: ["files.edit"], facts: [] }), requirements);
    const rule = forAction<Context>().action("files.edit", isFile).observe(() => confirmed("match"));
    const bindContext = (value: Context) => ({ subjectId: value.userId, partitionKey: value.tenantId, scope: { tenant: value.tenantId } });
    const standalone = {
      policy, bindContext,
      actions: { "files.edit": { source: plan, recognitionRequirements: ["catalog"], guards: [() => ({ status: "pass" as const })], grant: rule } },
    };
    expect(() => createAuthorizer(standalone as never)).toThrow(AuthorizationFault);
    const inherited = {
      policy, bindContext,
      actions: { "files.edit": { source: plan, recognitionRequirements: ["catalog"], grant: rule } },
      routes: { "files.*": { source: plan, recognitionRequirements: ["catalog"], guards: [() => ({ status: "pass" as const })] } },
    };
    expect(() => createAuthorizer(inherited as never)).toThrow(AuthorizationFault);
    const inheritedWithExplicitEmpty = {
      policy, bindContext,
      actions: { "files.edit": { source: plan, recognitionRequirements: ["catalog"], guards: [], grant: rule } },
      routes: { "files.*": { source: plan, recognitionRequirements: ["catalog"], guards: [() => ({ status: "pass" as const })] } },
    };
    expect(() => createAuthorizer(inheritedWithExplicitEmpty as never))
      .toThrow("Exact-action grant rules cannot inherit standalone guards");
  });

  for (const order of ["condition only", "empty guards first", "empty guards last"] as const) {
    it(`explains a grant action's overlap with a resource condition (${order})`, () => {
      const plan = accept(sourceFor({ knownActions: ["files.edit"], facts: [] }), requirements);
      const grant = forAction<Context>().action("files.edit", isFile).observe(() => confirmed("match"));
      const route = { source: plan, recognitionRequirements: ["catalog"] };
      const emptyGuards = order === "condition only" ? {} : { guards: [] };
      const fallback = { ...route, ...emptyGuards };
      const conditional = { ...fallback, condition: { validate: isFile, test: () => ({ status: "pass" as const }) } };
      const routes = order === "empty guards last" ? { "files.*": conditional, "*": fallback }
        : { "*": fallback, "files.*": conditional };

      expect(() => createAuthorizer({
        policy,
        bindContext: (value: Context) => ({ subjectId: value.userId, partitionKey: value.tenantId, scope: { tenant: value.tenantId } }),
        actions: { "files.edit": { ...route, grant } },
        routes,
      })).toThrow("Exact-action grant rules cannot overlap a route with a resource condition");
    });
  }

  it("keeps explicit denials authoritative without invoking the observation", async () => {
    let observations = 0;
    const authorize = create(sourceFor({
      knownActions: ["files.edit"], facts: [{ permission: "files.edit", effect: "deny" }],
    }), () => { observations += 1; return confirmed("match"); });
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
    const unavailable = create(unavailableSource, () => { observations += 1; return confirmed("match"); });
    await expect(unavailable.forContext(context).decide("files.edit", { id: "file-1" }))
      .resolves.toEqual({ outcome: "indeterminate", code: "evidence-unavailable" });
    expect(observations).toBe(1);
  });

  it("preserves an independent grant when the confirmed owner rule does not match", async () => {
    const independent = sourceFor({
      knownActions: ["files.edit"],
      facts: [{ permission: "files.edit", effect: "grant" }],
    });
    const authorize = create(independent, () => confirmed("no-match"));
    await expect(authorize.forContext(context).decide("files.edit", { id: "file-1" }))
      .resolves.toMatchObject({ outcome: "allow", code: "granted" });
  });

  it("does not preserve an independent grant when synchronous confirmation loses shared state", async () => {
    const independent = sourceFor({ knownActions: ["files.edit"], facts: [{ permission: "files.edit", effect: "grant" }] });
    const lostConfirmation = create(independent, () => ({
      status: "no-match",
      confirmCurrent: () => ({ status: "shared-unavailable", code: "freeze-version-changed" }),
    } as unknown as Observation));
    await expect(lostConfirmation.forContext(context).decide("files.edit", { id: "file-1" }))
      .resolves.toEqual({ outcome: "indeterminate", code: "condition-unavailable" });
  });

  it("preserves an independent grant only when the joint observation confirms shared restrictions", async () => {
    const independent = sourceFor({ knownActions: ["files.edit"], facts: [{ permission: "files.edit", effect: "grant" }] });
    const optionalUnavailable = create(independent, () => ({
      status: "grant-unavailable", code: "owner-read-offline", confirmCurrent: () => ({ status: "confirmed" }),
    }));
    await expect(optionalUnavailable.forContext(context).decide("files.edit", { id: "file-1" }))
      .resolves.toMatchObject({ outcome: "allow", code: "granted" });
    const restrictionUnavailable = create(independent, () => ({ status: "unavailable", code: "freeze-read-offline" }));
    await expect(restrictionUnavailable.forContext(context).decide("files.edit", { id: "file-1" }))
      .resolves.toEqual({ outcome: "indeterminate", code: "condition-unavailable" });
    const optionalConfirmationUnavailable = create(independent, () => confirmed("match", {
      status: "grant-unavailable", code: "owner-confirmation-offline",
    }));
    await expect(optionalConfirmationUnavailable.forContext(context).decide("files.edit", { id: "file-1" }))
      .resolves.toMatchObject({ outcome: "allow", code: "granted" });
    const requiredEvidenceUnavailable = create(independent, () => confirmed("match", {
      status: "evidence-unavailable", code: "denial-evidence-offline",
    }));
    await expect(requiredEvidenceUnavailable.forContext(context).decide("files.edit", { id: "file-1" }))
      .resolves.toEqual({ outcome: "indeterminate", code: "evidence-unavailable" });
    const noIndependentGrant = create(sourceFor({ knownActions: ["files.edit"], facts: [] }), () => ({
      status: "grant-unavailable", code: "owner-read-offline", confirmCurrent: () => ({ status: "confirmed" }),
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
            return confirmed("match");
          }),
        },
      }, clock: () => now,
    });
    await expect(expiring.forContext(context).decide("files.edit", { id: "file-1" }))
      .resolves.toEqual({ outcome: "indeterminate", code: "assurance-unmet" });
    let aborted = false;
    const cancellation = create(sourceFor({ knownActions: ["files.edit"], facts: [] }), () => {
      aborted = true;
      return confirmed("match");
    });
    const signal = { get aborted() { return aborted; } };
    await expect(cancellation.forContext(context, { signal }).decide("files.edit", { id: "file-1" }))
      .resolves.toEqual({ outcome: "indeterminate", code: "cancelled" });
    expect(observations).toBe(1);
  });

  it("retains each receipt's original age limit through confirmation", async () => {
    let now = 1_000;
    let confirmations = 0;
    const plan = all({
      permissions: accept(sourceFor({ knownActions: ["files.edit"], facts: [] }, "permissions", 990), {
        consistency: "current", maxAgeMs: 10,
      }),
      restrictions: accept(sourceFor({ knownActions: ["files.edit"], facts: [] }, "restrictions", 950), {
        consistency: "current", maxAgeMs: 100,
      }),
    });
    const authorize = createAuthorizer({
      policy,
      bindContext: (value: Context) => ({ subjectId: value.userId, partitionKey: value.tenantId, scope: { tenant: value.tenantId } }),
      actions: {
        "files.edit": {
          source: plan,
          recognitionRequirements: ["catalog"],
          grant: forAction<Context>().action("files.edit", isFile).observe(() => ({
            status: "match",
            confirmCurrent: () => {
              confirmations += 1;
              now = 1_001;
              return { status: "confirmed" };
            },
          })),
        },
      },
      clock: () => now,
    });
    await expect(authorize.forContext(context).decide("files.edit", { id: "file-1" }))
      .resolves.toEqual({ outcome: "indeterminate", code: "assurance-unmet" });
    expect(confirmations).toBe(1);
  });

  for (const extraDimension of [0, 1] as const) {
    it(`charges the grant candidate at ${extraDimension === 0 ? "exact entry-budget fit" : "one entry over budget"}`, async () => {
      const scopeOf = (length: number) => Object.fromEntries(Array.from({ length }, (_, dimension) => [`d${dimension}`, "x"]));
      const fullScope = scopeOf(1_000);
      // 100 array entries, 300 fact fields, and one known action leave 99,594 scope entries at exact fit.
      const remainingScope = scopeOf(594 + extraDimension);
      const facts = Array.from({ length: 100 }, (_, index) => ({
        permission: "other.action",
        effect: "grant" as const,
        scope: index < 99 ? fullScope : remainingScope,
      }));
      let observations = 0;
      const authorization = createWithPlan(budgetPlan(sourceFor({ knownActions: ["files.edit"], facts })), () => {
        observations += 1;
        return confirmed("match");
      });
      const decision = await authorization.forContext(context).decide("files.edit", { id: "file-1" });
      if (extraDimension === 0) {
        expect(decision).toMatchObject({ outcome: "allow", code: "granted" });
      } else {
        expect(decision).toEqual({ outcome: "indeterminate", code: "grant-unavailable" });
      }
      expect(observations).toBe(1);
    });
  }

  it("charges only the candidate against exact text-budget fit and one-over", async () => {
    const textSource = (extraCharacter: 0 | 1) => sourceFor({
      knownActions: ["files.edit"],
      facts: [{ permission: "x".repeat(999_919 + extraCharacter), effect: "grant" }],
    });
    let exactObservations = 0;
    const exact = create(textSource(0), () => { exactObservations += 1; return confirmed("match"); });
    await expect(exact.forContext(context).decide("files.edit", { id: "file-1" }))
      .resolves.toMatchObject({ outcome: "allow", code: "granted" });
    await expect(exact.forContext(context).decide("files.edit", { id: "file-1" }))
      .resolves.toMatchObject({ outcome: "allow", code: "granted" });
    expect(exactObservations).toBe(2);
    let overObservations = 0;
    const over = create(textSource(1), () => { overObservations += 1; return confirmed("match"); });
    await expect(over.forContext(context).decide("files.edit", { id: "file-1" }))
      .resolves.toEqual({ outcome: "indeterminate", code: "grant-unavailable" });
    expect(overObservations).toBe(1);
  });

  it("charges a candidate against the exact combined fact budget across receipts", async () => {
    const makeFacts = (count: number) => Array.from({ length: count }, () => ({ permission: "other.action", effect: "grant" as const }));
    const aggregate = (count: number, observe: () => Observation) => {
      const permissions = Math.floor(count / 2);
      return createWithPlan(budgetPlan(
        sourceFor({ knownActions: ["files.edit"], facts: makeFacts(permissions) }, "permissions"),
        sourceFor({ knownActions: ["files.edit"], facts: makeFacts(count - permissions) }, "restrictions"),
      ), observe);
    };
    let exactObservations = 0;
    const exact = aggregate(9_999, () => { exactObservations += 1; return confirmed("match"); });
    await expect(exact.forContext(context).decide("files.edit", { id: "file-1" }))
      .resolves.toMatchObject({ outcome: "allow", code: "granted" });
    expect(exactObservations).toBe(1);
    let overObservations = 0;
    const over = aggregate(10_000, () => { overObservations += 1; return confirmed("match"); });
    await expect(over.forContext(context).decide("files.edit", { id: "file-1" }))
      .resolves.toEqual({ outcome: "indeterminate", code: "grant-unavailable" });
    expect(overObservations).toBe(1);
  });
});
