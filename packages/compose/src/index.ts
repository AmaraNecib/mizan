import {
  evaluate,
  AuthorizationFault,
  type ActionPolicy,
  type AuthorizationPolicy,
  type AuthorizationSnapshot,
  type CoreDecision,
  type Scope,
} from "@mizan/core";
import { readConditionOutcome, readGuardOutcome } from "./restrictive.js";
import type { ConditionOutcome, Guard, GuardOutcome, ResourceCondition } from "./restrictive.js";

export { AuthorizationFault };
export type { ConditionOutcome, Guard, GuardOutcome, ResourceCondition };

export type Awaitable<T> = T | PromiseLike<T>;
export type Binding = {
  readonly subjectId: string;
  readonly partitionKey: string;
  readonly action: string;
  readonly scope: Scope;
};
export type ContextBinding = Pick<Binding, "subjectId" | "partitionKey" | "scope">;
export type CancellationSignal = { readonly aborted: boolean; readonly reason?: unknown };
export type SourceQuery<Context> = Binding & {
  readonly context: Context;
  readonly startedAt: number;
  readonly currentTime?: () => number;
  readonly signal?: CancellationSignal;
};
export type Acceptance = {
  readonly consistency: "snapshot" | "current";
  readonly maxAgeMs: number;
};
export type SourceOutcome =
  | { readonly status: "miss" }
  | { readonly status: "unavailable"; readonly code: string }
  | {
      readonly status: "complete";
      readonly binding: Binding;
      readonly contribution: string;
      readonly recognitionDomains: readonly string[];
      readonly snapshot: AuthorizationSnapshot;
      readonly assurance: {
        readonly consistency: "snapshot" | "current";
        readonly dataAsOf: number;
        readonly revision?: string;
      };
    };
export type Source<Context> = {
  readonly contribution: string;
  readonly recognitionDomains: readonly string[];
  readonly resolve: (query: SourceQuery<Context>) => Awaitable<SourceOutcome>;
};
export type Receipt = {
  readonly evidence: Extract<SourceOutcome, { status: "complete" }>;
  readonly requirements: Acceptance;
};
export type PlanResolution =
  | { readonly status: "complete"; readonly selected: readonly Receipt[] }
  | { readonly status: "miss" }
  | { readonly status: "unavailable"; readonly code: string }
  | { readonly status: "unacceptable"; readonly code: "assurance-unmet" };
export type EvidencePlan<Context> = {
  readonly contributions: readonly string[];
  readonly recognitionDomains: readonly string[];
  readonly resolve: (query: SourceQuery<Context>) => Awaitable<PlanResolution>;
};
export type IndeterminateCode = "evidence-unavailable" | "evidence-incomplete" | "assurance-unmet" | "cancelled" | "guard-unavailable" | "guard-expired" | "condition-unavailable" | "grant-unavailable";
export type Decision = CoreDecision
  | { readonly outcome: "deny"; readonly code: "unrouted-action" | "guard-denied" | "condition-denied" }
  | { readonly outcome: "indeterminate"; readonly code: IndeterminateCode };
export type ActionGrantConfirmation =
  | { readonly status: "confirmed" }
  | { readonly status: "shared-unavailable"; readonly code: string }
  | { readonly status: "evidence-unavailable"; readonly code: string }
  | { readonly status: "grant-unavailable"; readonly code: string };
export type ActionGrantReceiptIdentity = {
  /** Opaque token bound by Mizan to one selected receipt for this decision. */
  readonly identity: object;
  readonly contribution: string;
  readonly binding: Binding;
  readonly consistency: "snapshot" | "current";
  readonly dataAsOf: number;
  readonly revision?: string;
};
export type ActionGrantConfirmationBinding<Context, Action extends string, Resource> = {
  readonly request: SourceQuery<Context>;
  readonly action: Action;
  readonly context: Context;
  readonly resource: Resource;
  readonly receipts: readonly ActionGrantReceiptIdentity[];
};
export type ActionGrantQuery<Context, Action extends string, Resource> = {
  readonly action: Action;
  readonly context: Context;
  readonly resource: Resource;
  readonly signal?: CancellationSignal;
  readonly confirmation: ActionGrantConfirmationBinding<Context, Action, Resource>;
};
type CurrentConfirmation<Context, Action extends string, Resource> = (
  binding: ActionGrantConfirmationBinding<Context, Action, Resource>,
) => ActionGrantConfirmation;
export type ActionGrantObservation<Context = unknown, Action extends string = string, Resource = unknown> =
  | { readonly status: "match" | "no-match"; readonly confirmCurrent: CurrentConfirmation<Context, Action, Resource> }
  | { readonly status: "deny" }
  | { readonly status: "unavailable"; readonly code: string }
  | { readonly status: "grant-unavailable"; readonly code: string; readonly confirmCurrent: CurrentConfirmation<Context, Action, Resource> };
export type ActionGrantRule<Context, Action extends string, Resource> = {
  readonly action: Action;
  readonly validate: (value: unknown) => value is Resource;
  /** One host-protected observation of grant attributes and shared restrictions. */
  readonly observe: (query: ActionGrantQuery<Context, Action, Resource>) => Awaitable<ActionGrantObservation<Context, Action, Resource>>;
};
type IsUnion<Value, Whole = Value> = Value extends Whole ? [Whole] extends [Value] ? false : true : never;
type InvalidExactAction = "" | "*" | `${string}*${string}` | `.${string}` | `${string}.` | `${string}..${string}`
  | `${string} ${string}` | `${string}\n${string}` | `${string}\t${string}` | `${string}\r${string}`
  | `${string}\f${string}` | `${string}\v${string}`;
type ExactAction<Action extends string> = string extends Action ? never
  : IsUnion<Action> extends true ? never
    : Action extends InvalidExactAction ? never : Action;
type ActionGrantBuilder<Context, Action extends string, Resource> = {
  readonly observe: (
    callback: (query: ActionGrantQuery<Context, Action, Resource>) => Awaitable<ActionGrantObservation<Context, Action, Resource>>,
  ) => ActionGrantRule<Context, Action, Resource>;
};
export function forAction<Context>() {
  return {
    action<Action extends string, Resource>(
      key: Action & ExactAction<Action>,
      validate: (value: unknown) => value is Resource,
    ): ActionGrantBuilder<Context, Action, Resource> {
      return {
        observe: (callback) => ({ action: key, validate, observe: callback }),
      };
    },
  };
}
type ActionBase<Context, Risk extends string> = {
  readonly source: EvidencePlan<Context>;
  readonly recognitionRequirements: readonly string[];
  readonly guards?: readonly Guard<Context>[];
  readonly policy?: ActionPolicy<Risk>;
};
export type ActionDefinition<Context, Risk extends string, Resource = never> = ActionBase<Context, Risk> & (
  [Resource] extends [never] ? { readonly condition?: null } : { readonly condition: ResourceCondition<Context, Resource> }
);
export type GrantActionDefinition<Context, Risk extends string, Action extends string, Resource> = Omit<ActionBase<Context, Risk>, "guards"> & {
  readonly guards?: readonly [];
  readonly grant: ActionGrantRule<Context, Action, Resource>;
  readonly condition?: never;
};
type WithoutGrant = { readonly grant?: never };
export type RouteDefinition<Context, Risk extends string, Resource = never> = ActionDefinition<Context, Risk, Resource> & WithoutGrant;
type ResourceOf<Definition> = Definition extends { readonly grant: { readonly validate: (value: unknown) => value is infer Resource } }
  ? Resource
  : Definition extends { readonly condition?: infer Condition }
    ? [NonNullable<Condition>] extends [never] ? never
      : NonNullable<Condition> extends { readonly validate: (value: unknown) => value is infer Resource } ? Resource : never
    : never;
type GrantKeyMatches<Definition, Key extends string> = Definition extends { readonly grant: { readonly action: infer Action } }
  ? Action extends Key ? Key extends Action ? unknown : never : never
  : unknown;
