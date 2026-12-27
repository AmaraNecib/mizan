import { describe, expect, it } from "bun:test";
import { AuthorizationFault } from "@mizan/core";
import { createAuthorizer, accept } from "../../compose/src/index.ts";
import { MemoryAdapter, type MemoryAdapterConfig, type MemoryRoleAssignment } from "../src/index.ts";
import type { RoleDefinition } from "@mizan/core/normalization";

const now = Date.parse("2026-01-15T12:00:00Z");
const policy = { riskLevels: ["low", "high"] as const };
const acceptance = { consistency: "current" as const, maxAgeMs: 5_000 };

function setup(adapter: MemoryAdapter) {
  return createAuthorizer({
    bindContext: (context: { principalId: string; partitionKey?: string; scope?: Record<string, string> }) => ({
      subjectId: context.principalId,
      partitionKey: context.partitionKey ?? "test",
      scope: context.scope ?? {},
    }),
    policy,
    clock: () => now,
    actions: {
      "records:read": {
        source: accept(adapter.source, acceptance),
        recognitionRequirements: [],
      },
    },
  });
}

function hiddenRecord(entries: readonly (readonly [string, unknown])[]): Record<string, unknown> {
  const record: Record<string, unknown> = {};
  for (const [key, value] of entries) {
    Object.defineProperty(record, key, { value, enumerable: false, writable: true, configurable: true });
  }
  return record;
}

function protoScope(value: string): Record<string, string> {
  const scope: Record<string, string> = {};
  Object.defineProperty(scope, "__proto__", { value, enumerable: true, writable: true, configurable: true });
  return scope;
}

function hiddenArray<Value>(...values: Value[]): Value[] {
  const result = new Array<Value>(values.length);
  for (let index = 0; index < values.length; index += 1) {
    Object.defineProperty(result, String(index), { value: values[index], enumerable: false, writable: true, configurable: true });
  }
  return result;
}

