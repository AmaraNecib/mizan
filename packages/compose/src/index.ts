import {
  evaluate,
  AuthorizationFault,
  type ActionPolicy,
  type AuthorizationPolicy,
  type AuthorizationSnapshot,
  type CoreDecision,
  type Scope,
} from "@mizan/core";

export { AuthorizationFault };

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
export type IndeterminateCode = "evidence-unavailable" | "evidence-incomplete" | "assurance-unmet" | "cancelled";
export type Decision = CoreDecision
  | { readonly outcome: "deny"; readonly code: "unrouted-action" }
  | { readonly outcome: "indeterminate"; readonly code: IndeterminateCode };
export type ActionDefinition<Context, Risk extends string> = {
  readonly source: EvidencePlan<Context>;
  readonly recognitionRequirements: readonly string[];
  readonly policy?: ActionPolicy<Risk>;
};
export type RouteDefinition<Context, Risk extends string> = ActionDefinition<Context, Risk>;
type ActionCalls<Actions> = keyof Actions & string;
type RequestAuthorizer<Actions extends Record<string, unknown>> = {
  readonly can: (action: ActionCalls<Actions>) => Promise<boolean>;
  readonly decide: (action: ActionCalls<Actions>) => Promise<Decision>;
  readonly decideDynamic: (input: { readonly action: string }) => Promise<Decision>;
};
type Authorizer<Context, Actions extends Record<string, unknown>> = {
  readonly forContext: (context: Context, options?: { readonly signal?: CancellationSignal }) => RequestAuthorizer<Actions>;
};
type RiskRegistration<Levels extends readonly string[]> = { readonly riskLevels: Levels } & Omit<AuthorizationPolicy<Levels[number]>, "riskLevels">;
type ActionConfig<Context, Risk extends string> = ActionDefinition<Context, Risk>;