type CheckedAction<Context, Risk extends string, Definition, Key extends string> = ActionBase<Context, Risk>
  & GrantKeyMatches<Definition, Key>
  & (Definition extends { readonly grant: infer Grant }
    ? Grant extends ActionGrantRule<Context, Key, ResourceOf<Definition>>
      ? { readonly grant: Grant; readonly condition?: never; readonly guards?: readonly [] }
      : never
    : [ResourceOf<Definition>] extends [never]
      ? { readonly condition?: null }
      : { readonly condition: ResourceCondition<Context, ResourceOf<Definition>> });
type ActionCalls<Actions> = {
  [Key in keyof Actions & string]: [ResourceOf<Actions[Key]>] extends [never]
    ? [action: Key] : [action: Key, resource: ResourceOf<Actions[Key]>];
}[keyof Actions & string];
type RequestAuthorizer<Actions extends Record<string, unknown>> = {
  readonly can: (...args: ActionCalls<Actions>) => Promise<boolean>;
  readonly decide: (...args: ActionCalls<Actions>) => Promise<Decision>;
  readonly decideDynamic: (input: { readonly action: string; readonly resource?: unknown }) => Promise<Decision>;
};
type Authorizer<Context, Actions extends Record<string, unknown>> = {
  readonly forContext: (context: Context, options?: { readonly signal?: CancellationSignal }) => RequestAuthorizer<Actions>;
};
type RiskRegistration<Levels extends readonly string[]> = { readonly riskLevels: Levels } & Omit<AuthorizationPolicy<Levels[number]>, "riskLevels">;
type ActionConfig<Context, Risk extends string> = {
  readonly source: EvidencePlan<Context>;
  readonly recognitionRequirements: readonly string[];
  readonly guards?: readonly Guard<Context>[];
  readonly condition?: {
    readonly validate: (value: unknown) => value is unknown;
    readonly test: (context: Context, resource: never) => Awaitable<ConditionOutcome>;
  } | null;
  readonly grant?: ActionGrantRule<Context, string, unknown>;
  readonly policy?: ActionPolicy<Risk>;
};

