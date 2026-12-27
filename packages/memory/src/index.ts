/**
 * @mizan/memory provides an in-process source for the canonical authorizer.
 * It stores facts and role assignments; it never makes an authorization decision.
 */

import { AuthorizationFault } from "@mizan/core";
import type { EffectiveFact, Scope } from "@mizan/core";
import { expandRoles } from "@mizan/core/normalization";
import type { RoleAssignment, RoleDefinition } from "@mizan/core/normalization";
import { selectAssignedRoleDefinitions } from "./role-selection.js";

export type MemoryFact = {
  readonly principalId: string;
  readonly fact: EffectiveFact;
};

export type MemoryRoleAssignment = RoleAssignment & {
  readonly principalId: string;
};

export type MemoryAdapterConfig = {
  readonly partitionKey: string;
  readonly directFacts?: readonly MemoryFact[];
  readonly roleDefinitions?: readonly RoleDefinition[];
  readonly roleAssignments?: readonly MemoryRoleAssignment[];
};

export type MemoryBinding = {
  readonly subjectId: string;
  readonly partitionKey: string;
  readonly action: string;
  readonly scope: Scope;
};

export type MemorySourceQuery<Context = unknown> = MemoryBinding & {
  readonly context: Context;
  readonly startedAt: number;
  readonly currentTime?: () => number;
  readonly signal?: { readonly aborted: boolean; readonly reason?: unknown };
};

export type MemorySourceOutcome =
  | { readonly status: "miss" }
  | { readonly status: "unavailable"; readonly code: string }
  | {
      readonly status: "complete";
      readonly binding: MemoryBinding;
      readonly contribution: string;
      readonly recognitionDomains: readonly string[];
      readonly snapshot: {
        readonly facts: readonly EffectiveFact[];
        readonly knownActions: readonly string[];
      };
      readonly assurance: {
        readonly consistency: "current";
        readonly dataAsOf: number;
        readonly revision: string;
      };
    };

export type MemorySource<Context = unknown> = {
  readonly contribution: string;
  readonly recognitionDomains: readonly string[];
  readonly resolve: (query: MemorySourceQuery<Context>) => Promise<MemorySourceOutcome>;
};

function copyValidatedData<Value>(value: Value): Value {
  if (Array.isArray(value)) {
    const copy: unknown[] = [];
    for (let index = 0; index < value.length; index += 1) {
      const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
      if (descriptor === undefined || !("value" in descriptor)) {
        throw new AuthorizationFault("Validated arrays must contain data properties");
      }
      Object.defineProperty(copy, String(index), {
        value: copyValidatedData(descriptor.value),
        enumerable: true,
        writable: true,
        configurable: true,
      });
    }
    return copy as Value;
  }
  if (value !== null && typeof value === "object") {
    const copy: Record<string, unknown> = Object.create(null);
    for (const key of Reflect.ownKeys(value)) {
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      if (typeof key !== "string" || descriptor === undefined || !("value" in descriptor)) {
        throw new AuthorizationFault("Validated records must contain string-keyed data properties");
      }
      Object.defineProperty(copy, key, {
        value: copyValidatedData(descriptor.value),
        enumerable: true,
        writable: true,
        configurable: true,
      });
    }
    return copy as Value;
  }
  return value;
}

function copyDataRecord(value: unknown, name: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new AuthorizationFault(`${name} must be a plain data object`);
  }
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) {
    throw new AuthorizationFault(`${name} must be a plain data object`);
  }
  const copy: Record<string, unknown> = Object.create(null);
  for (const key of Reflect.ownKeys(value)) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (typeof key !== "string" || descriptor === undefined || !("value" in descriptor)) {
      throw new AuthorizationFault(`${name} must contain string-keyed data properties, not accessors`);
    }
    Object.defineProperty(copy, key, {
      value: descriptor.value,
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }
  return copy;
}