describe("MemoryAdapter through the new authorizer", () => {
  it("rejects unsupported config keys instead of silently dropping facts", () => {
    const config = {
      partitionKey: "test",
      directFact: [{ principalId: "alice", fact: { permission: "records:read", effect: "grant" } }],
    };
    expect(() => new MemoryAdapter(config)).toThrow("Unsupported memory config field: directFact");
  });

  it("isolates the same principal across fixed adapter partitions", async () => {
    const grantMemory = new MemoryAdapter({
      partitionKey: "partition-a",
      directFacts: [{ principalId: "alice", fact: { permission: "records:read", effect: "grant" } }],
    });
    const denyMemory = new MemoryAdapter({
      partitionKey: "partition-b",
      directFacts: [{ principalId: "alice", fact: { permission: "records:read", effect: "deny" } }],
    });
    const grantAuthorizer = setup(grantMemory);
    const denyAuthorizer = setup(denyMemory);

    const matchingGrant = await grantAuthorizer.forContext({ principalId: "alice", partitionKey: "partition-a" }).can("records:read");
    const mismatchedGrant = await grantAuthorizer.forContext({ principalId: "alice", partitionKey: "partition-b" }).can("records:read");
    const matchingDenial = await denyAuthorizer.forContext({ principalId: "alice", partitionKey: "partition-b" }).can("records:read");
    const mismatchedOutcome = await grantMemory.source.resolve({
      subjectId: "alice",
      partitionKey: "partition-b",
      action: "records:read",
      scope: {},
      context: { principalId: "alice" },
      startedAt: now,
    });

    expect(matchingGrant).toBe(true);
    expect(matchingDenial).toBe(false);
    expect(mismatchedGrant).toBe(false);
    expect(mismatchedOutcome.status).toBe("unavailable");
    expect(mismatchedOutcome).not.toHaveProperty("snapshot");
  });

  it("requires a non-empty fixed partition key", () => {
    expect(() => new MemoryAdapter({} as unknown as MemoryAdapterConfig)).toThrow("Memory partitionKey must be a non-empty string");
    expect(() => new MemoryAdapter({ partitionKey: "" })).toThrow("Memory partitionKey must be a non-empty string");
    expect(() => new MemoryAdapter({ partitionKey: 1 } as unknown as MemoryAdapterConfig)).toThrow("Memory partitionKey must be a non-empty string");
  });

  it("accepts non-enumerable config fields and array entries", async () => {
    const config = hiddenRecord([
      ["partitionKey", "test"],
      ["roleDefinitions", hiddenArray({ name: "reader", permissions: [{ permission: "records:read", effect: "grant" as const }] })],
      ["roleAssignments", hiddenArray({ principalId: "alice", roleName: "reader" })],
      ["directFacts", hiddenArray(hiddenRecord([
        ["principalId", "bob"],
        ["fact", { permission: "records:read", effect: "grant" as const }],
      ]))],
    ]);
    const memory = new MemoryAdapter(config as unknown as MemoryAdapterConfig);
    const auth = setup(memory);
    await expect(auth.forContext({ principalId: "alice" }).can("records:read")).resolves.toBe(true);
    await expect(auth.forContext({ principalId: "bob" }).can("records:read")).resolves.toBe(true);
  });

  it("rejects an accessor-backed partition key without invoking its getter", () => {
    let reads = 0;
    const config = Object.defineProperty({}, "partitionKey", {
      get() {
        reads += 1;
        return [];
      },
      enumerable: true,
    });
    let threw = false;
    try {
      new MemoryAdapter(config as unknown as MemoryAdapterConfig);
    } catch {
      threw = true;
    }
    expect({ threw, reads }).toEqual({ threw: true, reads: 0 });
  });

  it("rejects an accessor-backed config array entry without invoking its getter", () => {
    let reads = 0;
    const definitions: unknown[] = [];
    Object.defineProperty(definitions, "0", {
      get() {
        reads += 1;
        return { name: "reader", permissions: [] };
      },
      enumerable: true,
      configurable: true,
    });
    const config = { partitionKey: "test", roleDefinitions: definitions };
    let threw = false;
    try {
      new MemoryAdapter(config as unknown as MemoryAdapterConfig);
    } catch {
      threw = true;
    }
    expect({ threw, reads }).toEqual({ threw: true, reads: 0 });
  });

  it("rejects direct-fact principalId accessors without invoking getters", () => {
    let reads = 0;
    const entry = Object.defineProperty({ fact: { permission: "records:read", effect: "grant" } }, "principalId", {
      get() {
        reads += 1;
        return "alice";
      },
      enumerable: true,
    });
    let threw = false;
    try {
      new MemoryAdapter({ partitionKey: "test", directFacts: [entry as unknown as MemoryAdapterConfig["directFacts"][number]] });
    } catch {
      threw = true;
    }
    expect({ threw, reads }).toEqual({ threw: true, reads: 0 });
  });

  it("rejects direct-fact fact accessors without invoking getters", () => {
    let reads = 0;
    const entry = Object.defineProperty({ principalId: "alice" }, "fact", {
      get() {
        reads += 1;
        return { permission: "records:read", effect: "grant" };
      },
      enumerable: true,
    });
    let threw = false;
    try {
      new MemoryAdapter({ partitionKey: "test", directFacts: [entry as unknown as MemoryAdapterConfig["directFacts"][number]] });
    } catch {
      threw = true;
    }
    expect({ threw, reads }).toEqual({ threw: true, reads: 0 });
  });
  it("rejects unknown role assignments without changing existing access", async () => {
    const roleDefinitions = [{ name: "reader", permissions: [{ permission: "records:read", effect: "grant" as const }] }];
    const memory = new MemoryAdapter({
      partitionKey: "test",
      roleDefinitions,
      roleAssignments: [{ principalId: "alice", roleName: "reader" }],
      directFacts: [{ principalId: "bob", fact: { permission: "records:read", effect: "grant" } }],
    });
    const auth = setup(memory);

    let directError: unknown;
    try {
      memory.assignRole({ principalId: "alice", roleName: "missing" });
    } catch (error) {
      directError = error;
    }
    const aliceCanRead = await auth.forContext({ principalId: "alice" }).can("records:read").catch(() => false);
    const bobCanRead = await auth.forContext({ principalId: "bob" }).can("records:read").catch(() => false);

    let constructorError: unknown;
    try {
      new MemoryAdapter({
        partitionKey: "test",
        roleDefinitions,
        roleAssignments: [{ principalId: "alice", roleName: "missing" }],
      });
    } catch (error) {
      constructorError = error;
    }

    expect(directError).toBeInstanceOf(AuthorizationFault);
    expect(directError).toMatchObject({ message: "Missing role definition: missing" });
    expect(constructorError).toBeInstanceOf(AuthorizationFault);
    expect(constructorError).toMatchObject({ message: "Missing role definition: missing" });
    expect({ aliceCanRead, bobCanRead }).toEqual({ aliceCanRead: true, bobCanRead: true });
  });

  it("retains own __proto__ scope dimensions in role permissions and assignments", async () => {
    const roleScopedMemory = new MemoryAdapter({
      partitionKey: "test",
      roleDefinitions: [{
        name: "role-reader",
        permissions: [{ permission: "records:read", effect: "grant", scope: protoScope("from-role") }],
      }],
      roleAssignments: [{ principalId: "alice", roleName: "role-reader" }],
    });
    const roleAuth = setup(roleScopedMemory);
    await expect(roleAuth.forContext({ principalId: "alice", scope: protoScope("from-role") }).can("records:read")).resolves.toBe(true);
    await expect(roleAuth.forContext({ principalId: "alice", scope: {} }).can("records:read")).resolves.toBe(false);

    const assignmentScopedMemory = new MemoryAdapter({
      partitionKey: "test",
      roleDefinitions: [{ name: "assignment-reader", permissions: [{ permission: "records:read", effect: "grant" }] }],
      roleAssignments: [{ principalId: "bob", roleName: "assignment-reader", scope: protoScope("from-assignment") }],
    });
    const assignmentAuth = setup(assignmentScopedMemory);
    await expect(assignmentAuth.forContext({ principalId: "bob", scope: protoScope("from-assignment") }).can("records:read")).resolves.toBe(true);
    await expect(assignmentAuth.forContext({ principalId: "bob", scope: {} }).can("records:read")).resolves.toBe(false);
  });

  it("preserves non-enumerable role, assignment, scope, and schedule data", async () => {
    const roleTime = hiddenRecord([["start", "11:00"], ["end", "13:00"]]);
    const roleSchedule = hiddenRecord([
      ["timezone", "UTC"],
      ["weeks", [hiddenRecord([["day", "thursday"], ["times", [roleTime]]])]],
    ]);
    const roleScope = hiddenRecord([["tenant", "north"]]);
    const rolePermission = hiddenRecord([
      ["permission", "records:read"],
      ["effect", "grant"],
      ["scope", roleScope],
      ["schedules", [roleSchedule]],
    ]);
    const constructorDefinition = hiddenRecord([["name", "constructor-reader"], ["permissions", [rolePermission]]]);
    const assignmentTime = hiddenRecord([["start", "11:00"], ["end", "13:00"]]);
    const assignmentSchedule = hiddenRecord([
      ["timezone", "UTC"],
      ["weeks", [hiddenRecord([["day", "thursday"], ["times", [assignmentTime]]])]],
    ]);
    const assignmentScope = hiddenRecord([["team", "blue"]]);
    const constructorAssignment = hiddenRecord([
      ["principalId", "alice"],
      ["roleName", "constructor-reader"],
      ["scope", assignmentScope],
      ["schedules", [assignmentSchedule]],
    ]);
    const memory = new MemoryAdapter({
      partitionKey: "test",
      roleDefinitions: [constructorDefinition as unknown as RoleDefinition],
      roleAssignments: [constructorAssignment as unknown as MemoryRoleAssignment],
    });

    rolePermission["permission"] = "changed:permission";
    roleScope["tenant"] = "south";
    roleTime["start"] = "13:00";
    constructorAssignment["roleName"] = "missing";
    assignmentScope["team"] = "red";
    assignmentTime["start"] = "13:00";

    const auth = setup(memory);
    await expect(auth.forContext({ principalId: "alice", scope: { tenant: "north", team: "blue" } }).can("records:read")).resolves.toBe(true);

    const methodTime = hiddenRecord([["start", "11:00"], ["end", "13:00"]]);
    const methodScope = hiddenRecord([["tenant", "north"]]);
    const methodDefinition = hiddenRecord([["name", "method-reader"], ["permissions", [hiddenRecord([
      ["permission", "records:read"],
      ["effect", "grant"],
      ["scope", methodScope],
      ["schedules", [hiddenRecord([
        ["timezone", "UTC"],
        ["weeks", [hiddenRecord([["day", "thursday"], ["times", [methodTime]]])]],
      ])]],
    ])]]]);
    const methodAssignment = hiddenRecord([
      ["principalId", "bob"],
      ["roleName", "method-reader"],
      ["scope", hiddenRecord([["team", "blue"]])],
    ]);
    memory.addRole(methodDefinition as unknown as RoleDefinition);
    memory.assignRole(methodAssignment as unknown as MemoryRoleAssignment);
    methodDefinition["name"] = "changed-role";
    methodAssignment["roleName"] = "missing";
    methodScope["tenant"] = "south";
    methodTime["start"] = "13:00";
    await expect(auth.forContext({ principalId: "bob", scope: { tenant: "north", team: "blue" } }).can("records:read")).resolves.toBe(true);
  });
  it("isolates principals, expands role grants, and lets an explicit denial win", async () => {
    const memory = new MemoryAdapter({
      partitionKey: "test",
      roleDefinitions: [{
        name: "reader",
        permissions: [{ permission: "records:read", effect: "grant" }],
      }],
      roleAssignments: [{ principalId: "alice", roleName: "reader" }],
      directFacts: [{
        principalId: "alice",
        fact: { permission: "records:read", effect: "deny" },
      }],
    });
    const auth = setup(memory);

    await expect(auth.forContext({ principalId: "alice" }).can("records:read")).resolves.toBe(false);
    await expect(auth.forContext({ principalId: "bob" }).can("records:read")).resolves.toBe(false);

    memory.removeFact("alice", "records:read", "deny");
    await expect(auth.forContext({ principalId: "alice" }).can("records:read")).resolves.toBe(true);
  });

  it("preserves scope and temporal restrictions on facts", async () => {
    const memory = new MemoryAdapter({
      partitionKey: "test",
      directFacts: [{
        principalId: "alice",
        fact: {
          permission: "records:read",
          effect: "grant",
          scope: { tenant: "north" },
          startsAt: now - 1,
          expiresAt: now + 1,
        },
      }],
    });
    const auth = createAuthorizer({
      bindContext: (context: { principalId: string; tenant: string }) => ({
        subjectId: context.principalId,
        partitionKey: "test",
        scope: { tenant: context.tenant },
      }),
      policy,
      clock: () => now,
      actions: {
        "records:read": {
          source: accept(memory.source, acceptance),
          recognitionRequirements: [],
        },
      },
    });

    await expect(auth.forContext({ principalId: "alice", tenant: "north" }).can("records:read")).resolves.toBe(true);
    await expect(auth.forContext({ principalId: "alice", tenant: "south" }).can("records:read")).resolves.toBe(false);
  });

  it("applies role-assignment bounds and removes role assignments through the new path", async () => {
    const memory = new MemoryAdapter({
      partitionKey: "test",
      roleDefinitions: [{ name: "reader", permissions: [{ permission: "records:read", effect: "grant" }] }],
    });
    memory.assignRole({ principalId: "alice", roleName: "reader", startsAt: now + 1 });
    const auth = setup(memory);

    await expect(auth.forContext({ principalId: "alice" }).can("records:read")).resolves.toBe(false);
    memory.removeRoleAssignment("alice", "reader");
    memory.assignRole({ principalId: "alice", roleName: "reader", startsAt: now - 1, expiresAt: now + 1 });
    await expect(auth.forContext({ principalId: "alice" }).can("records:read")).resolves.toBe(true);
    memory.removeRole("reader");
    await expect(auth.forContext({ principalId: "alice" }).can("records:read")).resolves.toBe(false);
  });

  it("rejects accessor-backed assignment fields without invoking getters", () => {
    let principalReads = 0;
    const principalAccessor = Object.defineProperty({ roleName: "reader" }, "principalId", {
      get() {
        principalReads += 1;
        return "alice";
      },
      enumerable: true,
    });
    expect(() => new MemoryAdapter({
      partitionKey: "test",
      roleDefinitions: [{ name: "reader", permissions: [] }],
      roleAssignments: [principalAccessor as unknown as MemoryRoleAssignment],
    })).toThrow();
    expect(principalReads).toBe(0);

    let roleReads = 0;
    const roleAccessor = Object.defineProperty({ principalId: "bob" }, "roleName", {
      get() {
        roleReads += 1;
        return "reader";
      },
      enumerable: true,
    });
    const memory = new MemoryAdapter({ partitionKey: "test", roleDefinitions: [{ name: "reader", permissions: [] }] });
    expect(() => memory.assignRole(roleAccessor as unknown as MemoryRoleAssignment)).toThrow();
    expect(roleReads).toBe(0);
  });

  it("copies constructor inputs and isolates returned snapshots from later mutation", async () => {
    const directTime = { start: "11:00", end: "13:00" };
    const directFact = {
      permission: "direct:read",
      effect: "grant" as const,
      scope: { tenant: "north" },
      schedules: [{ timezone: "America/New_York", weeks: [{ day: "thursday" as const, times: [directTime] }] }],
    };
    const permissionTime = { start: "10:00", end: "14:00" };
    const roleDefinition = {
      name: "reader",
      permissions: [{
        permission: "role:read",
        effect: "grant" as const,
        scope: { tenant: "north" },
        schedules: [{ timezone: "America/New_York", weeks: [{ day: "thursday" as const, times: [permissionTime] }] }],
      }],
    };
    const assignmentTime = { start: "09:00", end: "15:00" };
    const roleAssignment = {
      principalId: "alice",
      roleName: "reader",
      scope: { team: "blue" },
      schedules: [{ timezone: "America/New_York", weeks: [{ day: "thursday" as const, times: [assignmentTime] }] }],
    };
    const memory = new MemoryAdapter({
      partitionKey: "test",
      directFacts: [{ principalId: "alice", fact: directFact }],
      roleDefinitions: [roleDefinition],
      roleAssignments: [roleAssignment],
    });

    directFact.permission = "changed:read";
    directFact.scope.tenant = "south";
    directTime.start = "13:00";
    roleDefinition.permissions[0]!.permission = "changed:role";
    roleDefinition.permissions[0]!.scope.tenant = "south";
    permissionTime.start = "14:00";
    roleAssignment.roleName = "missing";
    roleAssignment.scope.team = "red";
    assignmentTime.start = "15:00";

    const query = {
      subjectId: "alice",
      partitionKey: "test",
      action: "direct:read",
      scope: {},
      context: { principalId: "alice" },
      startedAt: now,
    };
    const first = await memory.source.resolve(query);
    expect(first.status).toBe("complete");
    if (first.status !== "complete") return;
    expect(first.snapshot.facts).toContainEqual(expect.objectContaining({
      permission: "direct:read",
      scope: { tenant: "north" },
      schedules: [{ timezone: "America/New_York", weeks: [{ day: "thursday", times: [{ start: "11:00", end: "13:00" }] }], dates: [] }],
    }));
    expect(first.snapshot.facts).toContainEqual(expect.objectContaining({
      permission: "role:read",
      scope: { tenant: "north", team: "blue" },
      schedules: [
        { timezone: "America/New_York", weeks: [{ day: "thursday", times: [{ start: "09:00", end: "15:00" }] }], dates: [] },
        { timezone: "America/New_York", weeks: [{ day: "thursday", times: [{ start: "10:00", end: "14:00" }] }], dates: [] },
      ],
    }));

    const returnedDirect = first.snapshot.facts.find((fact) => fact.permission === "direct:read");
    if (returnedDirect?.scope) {
      expect(Reflect.set(returnedDirect.scope, "tenant", "returned-mutation")).toBe(false);
    }
    const returnedSchedule = returnedDirect?.schedules?.[0]?.weeks?.[0]?.times?.[0];
    if (returnedSchedule) expect(Reflect.set(returnedSchedule, "start", "00:00")).toBe(true);
    const second = await memory.source.resolve(query);
    expect(second.status).toBe("complete");
    if (second.status === "complete") {
      expect(second.snapshot.facts).toContainEqual(expect.objectContaining({
        permission: "direct:read",
        scope: { tenant: "north" },
        schedules: [{ timezone: "America/New_York", weeks: [{ day: "thursday", times: [{ start: "11:00", end: "13:00" }] }], dates: [] }],
      }));
    }
  });

  it("copies inputs passed to addFact, addRole, and assignRole", async () => {
    const memory = new MemoryAdapter({ partitionKey: "test" });
    const time = { start: "11:00", end: "13:00" };
    const fact = {
      permission: "direct:read",
      effect: "grant" as const,
      scope: { tenant: "north" },
      schedules: [{ timezone: "America/New_York", weeks: [{ day: "thursday" as const, times: [time] }] }],
    };
    const rolePermission = { permission: "role:read", effect: "grant" as const, scope: { tenant: "north" } };
    const definition = { name: "reader", permissions: [rolePermission] };
    const assignment = { principalId: "alice", roleName: "reader", scope: { team: "blue" } };
    memory.addFact("alice", fact);
    memory.addRole(definition);
    memory.assignRole(assignment);

    fact.permission = "changed:read";
    fact.scope.tenant = "south";
    time.start = "13:00";
    rolePermission.permission = "changed:role";
    rolePermission.scope.tenant = "south";
    assignment.roleName = "missing";
    assignment.scope.team = "red";

    const outcome = await memory.source.resolve({
      subjectId: "alice",
      partitionKey: "test",
      action: "direct:read",
      scope: {},
      context: { principalId: "alice" },
      startedAt: now,
    });
    expect(outcome.status).toBe("complete");
    if (outcome.status === "complete") {
      expect(outcome.snapshot.facts).toContainEqual(expect.objectContaining({
        permission: "direct:read",
        scope: { tenant: "north" },
        schedules: [{ timezone: "America/New_York", weeks: [{ day: "thursday", times: [{ start: "11:00", end: "13:00" }] }], dates: [] }],
      }));
      expect(outcome.snapshot.facts).toContainEqual(expect.objectContaining({
        permission: "role:read",
        scope: { tenant: "north", team: "blue" },
      }));
    }
  });

  it("returns facts, not a decision, with the query's binding", async () => {
    const memory = new MemoryAdapter({ partitionKey: "test" });
    const query = {
      subjectId: "alice",
      partitionKey: "test",
      action: "records:read",
      scope: {},
      context: { principalId: "alice" },
      startedAt: now,
    };
    const outcome = await memory.source.resolve(query);

    expect(outcome.status).toBe("complete");
    if (outcome.status === "complete") {
      expect(outcome.binding).toEqual({
        subjectId: "alice",
        partitionKey: "test",
        action: "records:read",
        scope: {},
      });
      expect("decision" in outcome).toBe(false);
    }
  });
});