class ComposeContractFault extends AuthorizationFault {}
const grantReceiptIdentityOwners = new WeakMap<object, Receipt>();
function fault(message: string): never {
  throw new ComposeContractFault(message);
}
function isRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}
function assertKeys(value: Record<string, unknown>, allowed: readonly string[], label: string): void {
  for (const key of Reflect.ownKeys(value)) {
    if (typeof key !== "string" || !allowed.includes(key)) fault(`${label} contains an unsupported field`);
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!descriptor || !("value" in descriptor)) fault(`${label} cannot contain accessors`);
  }
}
function recordCopy(value: unknown, allowed: readonly string[], label: string): Record<string, unknown> {
  if (!isRecord(value)) fault(`${label} must be a plain data object`);
  assertKeys(value, allowed, label);
  const result: Record<string, unknown> = Object.create(null);
  for (const key of Reflect.ownKeys(value)) {
    if (typeof key !== "string") fault(`${label} contains an unsupported field`);
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!descriptor || !("value" in descriptor)) fault(`${label} cannot contain accessors`);
    result[key] = descriptor.value;
  }
  return result;
}
type SnapshotBudget = { entries: number; text: number; facts: number; knownActions: number };
function snapshotBudget(): SnapshotBudget {
  return { entries: 100_000, text: 1_000_000, facts: 10_000, knownActions: 10_000 };
}
// Tie remaining counters to one validated result; grant callbacks never receive the snapshot.
const remainingBudgetByResolution = new WeakMap<object, Readonly<SnapshotBudget>>();
function spendSnapshotBudget(budget: SnapshotBudget | undefined, kind: keyof SnapshotBudget, amount: number): void {
  if (!budget) return;
  if (amount > budget[kind]) fault(`Source snapshot exceeds the maximum ${kind} budget`);
  budget[kind] -= amount;
}
function grantCandidateFitsBudget(
  resolution: Extract<PlanResolution, { status: "complete" }>,
  action: string,
  scope: Scope,
): boolean {
  // This is the authorizer-wide selected-receipt budget; plan-level checks remain separate.
  const remaining = remainingBudgetByResolution.get(resolution);
  if (!remaining) fault("Validated evidence budget is missing for this resolution");
  const budget: SnapshotBudget = { ...remaining };
  try {
    spendSnapshotBudget(budget, "facts", 1);
    spendSnapshotBudget(budget, "entries", 1);
    cloneData({ permission: action, effect: "grant", scope }, "Grant candidate", 0, new WeakSet(), budget);
    return true;
  } catch (error) {
    if (error instanceof ComposeContractFault) return false;
    throw error;
  }
}
function cloneData(value: unknown, label: string, depth = 0, ancestors = new WeakSet<object>(), budget?: SnapshotBudget): unknown {
  if (depth > 64) fault(`${label} exceeds the maximum data depth`);
  if (Array.isArray(value)) {
    if (ancestors.has(value)) fault(`${label} cannot contain circular data`);
    ancestors.add(value);
    if (Object.getPrototypeOf(value) !== Array.prototype) fault(`${label} must use a plain array`);
    const length = value.length;
    spendSnapshotBudget(budget, "entries", length);
    const copy: unknown[] = [];
    for (const key of Reflect.ownKeys(value)) {
      if (key !== "length" && (typeof key !== "string" || !/^(0|[1-9][0-9]*)$/u.test(key) || Number(key) >= length)) {
        fault(`${label} contains unsupported array properties`);
      }
    }
    try {
      for (let index = 0; index < length; index += 1) {
        const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
        if (!descriptor || !("value" in descriptor)) fault(`${label} cannot contain holes or accessors`);
        copy.push(cloneData(descriptor.value, label, depth + 1, ancestors, budget));
      }
      return copy;
    } finally {
      ancestors.delete(value);
    }
  }
  if (isRecord(value)) {
    if (ancestors.has(value)) fault(`${label} cannot contain circular data`);
    ancestors.add(value);
    const keys = Reflect.ownKeys(value);
    spendSnapshotBudget(budget, "entries", keys.length);
    const copy: Record<string, unknown> = Object.create(null);
    for (const key of keys) {
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      if (typeof key !== "string" || !descriptor || !("value" in descriptor)) fault(`${label} must contain plain data properties`);
      spendSnapshotBudget(budget, "text", key.length);
      copy[key] = cloneData(descriptor.value, label, depth + 1, ancestors, budget);
    }
    ancestors.delete(value);
    return copy;
  }
  if (typeof value === "string") spendSnapshotBudget(budget, "text", value.length);
  if (value === null || ["string", "number", "boolean", "undefined"].includes(typeof value)) return value;
  fault(`${label} must contain only data values`);
}
function stringArray(value: unknown, label: string, unique = true, bounded = false): string[] {
  if (!Array.isArray(value) || Object.getPrototypeOf(value) !== Array.prototype) fault(`${label} must be a plain array`);
  const length = value.length;
  if (bounded && length > 10_000) fault(`${label} exceeds the maximum array length`);
  let remainingText = 1_000_000;
  const copy: string[] = [];
  const seen = new Set<string>();
  for (const key of Reflect.ownKeys(value)) {
    if (key !== "length" && (typeof key !== "string" || !/^(0|[1-9][0-9]*)$/u.test(key) || Number(key) >= length)) {
      fault(`${label} contains unsupported array properties`);
    }
  }
  for (let index = 0; index < length; index += 1) {
    const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
    if (!descriptor || !("value" in descriptor)) fault(`${label} cannot contain holes or accessors`);
    const entry: unknown = descriptor.value;
    if (typeof entry !== "string" || entry.length === 0) fault(`${label} must contain non-empty strings`);
    if (bounded) {
      if (entry.length > remainingText) fault(`${label} exceeds the maximum text budget`);
      remainingText -= entry.length;
    }
    if (unique && seen.has(entry)) fault(`${label} cannot contain duplicates`);
    if (unique) seen.add(entry);
    copy.push(entry);
  }
  return copy;
}
function copyScope(value: unknown, label: string, expected?: Scope): Scope {
  if (!isRecord(value)) fault(`${label} must be a plain object`);
  const keys = Reflect.ownKeys(value);
  if (keys.length > 10_000) fault(`${label} exceeds the dimension limit`);
  if (expected && keys.length !== Object.keys(expected).length) fault("Source returned evidence for a different binding");
  let remainingText = 1_000_000;
  const copy: Record<string, string> = Object.create(null);
  for (const key of keys) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (typeof key !== "string" || !descriptor || !("value" in descriptor)
      || key.length === 0 || typeof descriptor.value !== "string" || descriptor.value.length === 0) {
      fault(`${label} must contain non-empty string dimensions`);
    }
    remainingText -= key.length + descriptor.value.length;
    if (remainingText < 0) fault(`${label} exceeds the text limit`);
    if (expected && (!Object.prototype.hasOwnProperty.call(expected, key) || expected[key] !== descriptor.value)) {
      fault("Source returned evidence for a different binding");
    }
    copy[key] = descriptor.value;
  }
  return copy;
}
function copyBinding(value: unknown, label: string): ContextBinding {
  const record = recordCopy(value, ["subjectId", "partitionKey", "scope"], label);
  if (typeof record.subjectId !== "string" || record.subjectId.length === 0
    || typeof record.partitionKey !== "string" || record.partitionKey.length === 0) {
    fault(`${label} requires subjectId and partitionKey`);
  }
  return { subjectId: record.subjectId, partitionKey: record.partitionKey, scope: copyScope(record.scope, `${label}.scope`) };
}
function freezeGrantResource<Resource>(value: Resource): Resource {
  const copy = cloneData(value, "Grant resource", 0, new WeakSet(), snapshotBudget());
  const freeze = (current: unknown): unknown => {
    if (Array.isArray(current)) {
      current.forEach(freeze);
      return Object.freeze(current);
    }
    if (isRecord(current)) {
      for (const child of Object.values(current)) freeze(child);
      return Object.freeze(current);
    }
    return current;
  };
  return freeze(copy) as Resource;
}
function grantConfirmationBinding<Context, Action extends string, Resource>(
  request: SourceQuery<Context>,
  resource: Resource,
  selected: readonly Receipt[],
): ActionGrantConfirmationBinding<Context, Action, Resource> {
  const receipts = selected.map((receipt): ActionGrantReceiptIdentity => {
    const identity = Object.freeze(Object.create(null)) as object;
    grantReceiptIdentityOwners.set(identity, receipt);
    const evidence = receipt.evidence;
    const binding: Binding = Object.freeze({
      ...evidence.binding,
      scope: freezeGrantResource(evidence.binding.scope),
    });
    const assurance = Object.freeze({ ...evidence.assurance });
    return Object.freeze({
      identity,
      contribution: evidence.contribution,
      binding,
      consistency: assurance.consistency,
      dataAsOf: assurance.dataAsOf,
      ...(assurance.revision === undefined ? {} : { revision: assurance.revision }),
    });
  });
  return Object.freeze({
    request,
    action: request.action as Action,
    context: request.context,
    resource,
    receipts: Object.freeze(receipts),
  });
}
function confirmationUsesSelectedReceipts<Context, Action extends string, Resource>(
  binding: ActionGrantConfirmationBinding<Context, Action, Resource>,
  selected: readonly Receipt[],
): boolean {
  return binding.receipts.length === selected.length
    && binding.receipts.every((receipt, index) => grantReceiptIdentityOwners.get(receipt.identity) === selected[index]);
}
function sameScope(left: Scope, right: Scope): boolean {
  const leftKeys = Reflect.ownKeys(left);
  const rightKeys = Reflect.ownKeys(right);
  return leftKeys.length === rightKeys.length && leftKeys.every((key) =>
    typeof key === "string" && Object.prototype.hasOwnProperty.call(right, key) && left[key] === right[key]
  );
}
function sameBinding(expected: Binding, actual: Binding): boolean {
  return expected.subjectId === actual.subjectId
    && expected.partitionKey === actual.partitionKey
    && expected.action === actual.action
    && sameScope(expected.scope, actual.scope);
}
function copyAcceptance(value: unknown): Acceptance {
  const record = recordCopy(value, ["consistency", "maxAgeMs"], "Acceptance requirements");
  if ((record.consistency !== "snapshot" && record.consistency !== "current")
    || typeof record.maxAgeMs !== "number" || !Number.isSafeInteger(record.maxAgeMs) || record.maxAgeMs < 0) {
    fault("Acceptance requirements need a supported consistency and non-negative safe maxAgeMs");
  }
  return { consistency: record.consistency, maxAgeMs: record.maxAgeMs };
}
function copyDomains(value: unknown, label: string, expectedLength?: number): string[] {
  if (Array.isArray(value) && expectedLength !== undefined && value.length !== expectedLength) {
    fault("Source recognitionDomains do not match their declaration");
  }
  return stringArray(value, label, true, true);
}
function dataStatus(value: unknown, label: string): unknown {
  if (!isRecord(value)) fault(`${label} returned a malformed result`);
  const descriptor = Object.getOwnPropertyDescriptor(value, "status");
  if (!descriptor || !("value" in descriptor)) fault(`${label} status must be an own data property`);
  return descriptor.value;
}
function readGrantObservation<Context, Action extends string, Resource>(
  value: unknown,
): ActionGrantObservation<Context, Action, Resource> {
  const result = recordCopy(value, ["status", "code", "confirmCurrent"], "Action grant observation");
  if (result.status === "match" || result.status === "no-match") {
    if (Reflect.ownKeys(result).length !== 2 || typeof result.confirmCurrent !== "function") {
      fault("A grant match or non-match requires a synchronous confirmCurrent function");
    }
    return { status: result.status, confirmCurrent: result.confirmCurrent as CurrentConfirmation<Context, Action, Resource> };
  }
  if (result.status === "deny") {
    if (Reflect.ownKeys(result).length !== 1) fault("Denied action grant observation contains unsupported fields");
    return { status: "deny" };
  }
  if (result.status === "unavailable") {
    if (Reflect.ownKeys(result).length !== 2 || typeof result.code !== "string" || result.code.length === 0) {
      fault("Unavailable shared observation requires a code and no extra fields");
    }
    return { status: "unavailable", code: result.code };
  }
  if (result.status === "grant-unavailable") {
    if (Reflect.ownKeys(result).length !== 3 || typeof result.code !== "string" || result.code.length === 0
      || typeof result.confirmCurrent !== "function") {
      fault("Unavailable optional grant input requires a code and confirmCurrent function");
    }
    return {
      status: "grant-unavailable",
      code: result.code,
      confirmCurrent: result.confirmCurrent as CurrentConfirmation<Context, Action, Resource>,
    };
  }
  fault("Action grant observation returned an unknown status");
}
function readGrantConfirmation(value: unknown): ActionGrantConfirmation {
  if (value instanceof Promise) {
    try {
      void Promise.prototype.then.call(value, undefined, () => undefined);
    } catch {
      // The result is still rejected below as a synchronous-contract violation.
    }
    fault("Action grant confirmation must be synchronous");
  }
  try {
    return readGrantConfirmationRecord(value);
  } catch (error) {
    if (error instanceof ComposeContractFault) throw error;
    fault("Action grant confirmation is malformed");
  }
}
function readGrantConfirmationRecord(value: unknown): ActionGrantConfirmation {
  const result = recordCopy(value, ["status", "code"], "Action grant confirmation");
  if (result.status === "confirmed") {
    if (Reflect.ownKeys(result).length !== 1) fault("Confirmed grant observation contains unsupported fields");
    return { status: "confirmed" };
  }
  if (result.status === "shared-unavailable" || result.status === "evidence-unavailable" || result.status === "grant-unavailable") {
    if (Reflect.ownKeys(result).length !== 2 || typeof result.code !== "string" || result.code.length === 0) {
      fault("Unavailable grant confirmation requires a code");
    }
    return { status: result.status, code: result.code };
  }
  fault("Action grant confirmation returned an unknown status");
}
function validateSnapshot(snapshot: AuthorizationSnapshot, query: SourceQuery<unknown>): void {
  try {
    evaluate({ action: query.action, snapshot, at: query.startedAt, scope: query.scope });
  } catch (error) {
    if (error instanceof AuthorizationFault) fault(error.message);
    throw error;
  }
}
function validatePlanResolution(value: unknown, plan: EvidencePlan<unknown>, query: SourceQuery<unknown>, budget = snapshotBudget()): PlanResolution {
  const status = dataStatus(value, "Evidence plan");
  if (!isRecord(value)) fault("Evidence plan returned a malformed result");
  if (status === "miss") {
    assertKeys(value, ["status"], "Miss result");
    return { status: "miss" };
  }
  if (status === "unavailable") {
    const result = recordCopy(value, ["status", "code"], "Unavailable result");
    if (typeof result.code !== "string" || result.code.length === 0) fault("Unavailable result requires a code");
    return { status: "unavailable", code: result.code };
  }
  if (status === "unacceptable") {
    const result = recordCopy(value, ["status", "code"], "Unacceptable result");
    if (result.code !== "assurance-unmet") fault("Unacceptable result has an unsupported code");
    return { status: "unacceptable", code: "assurance-unmet" };
  }
  if (status !== "complete") fault("Evidence plan returned an unknown status");
  const result = recordCopy(value, ["status", "selected"], "Complete plan result");
  const selected: unknown = result.selected;
  if (!Array.isArray(selected) || Object.getPrototypeOf(selected) !== Array.prototype
    || selected.length !== plan.contributions.length || selected.length === 0) {
    fault("Complete plan result must select exactly one receipt for every declared contribution");
  }
  for (const key of Reflect.ownKeys(selected)) {
    if (key !== "length" && (typeof key !== "string" || !/^(0|[1-9][0-9]*)$/u.test(key) || Number(key) >= selected.length)) {
      fault("Selected evidence receipts contain unsupported array properties");
    }
  }
  const selectedContributions = new Set<string>();
  const selectedDomains = new Set<string>();
  const receipts: Receipt[] = [];
  for (let index = 0; index < selected.length; index += 1) {
    const descriptor = Object.getOwnPropertyDescriptor(selected, String(index));
    if (!descriptor || !("value" in descriptor)) fault("Selected evidence receipts cannot contain holes or accessors");
    const receipt = recordCopy(descriptor.value, ["evidence", "requirements"], "Evidence receipt");
    const evidenceRecord = recordCopy(receipt.evidence, ["status", "binding", "contribution", "recognitionDomains", "snapshot", "assurance"], "Source outcome");
    if (typeof evidenceRecord.contribution !== "string" || !plan.contributions.includes(evidenceRecord.contribution)
      || selectedContributions.has(evidenceRecord.contribution)) {
      fault("Evidence plan returned missing, duplicate, or undeclared contribution coverage");
    }
    selectedContributions.add(evidenceRecord.contribution);
    const declaredReceiptDomains = copyDomains(
      evidenceRecord.recognitionDomains,
      "Receipt recognitionDomains",
      plan.contributions.length === 1 ? plan.recognitionDomains.length : undefined,
    );
    const checked = validateCompleteOutcome(receipt.evidence, {
      contribution: evidenceRecord.contribution,
      recognitionDomains: declaredReceiptDomains,
    }, query, budget);
    if (!sameBinding(query, checked.binding)) fault("Evidence plan returned evidence for a different binding");
    validateSnapshot(checked.snapshot, query);
    for (const domain of checked.recognitionDomains) selectedDomains.add(domain);
    const requirements = copyAcceptance(receipt.requirements);
    receipts.push({ evidence: checked, requirements });
  }
  if (selectedContributions.size !== plan.contributions.length
    || selectedDomains.size !== new Set(plan.recognitionDomains).size
    || plan.recognitionDomains.some((domain) => !selectedDomains.has(domain))) {
    fault("Evidence plan receipt set does not exactly cover its declared contributions and recognition domains");
  }
  const actualOrder = receipts.map(({ evidence }) => evidence.contribution);
  if (actualOrder.some((contribution, index) => contribution !== plan.contributions[index])) {
    receipts.sort((left, right) => plan.contributions.indexOf(left.evidence.contribution) - plan.contributions.indexOf(right.evidence.contribution));
  }
  const complete: Extract<PlanResolution, { status: "complete" }> = { status: "complete", selected: receipts };
  remainingBudgetByResolution.set(complete, Object.freeze({ ...budget }));
  return complete;
}
function validateCompleteOutcome(value: unknown, source: Pick<Source<unknown>, "contribution" | "recognitionDomains">, expected: Binding, budget = snapshotBudget()): Extract<SourceOutcome, { status: "complete" }> {
  const record = recordCopy(value, ["status", "binding", "contribution", "recognitionDomains", "snapshot", "assurance"], "Source outcome");
  if (record.status !== "complete") fault("Source outcome is not complete");
  const bindingRecord = recordCopy(record.binding, ["subjectId", "partitionKey", "action", "scope"], "Source binding");
  if (bindingRecord.subjectId !== expected.subjectId || bindingRecord.partitionKey !== expected.partitionKey || bindingRecord.action !== expected.action) {
    fault("Source returned evidence for a different binding");
  }
  const base = { subjectId: expected.subjectId, partitionKey: expected.partitionKey, scope: copyScope(bindingRecord.scope, "Source binding.scope", expected.scope) };
  if (typeof bindingRecord.action !== "string" || bindingRecord.action.length === 0) fault("Source binding requires an action");
  if (record.contribution !== source.contribution) fault("Source contribution does not match its declaration");
  const domains = copyDomains(record.recognitionDomains, "Source recognitionDomains", source.recognitionDomains.length);
  if (domains.some((domain, index) => domain !== source.recognitionDomains[index])) {
    fault("Source recognitionDomains do not match their declaration");
  }
  const snapshot = recordCopy(record.snapshot, ["facts", "knownActions"], "Source snapshot");
  for (const key of ["facts", "knownActions"] as const) {
    const value = snapshot[key];
    if (!Array.isArray(value)) fault("Source snapshot needs facts and knownActions arrays");
    if (value.length > budget[key]) fault("Source snapshot exceeds the maximum array length");
    budget[key] -= value.length;
  }
  const facts = cloneData(snapshot.facts, "Source facts", 0, new WeakSet(), budget);
  const knownActions = cloneData(snapshot.knownActions, "Source knownActions", 0, new WeakSet(), budget);
  const assurance = recordCopy(record.assurance, ["consistency", "dataAsOf", "revision"], "Source assurance");
  if ((assurance.consistency !== "snapshot" && assurance.consistency !== "current")
    || typeof assurance.dataAsOf !== "number" || !Number.isSafeInteger(assurance.dataAsOf)
    || (assurance.revision !== undefined && typeof assurance.revision !== "string")) {
    fault("Source assurance is malformed");
  }
  return {
    status: "complete",
    binding: { ...base, action: bindingRecord.action },
    contribution: record.contribution,
    recognitionDomains: domains,
    snapshot: { facts: facts as AuthorizationSnapshot["facts"], knownActions: knownActions as string[] },
    assurance: {
      consistency: assurance.consistency,
      dataAsOf: assurance.dataAsOf,
      ...(assurance.revision === undefined ? {} : { revision: assurance.revision }),
    },
  };
}
function accepted(evidence: Extract<SourceOutcome, { status: "complete" }>, requirements: Acceptance, at: number): boolean {
  const { consistency, dataAsOf } = evidence.assurance;
  const age = at - dataAsOf;
  return (requirements.consistency === "snapshot" || consistency === "current")
    && age >= 0 && age <= requirements.maxAgeMs;
}
function isConcreteAction(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && !/[\s*]/u.test(value)
    && value.split(".").every((segment) => segment.length > 0);
}
function isRoutePattern(value: string): boolean {
  return value === "*" || (value.endsWith(".*") && isConcreteAction(value.slice(0, -2)));
}
function patternMatches(action: string, pattern: string): boolean {
  if (pattern === "*") return true;
  if (pattern.endsWith(".*")) return action.startsWith(pattern.slice(0, -1));
  return action === pattern;
}
function routeSpecificity(pattern: string): number {
  return pattern === "*" ? 0 : pattern.length;
}
export function accept<Context>(source: Source<Context>, requirements: Acceptance): EvidencePlan<Context> {
  const config = recordCopy(source, ["contribution", "recognitionDomains", "resolve"], "Source");
  if (typeof config.contribution !== "string" || config.contribution.length === 0 || typeof config.resolve !== "function") {
    fault("Source needs a contribution name and resolve function");
  }
  const contribution = config.contribution;
  const resolver = config.resolve as Source<Context>["resolve"];
  const domains = copyDomains(config.recognitionDomains, "Source recognitionDomains");
  const acceptance = copyAcceptance(requirements);
  const receiver = Object.freeze({ contribution, recognitionDomains: Object.freeze([...domains]), resolve: resolver });
  return {
    contributions: Object.freeze([contribution]),
    recognitionDomains: Object.freeze([...domains]),
    resolve: async (query) => {
      const outcome: unknown = await resolver.call(receiver, query);
      if (!isRecord(outcome)) fault("Source returned a malformed outcome");
      const status = dataStatus(outcome, "Source outcome");
      if (status === "miss") {
        assertKeys(outcome, ["status"], "Miss outcome");
        return { status: "miss" };
      }
      if (status === "unavailable") {
        const result = recordCopy(outcome, ["status", "code"], "Unavailable outcome");
        if (typeof result.code !== "string" || result.code.length === 0) fault("Unavailable outcome requires a code");
        return { status: "unavailable", code: result.code };
      }
      if (status !== "complete") fault("Source returned an unknown outcome status");
      const evidence = validateCompleteOutcome(outcome, { contribution, recognitionDomains: domains }, query);
      if (!sameBinding(query, evidence.binding)) fault("Source returned evidence for a different binding");
      const receiptRequirements = copyAcceptance(acceptance);
      validateSnapshot(evidence.snapshot, query);
      return { status: "complete", selected: [{ evidence, requirements: receiptRequirements }] };
    },
  };
}