function copyDataArray(value: unknown, name: string): unknown[] {
  if (!Array.isArray(value)) throw new AuthorizationFault(`${name} must be an array`);
  const length = Object.getOwnPropertyDescriptor(value, "length")?.value as unknown;
  if (typeof length !== "number" || !Number.isSafeInteger(length) || length < 0) {
    throw new AuthorizationFault(`${name} must have a valid length`);
  }
  const values: unknown[] = [];
  for (const key of Reflect.ownKeys(value)) {
    if (key === "length") continue;
    if (typeof key !== "string" || !/^(0|[1-9]\d*)$/u.test(key) || Number(key) >= length) {
      throw new AuthorizationFault(`${name} must be a dense array without extra properties`);
    }
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (descriptor === undefined || !("value" in descriptor)) {
      throw new AuthorizationFault(`${name} must contain data properties, not accessors`);
    }
  }
  for (let index = 0; index < length; index += 1) {
    const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
    if (descriptor === undefined || !("value" in descriptor)) {
      throw new AuthorizationFault(`${name} must not contain sparse entries or accessors`);
    }
    values.push(descriptor.value);
  }
  return values;
}

function copyFact(value: EffectiveFact): EffectiveFact {
  return expandRoles([], [], [value]).facts[0]!;
}

function copyRoleDefinition(value: RoleDefinition): RoleDefinition {
  expandRoles([value], []);
  return copyValidatedData(value);
}

function copyRoleAssignment(value: unknown): MemoryRoleAssignment {
  const assignment = copyDataRecord(value, "Memory role assignment");
  const principalId = assignment.principalId;
  if (typeof principalId !== "string") throw new AuthorizationFault("Memory principalId must be a string");
  delete assignment.principalId;
  const roleName = assignment.roleName;
  const validationName = typeof roleName === "string" && roleName.length > 0 ? roleName : "__memory_validation_role__";
  expandRoles([{ name: validationName, permissions: [] }], [assignment as unknown as RoleAssignment]);
  return { principalId, ...copyValidatedData(assignment as unknown as RoleAssignment) } as MemoryRoleAssignment;
}

/** In-memory facts for tests and single-process applications. */
export class MemoryAdapter {
  private readonly partitionKey: string;
  private readonly directFacts = new Map<string, EffectiveFact[]>();
  private readonly roleDefinitions = new Map<string, RoleDefinition>();
  private readonly roleAssignments = new Map<string, MemoryRoleAssignment[]>();

  readonly source: MemorySource = {
    contribution: "memory",
    recognitionDomains: [],
    resolve: async (query) => this.resolve(query),
  };

  constructor(config: MemoryAdapterConfig) {
    const options = copyDataRecord(config, "Memory adapter config");
    for (const key of Object.keys(options)) {
      if (!["partitionKey", "directFacts", "roleDefinitions", "roleAssignments"].includes(key)) {
        throw new AuthorizationFault(`Unsupported memory config field: ${key}`);
      }
    }
    const partitionKey = options.partitionKey;
    if (typeof partitionKey !== "string" || partitionKey.length === 0) {
      throw new AuthorizationFault("Memory partitionKey must be a non-empty string");
    }
    this.partitionKey = partitionKey;
    const roleDefinitions = options.roleDefinitions === undefined
      ? []
      : copyDataArray(options.roleDefinitions, "Memory role definitions");
    const roleAssignments = options.roleAssignments === undefined
      ? []
      : copyDataArray(options.roleAssignments, "Memory role assignments");
    const directFacts = options.directFacts === undefined
      ? []
      : copyDataArray(options.directFacts, "Memory direct facts");

    for (const definition of roleDefinitions) this.addRole(definition as RoleDefinition);
    for (const assignment of roleAssignments) this.assignRole(assignment as MemoryRoleAssignment);
    for (const entry of directFacts) {
      const factEntry = copyDataRecord(entry, "Memory direct fact");
      const principalId = factEntry.principalId;
      if (typeof principalId !== "string") throw new AuthorizationFault("Memory fact principalId must be a string");
      this.addFact(principalId, factEntry.fact as EffectiveFact);
    }
  }