function fault(message: string): never {
  throw new AuthorizationFault(message);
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
function spendSnapshotBudget(budget: SnapshotBudget | undefined, kind: keyof SnapshotBudget, amount: number): void {
  if (!budget) return;
  if (amount > budget[kind]) fault(`Source snapshot exceeds the maximum ${kind} budget`);
  budget[kind] -= amount;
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
function validatePlanResolution(value: unknown, plan: EvidencePlan<unknown>, query: SourceQuery<unknown>): PlanResolution {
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
  const budget = snapshotBudget();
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
    const declaredReceiptDomains = plan.contributions.length === 1
      ? plan.recognitionDomains
      : copyDomains(evidenceRecord.recognitionDomains, "Receipt recognitionDomains");
    const returnedDomains = copyDomains(evidenceRecord.recognitionDomains, "Receipt recognitionDomains", declaredReceiptDomains.length);
    if (plan.contributions.length === 1 && returnedDomains.some((domain, domainIndex) => domain !== declaredReceiptDomains[domainIndex])) {
      fault("Source recognitionDomains do not match their declaration");
    }
    const checked = validateCompleteOutcome(receipt.evidence, {
      contribution: evidenceRecord.contribution,
      recognitionDomains: declaredReceiptDomains,
    }, query, budget);
    if (!sameBinding(query, checked.binding)) fault("Evidence plan returned evidence for a different binding");
    evaluate({ action: query.action, snapshot: checked.snapshot, at: query.startedAt, scope: query.scope });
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
  return { status: "complete", selected: receipts };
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
      evaluate({ action: query.action, snapshot: evidence.snapshot, at: query.startedAt, scope: query.scope });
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
        const result = validatePlanResolution(await plan.resolve(query), plan as EvidencePlan<unknown>, query as SourceQuery<unknown>);
        if (result.status === "complete") {
          const at = query.currentTime?.() ?? query.startedAt;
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
      let sawMiss = false;
      let sawUnacceptable = false;
      let unavailableCode: string | undefined;
      for (const [, plan] of captured) {
        const result = validatePlanResolution(await plan.resolve(query), plan as EvidencePlan<unknown>, query as SourceQuery<unknown>);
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
      if (sawMiss) return { status: "miss" };
      return { status: "complete", selected };
    },
  };
}

export function createAuthorizer<
  Context,
  const Levels extends readonly string[],
  const Actions extends Record<string, ActionConfig<Context, Levels[number]>>,
  const Routes extends Record<string, ActionConfig<Context, Levels[number]>> = {},
>(config: {
  readonly policy: RiskRegistration<Levels>;
  readonly bindContext: (context: Context) => ContextBinding;
  readonly actions: Actions;
  readonly routes?: Routes;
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
    const definition = recordCopy(value, ["source", "recognitionRequirements", "policy"], "Action definition");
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
    const isolated = {
      source: isolatedPlan,
      recognitionRequirements: [...requirements],
      ...(definition.policy === undefined ? {} : { policy: cloneData(definition.policy, "Action policy") }),
    };
    return isolated as unknown as ActionConfig<Context, Levels[number]>;
  };
  const checkedActions = new Map<string, ActionConfig<Context, Levels[number]>>();
  for (const [key, value] of Object.entries(actions)) checkedActions.set(key, validateDefinition(key, value, false));
  const checkedRoutes = new Map<string, ActionConfig<Context, Levels[number]>>();
  for (const [key, value] of Object.entries(routes)) checkedRoutes.set(key, validateDefinition(key, value, true));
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
      const run = async (action: string): Promise<Decision> => {
        if (!isConcreteAction(action)) fault("Action must be a concrete key");
        const exact = checkedActions.get(action);
        const selectedRoute = exact ? undefined : [...checkedRoutes.keys()]
          .filter((pattern) => patternMatches(action, pattern))
          .sort((left, right) => routeSpecificity(right) - routeSpecificity(left))[0];
        const definition = exact ?? (selectedRoute === undefined ? undefined : checkedRoutes.get(selectedRoute));
        if (!definition) return { outcome: "deny", code: "unrouted-action" } as Decision;
        const now = sampleClock();
        const query: SourceQuery<Context> = {
          ...base,
          action,
          context: boundContext,
          startedAt: now,
          currentTime: sampleClock,
          ...(signal === undefined ? {} : { signal }),
        };
        if (signal?.aborted) return { outcome: "indeterminate", code: "cancelled" };
        let raw: unknown;
        try {
          raw = await definition.source.resolve({ ...query, scope: Object.freeze({ ...query.scope }) });
        } catch (error) {
          if (signal?.aborted) return { outcome: "indeterminate", code: "cancelled" };
          throw error;
        }
        if (signal?.aborted) return { outcome: "indeterminate", code: "cancelled" };
        const result = validatePlanResolution(raw, definition.source as EvidencePlan<unknown>, query as SourceQuery<unknown>);
        if (result.status === "miss") return { outcome: "indeterminate", code: "evidence-incomplete" };
        if (result.status === "unavailable") return { outcome: "indeterminate", code: "evidence-unavailable" };
        if (result.status === "unacceptable") return { outcome: "indeterminate", code: result.code };
        const at = sampleClock();
        if (result.selected.some((receipt) => !accepted(receipt.evidence, receipt.requirements, at))) {
          return { outcome: "indeterminate", code: "assurance-unmet" };
        }
        const facts = result.selected.flatMap((receipt) => receipt.evidence.snapshot.facts);
        const knownActions = result.selected.flatMap((receipt) => receipt.evidence.snapshot.knownActions);
        if (exact) knownActions.push(action);
        return evaluate({
          action,
          snapshot: { facts, knownActions },
          at,
          scope: base.scope,
          policy: policyCopy as never,
          ...(definition.policy === undefined ? {} : { actionPolicy: definition.policy }),
        } as never);
      };
      return {
        can: async (action: ActionCalls<Actions>) => (await run(action)).outcome === "allow",
        decide: (action: ActionCalls<Actions>) => run(action),
        decideDynamic: (input: { readonly action: string }) => {
          const dynamic = recordCopy(input, ["action"], "Dynamic decision input");
          if (!isConcreteAction(dynamic.action)) fault("Dynamic action must be a concrete key");
          return run(dynamic.action);
        },
      };
    },
  } as Authorizer<Context, Actions>;
}