type UnavailablePolicy = "stop" | "continue";

function capturePlan<Context>(value: EvidencePlan<Context>): EvidencePlan<Context> {
  const record = recordCopy(value, ["contributions", "recognitionDomains", "resolve"], "Evidence plan");
  if (typeof record.resolve !== "function") fault("Evidence plan needs a resolve function");
  const contributions = stringArray(record.contributions, "Evidence plan contributions", true, true);
  const recognitionDomains = copyDomains(record.recognitionDomains, "Evidence plan recognitionDomains");
  if (contributions.length === 0) fault("Evidence plan contributions cannot be empty");
  const resolve = record.resolve as EvidencePlan<Context>["resolve"];
  const receiver = Object.freeze({
    contributions: Object.freeze([...contributions]),
    recognitionDomains: Object.freeze([...recognitionDomains]),
    resolve,
  });
  return {
    contributions: [...contributions],
    recognitionDomains: [...recognitionDomains],
    resolve: (query) => resolve.call(receiver, query),
  };
}
function sameNames(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((name) => right.includes(name));
}

export function fallback<Context>(plans: readonly EvidencePlan<Context>[], options: { readonly onUnavailable?: UnavailablePolicy } = {}): EvidencePlan<Context> {
  const capturedOptions = recordCopy(options, ["onUnavailable"], "Fallback options");
  const onUnavailable = capturedOptions.onUnavailable ?? "stop";
  if (onUnavailable !== "stop" && onUnavailable !== "continue") fault("Fallback onUnavailable must be stop or continue");
  if (!Array.isArray(plans) || Object.getPrototypeOf(plans) !== Array.prototype || plans.length === 0) {
    fault("Fallback requires a nonempty plain array of plans");
  }
  for (const key of Reflect.ownKeys(plans)) {
    if (key !== "length" && (typeof key !== "string" || !/^(0|[1-9][0-9]*)$/u.test(key) || Number(key) >= plans.length)) {
      fault("Fallback plans contain unsupported array properties");
    }
  }
  const captured: EvidencePlan<Context>[] = [];
  for (let index = 0; index < plans.length; index += 1) {
    const descriptor = Object.getOwnPropertyDescriptor(plans, String(index));
    if (!descriptor || !("value" in descriptor)) fault("Fallback plans cannot contain holes or accessors");
    captured.push(capturePlan(descriptor.value));
  }
  const first = captured[0]!;
  for (const plan of captured.slice(1)) {
    if (!sameNames(first.contributions, plan.contributions) || !sameNames(first.recognitionDomains, plan.recognitionDomains)) {
      fault("Fallback alternatives must declare identical contribution and recognition coverage");
    }
  }
  const contributions = [...first.contributions];
  const recognitionDomains = [...first.recognitionDomains];
  return {
    contributions,
    recognitionDomains,
    resolve: async (query) => {
      let sawUnacceptable = false;
      let unavailableCode: string | undefined;
      for (const plan of captured) {
        if (query.signal?.aborted) return { status: "miss" };
        const result = validatePlanResolution(await plan.resolve(query), plan as EvidencePlan<unknown>, query as SourceQuery<unknown>);
        if (result.status === "complete") {
          const at = query.currentTime?.() ?? query.startedAt;
          if (query.signal?.aborted) return { status: "miss" };
          if (result.selected.every((receipt) => accepted(receipt.evidence, receipt.requirements, at))) return result;
          sawUnacceptable = true;
          continue;
        }
        if (result.status === "unavailable") {
          unavailableCode ??= result.code;
          if (onUnavailable === "stop") return result;
        } else if (result.status === "unacceptable") sawUnacceptable = true;
      }
      if (unavailableCode !== undefined) return { status: "unavailable", code: unavailableCode };
      if (sawUnacceptable) return { status: "unacceptable", code: "assurance-unmet" };
      return { status: "miss" };
    },
  };
}