  /** Add a principal-owned direct grant or denial fact. */
  addFact(principalId: string, fact: EffectiveFact): void {
    this.requirePrincipal(principalId);
    const facts = this.directFacts.get(principalId) ?? [];
    facts.push(copyFact(fact));
    this.directFacts.set(principalId, facts);
  }

  /** Remove matching direct facts for one principal. */
  removeFact(principalId: string, permission: string, effect?: EffectiveFact["effect"]): void {
    this.requirePrincipal(principalId);
    const facts = this.directFacts.get(principalId) ?? [];
    const remaining = facts.filter((fact) => fact.permission !== permission || (effect !== undefined && fact.effect !== effect));
    if (remaining.length === 0) this.directFacts.delete(principalId);
    else this.directFacts.set(principalId, remaining);
  }

  /** Add or replace a named role definition. */
  addRole(definition: RoleDefinition): void {
    const stored = copyRoleDefinition(definition);
    this.roleDefinitions.set(stored.name, stored);
  }

  /** Remove a role definition and its assignments. */
  removeRole(roleName: string): void {
    this.roleDefinitions.delete(roleName);
    for (const [principalId, assignments] of this.roleAssignments) {
      const remaining = assignments.filter((assignment) => assignment.roleName !== roleName);
      if (remaining.length === 0) this.roleAssignments.delete(principalId);
      else this.roleAssignments.set(principalId, remaining);
    }
  }

  /** Assign a defined role to a principal. */
  assignRole(assignment: MemoryRoleAssignment): void {
    const stored = copyRoleAssignment(assignment);
    this.requirePrincipal(stored.principalId);
    if (!this.roleDefinitions.has(stored.roleName)) {
      throw new AuthorizationFault(`Missing role definition: ${stored.roleName}`);
    }
    const assignments = this.roleAssignments.get(stored.principalId) ?? [];
    assignments.push(stored);
    this.roleAssignments.set(stored.principalId, assignments);
  }

  /** Remove assignments for a principal, optionally narrowed to one role. */
  removeRoleAssignment(principalId: string, roleName?: string): void {
    this.requirePrincipal(principalId);
    if (roleName === undefined) {
      this.roleAssignments.delete(principalId);
      return;
    }
    const remaining = (this.roleAssignments.get(principalId) ?? []).filter((entry) => entry.roleName !== roleName);
    if (remaining.length === 0) this.roleAssignments.delete(principalId);
    else this.roleAssignments.set(principalId, remaining);
  }

  private async resolve(query: MemorySourceQuery): Promise<MemorySourceOutcome> {
    if (query.partitionKey !== this.partitionKey) {
      return { status: "unavailable", code: "memory-partition-mismatch" };
    }
    const directFacts = this.directFacts.get(query.subjectId) ?? [];
    const assignments = this.roleAssignments.get(query.subjectId) ?? [];
    const roleDefinitions = selectAssignedRoleDefinitions(this.roleDefinitions, assignments);
    const expanded = expandRoles(
      roleDefinitions,
      assignments.map(({ principalId: _principalId, ...assignment }) => assignment),
      directFacts,
    );
    const dataAsOf = query.currentTime?.() ?? query.startedAt;
    const binding: MemoryBinding = {
      subjectId: query.subjectId,
      partitionKey: query.partitionKey,
      action: query.action,
      scope: query.scope,
    };
    return {
      status: "complete",
      binding,
      contribution: "memory",
      recognitionDomains: [],
      snapshot: { facts: expanded.facts, knownActions: [] },
      assurance: {
        consistency: "current",
        dataAsOf,
        revision: String(dataAsOf),
      },
    };
  }

  private requirePrincipal(principalId: string): void {
    if (principalId.length === 0) throw new TypeError("Memory principalId must not be empty");
  }
}