export function all<Context>(plans: Readonly<Record<string, EvidencePlan<Context>>>): EvidencePlan<Context> {
  if (!isRecord(plans)) fault("All contributors must be a plain object");
  const entries = Object.entries(recordCopy(plans, Object.keys(plans), "All contributors"));
  if (entries.length === 0) fault("All requires at least one contributor");
  const captured = entries.map(([name, plan]) => {
    if (name.length === 0) fault("Contributor names cannot be empty");
    return [name, capturePlan(plan as EvidencePlan<Context>)] as const;
  });
  const contributions: string[] = [];
  const recognitionDomains: string[] = [];
  const seen = new Set<string>();
  for (const [, plan] of captured) {
    for (const contribution of plan.contributions) {
      if (seen.has(contribution)) fault("All contributors must have disjoint contribution sets");
      seen.add(contribution);
      contributions.push(contribution);
    }
    for (const domain of plan.recognitionDomains) if (!recognitionDomains.includes(domain)) recognitionDomains.push(domain);
  }
  stringArray(contributions, "All contributions", true, true);
  copyDomains(recognitionDomains, "All recognitionDomains");
  return {
    contributions,
    recognitionDomains,
    resolve: async (query) => {
      const selected: Receipt[] = [];
      const budget = snapshotBudget();
      let sawMiss = false;
      let sawUnacceptable = false;
      let unavailableCode: string | undefined;
      for (const [, plan] of captured) {
        if (query.signal?.aborted) return { status: "miss" };
        const result = validatePlanResolution(await plan.resolve(query), plan as EvidencePlan<unknown>, query as SourceQuery<unknown>, budget);
        if (result.status === "complete") selected.push(...result.selected);
        else if (result.status === "unavailable") unavailableCode ??= result.code;
        else if (result.status === "unacceptable") sawUnacceptable = true;
        else sawMiss = true;
      }
      if (selected.length > 0) {
        const at = query.currentTime?.() ?? query.startedAt;
        if (selected.some((receipt) => !accepted(receipt.evidence, receipt.requirements, at))) sawUnacceptable = true;
      }
      if (unavailableCode !== undefined) return { status: "unavailable", code: unavailableCode };
      if (sawUnacceptable) return { status: "unacceptable", code: "assurance-unmet" };
      if (sawMiss || query.signal?.aborted) return { status: "miss" };
      return { status: "complete", selected };
    },
  };
}

export function createAuthorizer<
  Context,
  const Levels extends readonly string[],
  const Actions extends Record<string, unknown>,
  const Routes extends object = {},
>(config: {
  readonly policy: RiskRegistration<Levels>;
  readonly bindContext: (context: Context) => ContextBinding;
  readonly actions: Actions & { readonly [Key in keyof Actions]: CheckedAction<NoInfer<Context>, NoInfer<Levels[number]>, Actions[Key], Key & string> };
  readonly routes?: Routes
    & (keyof Routes extends never ? Readonly<Record<string, ActionBase<NoInfer<Context>, NoInfer<Levels[number]>> & WithoutGrant & { readonly condition?: unknown }>> : unknown)
    & { readonly [Key in keyof Routes]: CheckedAction<NoInfer<Context>, NoInfer<Levels[number]>, Routes[Key], Key & string> & WithoutGrant };
  readonly clock?: () => number;
}): Authorizer<Context, Actions> {
  const root = recordCopy(config, ["policy", "bindContext", "actions", "routes", "clock"], "Authorizer configuration");
  if (typeof root.bindContext !== "function") fault("bindContext must be a function");
  const bindContext = root.bindContext as (context: Context) => ContextBinding;
  const policy = root.policy;
  if (!isRecord(policy)) fault("Authorizer policy must be an object");
  const policyRecord = recordCopy(policy, ["riskLevels", "defaults", "risk", "byRisk"], "Authorizer policy");
  const policyCopy = cloneData(policyRecord, "Authorizer policy") as Record<string, unknown>;
  const levels = stringArray(policyCopy.riskLevels, "Policy riskLevels");
  if (levels.length === 0) fault("Policy riskLevels cannot be empty");
  if (!isRecord(root.actions)) fault("Authorizer actions must be an object");
  const actions = recordCopy(root.actions, Object.keys(root.actions), "Authorizer actions");
  if (root.routes !== undefined && !isRecord(root.routes)) fault("Authorizer routes must be an object");
  const routes = root.routes === undefined ? {} : recordCopy(root.routes, Object.keys(root.routes), "Authorizer routes");
  if (Object.keys(actions).length === 0 && Object.keys(routes).length === 0) fault("Authorizer requires at least one action or route");
  const clock = root.clock ?? Date.now;
  if (typeof clock !== "function") fault("Authorizer clock must be a function");
  let lastClockSample: number | undefined;
  const sampleClock = (): number => {
    const sample: unknown = clock();
    if (typeof sample !== "number" || !Number.isSafeInteger(sample)) {
      fault("Authorizer clock must return safe integer epoch milliseconds");
    }
    if (lastClockSample !== undefined && sample < lastClockSample) {
      fault("Authorizer clock moved backwards");
    }
    lastClockSample = sample;
    return sample;
  };

  const validateDefinition = (key: string, value: unknown, isRoute: boolean): ActionConfig<Context, Levels[number]> => {
    if (isRoute ? !isRoutePattern(key) : !isConcreteAction(key)) fault("Action or route key is malformed");
    const definition = recordCopy(value, ["source", "recognitionRequirements", "policy", "guards", "condition", "grant"], "Action definition");
    const sourcePlan = recordCopy(definition.source, ["contributions", "recognitionDomains", "resolve"], "Evidence plan");
    if (typeof sourcePlan.resolve !== "function") fault("Action source must be an evidence plan");
    const resolvePlan = sourcePlan.resolve as EvidencePlan<Context>["resolve"];
    const requirements = copyDomains(definition.recognitionRequirements, "recognitionRequirements");
    const contributions = stringArray(sourcePlan.contributions, "Evidence plan contributions", true, true);
    if (contributions.length === 0) fault("Evidence plans require at least one contribution");
    const planDomains = copyDomains(sourcePlan.recognitionDomains, "Evidence plan recognitionDomains");
    const planReceiver = Object.freeze({
      contributions: Object.freeze([...contributions]),
      recognitionDomains: Object.freeze([...planDomains]),
      resolve: resolvePlan,
    });
    const isolatedPlan: EvidencePlan<Context> = {
      contributions: [...contributions],
      recognitionDomains: [...planDomains],
      resolve: (query) => resolvePlan.call(planReceiver, query),
    };
    const coveredDomains = new Set(planDomains);
    if (requirements.some((domain) => !coveredDomains.has(domain))) fault("Evidence plan does not cover required recognition domains");
    if (definition.policy !== undefined) {
      const actionPolicy = recordCopy(definition.policy, ["risk", "unknownPermissions"], "Action policy");
      if (actionPolicy.risk !== undefined && (typeof actionPolicy.risk !== "string" || !levels.includes(actionPolicy.risk))) {
        fault("Action policy risk is not registered by policy.riskLevels");
      }
      if (actionPolicy.unknownPermissions !== undefined
        && actionPolicy.unknownPermissions !== "deny" && actionPolicy.unknownPermissions !== "allow-if-wildcard-granted") {
        fault("Action policy has an unsupported unknownPermissions behavior");
      }
    }
    let guards: readonly Guard<Context>[] | undefined;
    if (definition.guards !== undefined) {
      if (!Array.isArray(definition.guards) || Object.getPrototypeOf(definition.guards) !== Array.prototype) fault("Action guards must be a plain array");
      const values: Guard<Context>[] = [];
      for (const key of Reflect.ownKeys(definition.guards)) {
        if (key !== "length" && (typeof key !== "string" || !/^(0|[1-9][0-9]*)$/u.test(key) || Number(key) >= definition.guards.length)) {
          fault("Action guards contain unsupported array properties");
        }
      }
      for (let index = 0; index < definition.guards.length; index += 1) {
        const descriptor = Object.getOwnPropertyDescriptor(definition.guards, String(index));
        if (!descriptor || !("value" in descriptor) || typeof descriptor.value !== "function") fault("Action guards must contain function data properties without holes");
        values.push(descriptor.value as Guard<Context>);
      }
      guards = values;
    }
    let condition: ResourceCondition<Context, unknown> | null | undefined;
    if (definition.condition === null) condition = null;
    else if (definition.condition !== undefined) {
      const checked = recordCopy(definition.condition, ["validate", "test"], "Resource condition");
      if (typeof checked.validate !== "function" || typeof checked.test !== "function") fault("Resource condition needs validate and test functions");
      condition = { validate: checked.validate as (value: unknown) => value is unknown, test: checked.test as ResourceCondition<Context, unknown>["test"] };
    }
    let grant: ActionGrantRule<Context, string, unknown> | undefined;
    if (Object.prototype.hasOwnProperty.call(definition, "grant")) {
      if (definition.grant === undefined) fault("Action grant rule cannot be undefined");
      if (isRoute || Object.prototype.hasOwnProperty.call(definition, "condition")) {
        fault("Exact-action grant rules require one joint observation and cannot use a separate condition or route");
      }
      const checked = recordCopy(definition.grant, ["action", "validate", "observe"], "Action grant rule");
      if (checked.action !== key || !isConcreteAction(key)) fault("Action grant rule must match its exact registry key");
      if (typeof checked.validate !== "function" || typeof checked.observe !== "function") {
        fault("Action grant rule needs validate and observe functions");
      }
      grant = {
        action: key,
        validate: checked.validate as (value: unknown) => value is unknown,
        observe: checked.observe as ActionGrantRule<Context, string, unknown>["observe"],
      };
    }
    if (grant !== undefined && (guards?.length ?? 0) > 0) {
      fault("Exact-action grant rules cannot combine with standalone guards");
    }
    const isolated = {
      source: isolatedPlan,
      recognitionRequirements: [...requirements],
      ...(guards === undefined ? {} : { guards: [...guards] }),
      ...(condition === undefined ? {} : { condition }),
      ...(grant === undefined ? {} : { grant }),
      ...(definition.policy === undefined ? {} : { policy: cloneData(definition.policy, "Action policy") }),
    };
    return isolated as unknown as ActionConfig<Context, Levels[number]>;
  };
  const checkedActions = new Map<string, ActionConfig<Context, Levels[number]>>();
  for (const [key, value] of Object.entries(actions)) checkedActions.set(key, validateDefinition(key, value, false));
  const checkedRoutes = new Map<string, ActionConfig<Context, Levels[number]>>();
  for (const [key, value] of Object.entries(routes)) checkedRoutes.set(key, validateDefinition(key, value, true));
  for (const [action, definition] of checkedActions) {
    if (definition.grant === undefined) continue;
    let overlapsResourceRoute = false;
    for (const [pattern, route] of checkedRoutes) {
      if (!patternMatches(action, pattern)) continue;
      if ((route.guards?.length ?? 0) > 0) fault("Exact-action grant rules cannot inherit standalone guards");
      if (route.condition !== undefined && route.condition !== null) overlapsResourceRoute = true;
    }
    if (overlapsResourceRoute) fault("Exact-action grant rules cannot overlap a route with a resource condition");
  }
  const representative = (pattern: string): string => pattern === "*" ? "__route_probe" : pattern.endsWith(".*") ? `${pattern.slice(0, -2)}.__route_probe` : pattern;
  const assertNoShadow = (key: string, selected: ActionConfig<Context, Levels[number]>): void => {
    const ancestors = [...checkedRoutes].filter(([pattern, definition]) =>
      pattern !== key && (!isRoutePattern(key) || routeSpecificity(pattern) < routeSpecificity(key))
      && patternMatches(isRoutePattern(key) ? representative(key) : key, pattern)
      && (definition.guards !== undefined || (definition.condition !== undefined && definition.condition !== null)));
    for (const [, broader] of ancestors) {
      if (broader.guards !== undefined && selected.guards === undefined) fault("Narrower definition must explicitly declare guards to shadow a guarded route");
      if (broader.condition !== undefined && broader.condition !== null && selected.condition === undefined) fault("Narrower definition must explicitly declare a condition to shadow a resource route");
    }
  };
  for (const [key, definition] of checkedRoutes) assertNoShadow(key, definition);
  for (const [key, definition] of checkedActions) assertNoShadow(key, definition);
  const policyProbe = {
    action: "mizan.compose.validation",
    at: 0,
    snapshot: { facts: [], knownActions: [] },
    policy: policyCopy,
  };
  try {
    evaluate(policyProbe as never);
    for (const [key, definition] of [...checkedActions, ...checkedRoutes]) {
      evaluate({
        ...policyProbe,
        action: isConcreteAction(key) ? key : "mizan.compose.validation",
        ...(definition.policy === undefined ? {} : { actionPolicy: definition.policy }),
      } as never);
    }
  } catch (error) {
    fault(`Authorizer policy is invalid: ${error instanceof Error ? error.message : String(error)}`);
  }

  return {
    forContext(context: Context, options = {}) {
      const opts = recordCopy(options, ["signal"], "forContext options");
      const signal = opts.signal as CancellationSignal | undefined;
      if (signal !== undefined && (typeof signal !== "object" || signal === null || typeof signal.aborted !== "boolean")) {
        fault("Cancellation signal is malformed");
      }
      const boundContext = context;
      const base = copyBinding(bindContext(boundContext), "Context binding");
      const run = async (action: string, resource?: unknown, hasResource = false): Promise<Decision> => {
        if (!isConcreteAction(action)) fault("Action must be a concrete key");
        const exact = checkedActions.get(action);
        const selectedRoute = exact ? undefined : [...checkedRoutes.keys()]
          .filter((pattern) => patternMatches(action, pattern))
          .sort((left, right) => routeSpecificity(right) - routeSpecificity(left))[0];
        const definition = exact ?? (selectedRoute === undefined ? undefined : checkedRoutes.get(selectedRoute));
        if (!definition) return { outcome: "deny", code: "unrouted-action" };
        const cancelled = (): boolean => signal?.aborted === true;
        if (cancelled()) return { outcome: "indeterminate", code: "cancelled" };
        const condition = definition.condition as ResourceCondition<Context, unknown> | null | undefined;
        const grant = definition.grant;
        let grantResource: unknown;
        if (grant !== undefined) {
          if (!hasResource) fault("A valid resource is required for this action");
          grantResource = freezeGrantResource(resource);
          if (grant.validate(grantResource) !== true) fault("A valid resource is required for this action");
        } else if (condition !== undefined && condition !== null) {
          if (!hasResource || condition.validate(resource) !== true) fault("A valid resource is required for this action");
        } else if (hasResource) fault("This action does not accept a resource");
        const startedAt = sampleClock();
        const query: SourceQuery<Context> = Object.freeze({
          ...base, scope: Object.freeze({ ...base.scope }), action, context: boundContext, startedAt, currentTime: sampleClock,
          ...(signal === undefined ? {} : { signal }),
        });
        if (cancelled()) return { outcome: "indeterminate", code: "cancelled" };
        const guardDeadlines: number[] = [];
        const checkGuards = async (): Promise<Decision | undefined> => {
          for (const guard of definition.guards ?? []) {
            if (cancelled()) return { outcome: "indeterminate", code: "cancelled" };
            let rawGuard: unknown;
            try {
              rawGuard = await guard(query);
            } catch (error) {
              if (cancelled()) return { outcome: "indeterminate", code: "cancelled" };
              throw error;
            }
            const checked = readGuardOutcome(rawGuard);
            if (cancelled()) return { outcome: "indeterminate", code: "cancelled" };
            const guardAt = sampleClock();
            if (cancelled()) return { outcome: "indeterminate", code: "cancelled" };
            if (guardDeadlines.some((deadline) => guardAt >= deadline)) return { outcome: "indeterminate", code: "guard-expired" };
            if (checked.status === "pass") {
              if (checked.validUntil !== undefined && guardAt >= checked.validUntil) return { outcome: "indeterminate", code: "guard-expired" };
              if (checked.validUntil !== undefined) guardDeadlines.push(checked.validUntil);
              continue;
            }
            if (checked.status === "deny") return { outcome: "deny", code: "guard-denied" };
            return { outcome: "indeterminate", code: "guard-unavailable" };
          }
          return undefined;
        };
        const initialGuardDecision = await checkGuards();
        if (cancelled()) return { outcome: "indeterminate", code: "cancelled" };
        if (initialGuardDecision) return initialGuardDecision;
        let raw: unknown;
        try {
          raw = await definition.source.resolve({ ...query, scope: Object.freeze({ ...query.scope }) });
        } catch (error) {
          if (cancelled() && !(error instanceof ComposeContractFault)) return { outcome: "indeterminate", code: "cancelled" };
          throw error;
        }
        const result = validatePlanResolution(raw, definition.source as EvidencePlan<unknown>, query as SourceQuery<unknown>);
        if (cancelled()) return { outcome: "indeterminate", code: "cancelled" };
        const at = sampleClock();
        if (cancelled()) return { outcome: "indeterminate", code: "cancelled" };
        if (guardDeadlines.some((deadline) => at >= deadline)) return { outcome: "indeterminate", code: "guard-expired" };
        let evaluatedAt = at;
        if ((definition.guards?.length ?? 0) > 0) {
          const acquiredGuardDecision = await checkGuards();
          if (acquiredGuardDecision) return acquiredGuardDecision;
          evaluatedAt = sampleClock();
        }
        if (cancelled()) return { outcome: "indeterminate", code: "cancelled" };
        if (guardDeadlines.some((deadline) => evaluatedAt >= deadline)) return { outcome: "indeterminate", code: "guard-expired" };
        if (result.status === "miss") return { outcome: "indeterminate", code: "evidence-incomplete" };
        if (result.status === "unavailable") return { outcome: "indeterminate", code: "evidence-unavailable" };
        if (result.status === "unacceptable") return { outcome: "indeterminate", code: result.code };
        const facts = result.selected.flatMap((receipt) => receipt.evidence.snapshot.facts);
        const knownActions = result.selected.flatMap((receipt) => receipt.evidence.snapshot.knownActions);
        if (exact) knownActions.push(action);
        const snapshot = { facts, knownActions };
        const evaluateAt = (at: number, selectedSnapshot = snapshot): CoreDecision => evaluate({
          action, snapshot: selectedSnapshot, at, scope: base.scope, policy: policyCopy as never,
          ...(definition.policy === undefined ? {} : { actionPolicy: definition.policy }),
        } as never);
        const initialDecision = evaluateAt(evaluatedAt);
        if (result.selected.some((receipt) => !accepted(receipt.evidence, receipt.requirements, evaluatedAt))) return { outcome: "indeterminate", code: "assurance-unmet" };
        if (grant !== undefined) {
          if (initialDecision.outcome === "deny" && initialDecision.code !== "no-applicable-grant") return initialDecision;
          const frozenResource = grantResource;
          const confirmation = grantConfirmationBinding<Context, string, unknown>(query, frozenResource, result.selected);
          let rawObservation: unknown;
          try {
            rawObservation = await grant.observe(Object.freeze({
              action,
              context: boundContext,
              resource: frozenResource,
              confirmation,
              ...(signal === undefined ? {} : { signal }),
            }));
          } catch (error) {
            if (cancelled()) return { outcome: "indeterminate", code: "cancelled" };
            throw error;
          }
          const observation = readGrantObservation<Context, string, unknown>(rawObservation);
          if (cancelled()) return { outcome: "indeterminate", code: "cancelled" };
          if (observation.status === "deny") return { outcome: "deny", code: "condition-denied" };
          if (observation.status === "unavailable") return { outcome: "indeterminate", code: "condition-unavailable" };
          if (confirmation.request !== query || confirmation.action !== action || confirmation.context !== boundContext
            || confirmation.resource !== frozenResource || !confirmationUsesSelectedReceipts(confirmation, result.selected)) {
            fault("Action grant confirmation is not bound to this request and selected evidence");
          }
          let rawConfirmation: unknown;
          try {
            rawConfirmation = observation.confirmCurrent(confirmation);
          } catch (error) {
            if (cancelled()) return { outcome: "indeterminate", code: "cancelled" };
            throw error;
          }
          const currentConfirmation = readGrantConfirmation(rawConfirmation);
          if (cancelled()) return { outcome: "indeterminate", code: "cancelled" };
          const finalAt = sampleClock();
          if (cancelled()) return { outcome: "indeterminate", code: "cancelled" };
          if (guardDeadlines.some((deadline) => finalAt >= deadline)) return { outcome: "indeterminate", code: "guard-expired" };
          if (result.selected.some((receipt) => !accepted(receipt.evidence, receipt.requirements, finalAt))) {
            return { outcome: "indeterminate", code: "assurance-unmet" };
          }
          // The retained inputs are unchanged; only a new clock sample can change this decision.
          const currentDecision = finalAt === evaluatedAt ? initialDecision : evaluateAt(finalAt);
          if (currentDecision.outcome === "deny" && currentDecision.code === "explicit-deny") return currentDecision;
          if (currentConfirmation.status === "shared-unavailable") return { outcome: "indeterminate", code: "condition-unavailable" };
          if (currentConfirmation.status === "evidence-unavailable") return { outcome: "indeterminate", code: "evidence-unavailable" };
          if (currentConfirmation.status === "grant-unavailable") {
            return currentDecision.outcome === "allow"
              ? currentDecision
              : { outcome: "indeterminate", code: "grant-unavailable" };
          }
          if (observation.status === "grant-unavailable") {
            return currentDecision.outcome === "allow"
              ? currentDecision
              : { outcome: "indeterminate", code: "grant-unavailable" };
          }
          if (observation.status === "no-match" || currentDecision.outcome === "allow") return currentDecision;
          if (!grantCandidateFitsBudget(result, action, base.scope)) {
            return { outcome: "indeterminate", code: "grant-unavailable" };
          }
          const candidateSnapshot = {
            facts: [...facts, { permission: action, effect: "grant" as const, scope: base.scope }],
            knownActions,
          };
          return evaluateAt(finalAt, candidateSnapshot);
        }
        if (initialDecision.outcome !== "allow" || condition === undefined || condition === null) return initialDecision;
        let rawCondition: unknown;
        try {
          rawCondition = await condition.test(boundContext, resource);
        } catch (error) {
          if (cancelled()) return { outcome: "indeterminate", code: "cancelled" };
          throw error;
        }
        const checkedCondition = readConditionOutcome(rawCondition);
        if (cancelled()) return { outcome: "indeterminate", code: "cancelled" };
        if (checkedCondition.status === "deny") return { outcome: "deny", code: "condition-denied" };
        if (checkedCondition.status === "unavailable") return { outcome: "indeterminate", code: "condition-unavailable" };
        if (cancelled()) return { outcome: "indeterminate", code: "cancelled" };
        const finalGuardsRan = (definition.guards?.length ?? 0) > 0;
        if (finalGuardsRan) {
          const finalGuardDecision = await checkGuards();
          if (finalGuardDecision) return finalGuardDecision;
        }
        const finalAt = sampleClock();
        if (cancelled()) return { outcome: "indeterminate", code: "cancelled" };
        if (guardDeadlines.some((deadline) => finalAt >= deadline)) return { outcome: "indeterminate", code: "guard-expired" };
        if (result.selected.some((receipt) => !accepted(receipt.evidence, receipt.requirements, finalAt))) return { outcome: "indeterminate", code: "assurance-unmet" };
        const finalDecision = evaluateAt(finalAt);
        if (finalDecision.outcome !== "allow" || !finalGuardsRan) return finalDecision;
        let rawFinalCondition: unknown;
        try {
          rawFinalCondition = await condition.test(boundContext, resource);
        } catch (error) {
          if (cancelled()) return { outcome: "indeterminate", code: "cancelled" };
          throw error;
        }
        const checkedFinalCondition = readConditionOutcome(rawFinalCondition);
        if (cancelled()) return { outcome: "indeterminate", code: "cancelled" };
        if (checkedFinalCondition.status === "deny") return { outcome: "deny", code: "condition-denied" };
        if (checkedFinalCondition.status === "unavailable") return { outcome: "indeterminate", code: "condition-unavailable" };
        const afterConditionAt = sampleClock();
        if (cancelled()) return { outcome: "indeterminate", code: "cancelled" };
        if (guardDeadlines.some((deadline) => afterConditionAt >= deadline)) return { outcome: "indeterminate", code: "guard-expired" };
        if (result.selected.some((receipt) => !accepted(receipt.evidence, receipt.requirements, afterConditionAt))) return { outcome: "indeterminate", code: "assurance-unmet" };
        return evaluateAt(afterConditionAt);
      };
      return {
        can: async (...args: ActionCalls<Actions>) => (await run(args[0], args[1], args.length > 1)).outcome === "allow",
        decide: (...args: ActionCalls<Actions>) => run(args[0], args[1], args.length > 1),
        decideDynamic: (input: { readonly action: string; readonly resource?: unknown }) => {
          const dynamic = recordCopy(input, ["action", "resource"], "Dynamic decision input");
          if (!isConcreteAction(dynamic.action)) fault("Dynamic action must be a concrete key");
          return run(dynamic.action, dynamic.resource, Object.prototype.hasOwnProperty.call(dynamic, "resource"));
        },
      };
    },
  } as Authorizer<Context, Actions>;
}
