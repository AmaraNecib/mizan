import type { EffectiveFact, Scope } from "@mizan/core";
import {
  accept,
  all,
  createAuthorizer,
  fallback,
  type EvidencePlan,
  type Guard,
  type Source,
  type SourceOutcome,
  type SourceQuery,
} from "../../src/index.js";

export type AdapterProfile = "source-facts" | "source-outcomes";
export type UnsupportedCapabilityProfile = "optional-contributors" | "cache" | "revocation" | "management" | "import";
export type ContractProfile = AdapterProfile | UnsupportedCapabilityProfile;
export type ComposeContractProfile = "composition" | "request-guards";
export type CanonicalContext = {
  readonly subjectId: string;
  readonly partitionKey: string;
  readonly scope: Scope;
};
export type CanonicalFactEntry = { readonly subjectId: string; readonly fact: EffectiveFact };
export type CanonicalSourceSetup = {
  readonly partitionKey: string;
  readonly entries: readonly CanonicalFactEntry[];
};
export type CanonicalSourceScenario = {
  readonly kind: "facts" | "miss" | "unavailable" | "complete-empty" | "age-max" | "too-old" | "future";
  readonly setup: CanonicalSourceSetup;
};
export type ConformanceFixture = {
  readonly supported: readonly AdapterProfile[];
  readonly source: (scenario: CanonicalSourceScenario) => Source<CanonicalContext>;
};
export type ConformanceReport = {
  readonly status: "passed" | "unsupported";
  readonly passed: readonly AdapterProfile[];
  readonly unsupported: readonly ContractProfile[];
};
export type ComposeContractReport = {
  readonly status: "passed";
  readonly passed: readonly ComposeContractProfile[];
};

const messages = {
  "RUNNER.EMPTY_SELECTION": "Select at least one contract profile.",
  "RUNNER.METADATA": "Fixture metadata is invalid.",
  "RUNNER.INVALID_PROFILE": "The selected contract profile is invalid.",
  "SOURCE.FACTS": "Source fact contract failed.",
  "SOURCE.OUTCOMES": "Source outcome contract failed.",
  "SOURCE.COMPLETENESS": "Complete evidence must contain a canonical snapshot and assurance.",
  "SOURCE.CONTRIBUTION": "Complete evidence must match its declared contribution.",
  "SOURCE.RECOGNITION": "Complete evidence must match its declared recognition domains.",
  "SOURCE.COMPLETE_EMPTY": "A complete empty snapshot must remain distinct from a miss.",
  "PLAN.COMPOSITION": "Evidence composition contract failed.",
  "REQUEST.GUARDS": "Request guard contract failed.",
  "FACTS.GRANT": "A matching grant must allow the action.",
  "FACTS.DENY_PRECEDENCE": "A matching denial must override a grant.",
  "FACTS.UNKNOWN_ACTION": "An unknown action must deny by default.",
  "FACTS.SUBJECT_ISOLATION": "A source must not leak facts between subjects.",
  "BINDING.SUBJECT": "Source evidence must remain bound to the requested subject.",
  "BINDING.PARTITION": "Source evidence must remain bound to the requested partition.",
  "BINDING.ACTION": "Source evidence must remain bound to the requested action.",
  "BINDING.SCOPE": "Source evidence must remain bound to the requested scope.",
  "OUTCOME.FRESHNESS": "The authorizer must reject evidence outside its freshness requirement.",
  "PLAN.FALLBACK": "Fallback must select the first acceptable complete result.",
  "PLAN.REQUIRED_CONTRIBUTOR": "Every required contributor must return complete evidence.",
  "GUARD.PER_CALL": "Guards must be re-evaluated for each decision and required checkpoint.",
  "GUARD.DENIAL": "A denied guard must stop authorization before source resolution.",
  "GUARD.UNAVAILABLE": "An unavailable guard must fail closed.",
} as const;
export type SemanticRuleId = keyof typeof messages;

/** A public test value. The runner trusts only instances it privately registers. */
export class ConformanceFailure extends Error {
  readonly ruleId: SemanticRuleId;

  constructor(ruleId: SemanticRuleId) {
    super(messages[ruleId]);
    this.name = "ConformanceFailure";
    this.ruleId = ruleId;
  }
}

const internalFailures = new WeakMap<object, SemanticRuleId>();
function fail(ruleId: SemanticRuleId): never {
  const error = new ConformanceFailure(ruleId);
  internalFailures.set(error, ruleId);
  throw error;
}
function assertContract(condition: unknown, ruleId: SemanticRuleId): asserts condition {
  if (!condition) fail(ruleId);
}

const now = 1_800_000_000_000;
const acceptance = { consistency: "current" as const, maxAgeMs: 100 };
const factsAcceptance = { consistency: "snapshot" as const, maxAgeMs: Number.MAX_SAFE_INTEGER };
const outcomesAcceptance = { consistency: "snapshot" as const, maxAgeMs: 100 };
const blueScope: Scope = Object.freeze({ workspace: "blue" });
const redScope: Scope = Object.freeze({ workspace: "red" });
const greenScope: Scope = Object.freeze({ workspace: "green" });

function freshSetup(): CanonicalSourceSetup {
  const red: Scope = Object.freeze({ workspace: "red" });
  const entries: CanonicalFactEntry[] = [
    Object.freeze({ subjectId: "alice", fact: Object.freeze({ permission: "records:read", effect: "grant" as const }) }),
    Object.freeze({ subjectId: "alice", fact: Object.freeze({ permission: "records:read", effect: "deny" as const, scope: red }) }),
  ];
  return Object.freeze({ partitionKey: "tenant-a", entries: Object.freeze(entries) });
}

function query(
  subjectId = "alice",
  partitionKey = "tenant-a",
  action = "records:read",
  scope: Scope = blueScope,
): SourceQuery<CanonicalContext> {
  const boundScope = Object.freeze({ ...scope });
  const context: CanonicalContext = Object.freeze({ subjectId, partitionKey, scope: boundScope });
  return Object.freeze({ subjectId, partitionKey, action, scope: boundScope, context, startedAt: now });
}

function complete(
  current: SourceQuery<CanonicalContext>,
  contribution: string,
  facts: readonly EffectiveFact[] = [],
  dataAsOf = now,
): Extract<SourceOutcome, { status: "complete" }> {
  return {
    status: "complete",
    binding: { subjectId: current.subjectId, partitionKey: current.partitionKey, action: current.action, scope: current.scope },
    contribution,
    recognitionDomains: [],
    snapshot: { facts, knownActions: [] },
    assurance: { consistency: "current", dataAsOf },
  };
}

function makeAuthorizer(
  source: Source<CanonicalContext> | EvidencePlan<CanonicalContext>,
  guards?: readonly Guard<CanonicalContext>[],
) {
  const plan = "contribution" in source ? accept(source, acceptance) : source;
  return createAuthorizer({
    policy: { riskLevels: ["ordinary"] as const },
    bindContext: (context: CanonicalContext) => ({
      subjectId: context.subjectId,
      partitionKey: context.partitionKey,
      scope: context.scope,
    }),
    clock: () => now,
    actions: {
      "records:read": {
        source: plan,
        recognitionRequirements: [],
        ...(guards === undefined ? {} : { guards }),
      },
    },
  });
}

function syntheticSource(
  contribution: string,
  resolve: Source<CanonicalContext>["resolve"],
): Source<CanonicalContext> {
  return { contribution, recognitionDomains: [], resolve };
}

function validateComplete(source: Source<CanonicalContext>, raw: unknown, expected: SourceQuery<CanonicalContext>): asserts raw is Extract<SourceOutcome, { status: "complete" }> {
  if (typeof raw !== "object" || raw === null) fail("SOURCE.COMPLETENESS");
  const record = raw as Record<string, unknown>;
  if (record.status !== "complete") fail("SOURCE.COMPLETE_EMPTY");
  const binding = record.binding;
  if (typeof binding !== "object" || binding === null) fail("SOURCE.COMPLETENESS");
  const checkedBinding = binding as Record<string, unknown>;
  if (checkedBinding.subjectId !== expected.subjectId) fail("BINDING.SUBJECT");
  if (checkedBinding.partitionKey !== expected.partitionKey) fail("BINDING.PARTITION");
  if (checkedBinding.action !== expected.action) fail("BINDING.ACTION");
  const scope = checkedBinding.scope;
  if (typeof scope !== "object" || scope === null || Array.isArray(scope)) fail("BINDING.SCOPE");
  const scopeKeys = Reflect.ownKeys(scope);
  const expectedScopeKeys = Reflect.ownKeys(expected.scope);
  if (scopeKeys.length !== expectedScopeKeys.length || scopeKeys.some((key) => {
    if (typeof key !== "string" || !Object.hasOwn(expected.scope, key)) return true;
    const descriptor = Object.getOwnPropertyDescriptor(scope, key);
    return descriptor === undefined || !("value" in descriptor) || descriptor.value !== expected.scope[key];
  })) fail("BINDING.SCOPE");
  if (record.contribution !== source.contribution) fail("SOURCE.CONTRIBUTION");
  const domains = record.recognitionDomains;
  if (!Array.isArray(domains) || domains.length !== source.recognitionDomains.length
    || domains.some((domain, index) => domain !== source.recognitionDomains[index])) fail("SOURCE.RECOGNITION");
  const snapshot = record.snapshot;
  if (typeof snapshot !== "object" || snapshot === null) fail("SOURCE.COMPLETENESS");
  const checkedSnapshot = snapshot as Record<string, unknown>;
  if (!Array.isArray(checkedSnapshot.facts) || !Array.isArray(checkedSnapshot.knownActions)) fail("SOURCE.COMPLETENESS");
  const assurance = record.assurance;
  if (typeof assurance !== "object" || assurance === null) fail("SOURCE.COMPLETENESS");
  const checkedAssurance = assurance as Record<string, unknown>;
  if ((checkedAssurance.consistency !== "snapshot" && checkedAssurance.consistency !== "current")
    || !Number.isSafeInteger(checkedAssurance.dataAsOf)) fail("SOURCE.COMPLETENESS");
}

async function validateCapturedFactOutcome(
  source: Source<CanonicalContext>,
  outcome: SourceOutcome,
  expected: SourceQuery<CanonicalContext>,
  ruleId: SemanticRuleId,
): Promise<void> {
  try {
    await accept<CanonicalContext>({
      contribution: source.contribution,
      recognitionDomains: source.recognitionDomains,
      resolve: () => outcome,
    }, factsAcceptance).resolve(expected);
  } catch {
    fail(ruleId);
  }
}

async function runSourceFacts(fixture: ConformanceFixture): Promise<void> {
  const setup = freshSetup();
  const original = fixture.source({ kind: "facts", setup });
  const declaration = accept(original, factsAcceptance);
  const receiver: Source<CanonicalContext> = Object.freeze({
    contribution: original.contribution,
    recognitionDomains: declaration.recognitionDomains,
    resolve: original.resolve,
  });
  const source: Source<CanonicalContext> = {
    contribution: receiver.contribution,
    recognitionDomains: receiver.recognitionDomains,
    resolve: async (current) => {
      try {
        const outcome = await receiver.resolve.call(receiver, current);
        if (outcome.status === "complete") validateComplete(source, outcome, current);
        await validateCapturedFactOutcome(source, outcome, current,
          current.partitionKey === setup.partitionKey ? "SOURCE.COMPLETENESS" : "BINDING.PARTITION");
        return outcome;
      } catch (error) {
        fail(semanticRule(error) ?? "SOURCE.FACTS");
      }
    },
  };
  const factQuery = query();
  const raw = await source.resolve(factQuery);
  validateComplete(source, raw, factQuery);
  const requests = makeAuthorizer(accept(source, factsAcceptance));
  const check = (subjectId = "alice", partitionKey = "tenant-a", scope: Scope = blueScope) =>
    requests.forContext({ subjectId, partitionKey, scope }).decide("records:read");
  assertContract((await check()).outcome === "allow", "FACTS.GRANT");
  assertContract((await check("alice", "tenant-a", redScope)).outcome === "deny", "FACTS.DENY_PRECEDENCE");
  assertContract((await check("alice", "tenant-a", greenScope)).outcome === "allow", "BINDING.SCOPE");
  assertContract((await check("bob")).outcome === "deny", "FACTS.SUBJECT_ISOLATION");
  const bobQuery = query("bob");
  const bobEvidence = await source.resolve(bobQuery);
  validateComplete(source, bobEvidence, bobQuery);
  assertContract(bobEvidence.snapshot.facts.length === 0, "SOURCE.COMPLETE_EMPTY");
  const partitionQuery = query("alice", "tenant-b");
  const partitionEvidence = await source.resolve(partitionQuery);
  if (partitionEvidence.status === "complete") validateComplete(source, partitionEvidence, partitionQuery);
  assertContract((await check("alice", "tenant-b")).outcome !== "allow", "BINDING.PARTITION");
  const alternateActionQuery = query("alice", "tenant-a", "records:write");
  const alternateActionEvidence = await source.resolve(alternateActionQuery);
  if (alternateActionEvidence.status === "complete") validateComplete(source, alternateActionEvidence, alternateActionQuery);
  const unknown = await requests.forContext({ subjectId: "alice", partitionKey: "tenant-a", scope: blueScope })
    .decideDynamic({ action: "records:delete" });
  assertContract(unknown.outcome === "deny", "FACTS.UNKNOWN_ACTION");
}

async function runSourceOutcomes(fixture: ConformanceFixture): Promise<void> {
  const sourceFor = (kind: CanonicalSourceScenario["kind"]) => fixture.source({ kind, setup: freshSetup() });
  const missSource = sourceFor("miss");
  const missResult = await accept(missSource, outcomesAcceptance).resolve(query());
  assertContract(missResult.status === "miss", "SOURCE.OUTCOMES");

  const unavailableSource = sourceFor("unavailable");
  const unavailableResult = await accept(unavailableSource, outcomesAcceptance).resolve(query());
  assertContract(unavailableResult.status === "unavailable", "SOURCE.OUTCOMES");

  const emptySource = sourceFor("complete-empty");
  const emptyResult = await accept(emptySource, outcomesAcceptance).resolve(query());
  assertContract(emptyResult.status === "complete" && emptyResult.selected[0]?.evidence.snapshot.facts.length === 0,
    "SOURCE.COMPLETE_EMPTY");
  const emptyDecision = await makeAuthorizer(accept(emptySource, outcomesAcceptance))
    .forContext({ subjectId: "alice", partitionKey: "tenant-a", scope: blueScope }).decide("records:read");
  assertContract(emptyDecision.outcome === "deny" && emptyDecision.code === "no-applicable-grant", "SOURCE.COMPLETE_EMPTY");

  for (const [kind, expectedAge] of [["age-max", 100], ["too-old", 101], ["future", -1]] as const) {
    const current = query();
    const captured = await accept(sourceFor(kind), outcomesAcceptance).resolve(current);
    assertContract(captured.status === "complete" && captured.selected.length === 1, "OUTCOME.FRESHNESS");
    const evidence = captured.selected[0]!.evidence;
    assertContract(evidence.assurance.dataAsOf === current.startedAt - expectedAge, "OUTCOME.FRESHNESS");
    const capturedSource: Source<CanonicalContext> = {
      contribution: evidence.contribution,
      recognitionDomains: evidence.recognitionDomains,
      resolve: () => evidence,
    };
    const decision = await makeAuthorizer(accept(capturedSource, outcomesAcceptance))
      .forContext({ subjectId: "alice", partitionKey: "tenant-a", scope: blueScope }).decide("records:read");
    assertContract(kind === "age-max" ? decision.outcome === "allow"
      : decision.outcome === "indeterminate" && decision.code === "assurance-unmet", "OUTCOME.FRESHNESS");
  }
}

function readFixture(value: unknown): { readonly supported: readonly AdapterProfile[]; readonly source: ConformanceFixture["source"] } {
  if (typeof value !== "object" || value === null || Array.isArray(value)) fail("RUNNER.METADATA");
  if (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null) fail("RUNNER.METADATA");
  const supportedDescriptor = Object.getOwnPropertyDescriptor(value, "supported");
  const sourceDescriptor = Object.getOwnPropertyDescriptor(value, "source");
  if (!supportedDescriptor || !("value" in supportedDescriptor)
    || !sourceDescriptor || !("value" in sourceDescriptor) || typeof sourceDescriptor.value !== "function") fail("RUNNER.METADATA");
  const input = supportedDescriptor.value;
  if (!Array.isArray(input) || Object.getPrototypeOf(input) !== Array.prototype) fail("RUNNER.METADATA");
  const lengthDescriptor = Object.getOwnPropertyDescriptor(input, "length");
  if (!lengthDescriptor || !("value" in lengthDescriptor) || !Number.isSafeInteger(lengthDescriptor.value)
    || lengthDescriptor.value < 0 || lengthDescriptor.value > 32) fail("RUNNER.METADATA");
  const length = lengthDescriptor.value as number;
  for (const key of Reflect.ownKeys(input)) {
    if (key !== "length" && (typeof key !== "string" || !/^(0|[1-9][0-9]*)$/u.test(key) || Number(key) >= length)) {
      fail("RUNNER.METADATA");
    }
  }
  const supported: AdapterProfile[] = [];
  for (let index = 0; index < length; index += 1) {
    const descriptor = Object.getOwnPropertyDescriptor(input, String(index));
    if (!descriptor || !("value" in descriptor) || typeof descriptor.value !== "string") fail("RUNNER.METADATA");
    if (descriptor.value === "source-facts" || descriptor.value === "source-outcomes") supported.push(descriptor.value);
  }
  return { supported: Object.freeze([...new Set(supported)]), source: sourceDescriptor.value as ConformanceFixture["source"] };
}

function readSelection(selected: unknown): readonly ContractProfile[] {
  if (!Array.isArray(selected) || Object.getPrototypeOf(selected) !== Array.prototype) fail("RUNNER.INVALID_PROFILE");
  const lengthDescriptor = Object.getOwnPropertyDescriptor(selected, "length");
  if (!lengthDescriptor || !("value" in lengthDescriptor) || !Number.isSafeInteger(lengthDescriptor.value)
    || lengthDescriptor.value < 0 || lengthDescriptor.value > 32) fail("RUNNER.INVALID_PROFILE");
  const length = lengthDescriptor.value as number;
  if (length === 0) fail("RUNNER.EMPTY_SELECTION");
  for (const key of Reflect.ownKeys(selected)) {
    if (key !== "length" && (typeof key !== "string" || !/^(0|[1-9][0-9]*)$/u.test(key) || Number(key) >= length)) {
      fail("RUNNER.INVALID_PROFILE");
    }
  }
  const values: ContractProfile[] = [];
  for (let index = 0; index < length; index += 1) {
    const descriptor = Object.getOwnPropertyDescriptor(selected, String(index));
    if (!descriptor || !("value" in descriptor)) fail("RUNNER.INVALID_PROFILE");
    const profile = descriptor.value;
    if (profile === "source-facts" || profile === "source-outcomes" || profile === "optional-contributors"
      || profile === "cache" || profile === "revocation" || profile === "management" || profile === "import") values.push(profile);
    else fail("RUNNER.INVALID_PROFILE");
  }
  return values;
}

function semanticRule(error: unknown): SemanticRuleId | undefined {
  if ((typeof error !== "object" || error === null) && typeof error !== "function") return undefined;
  return internalFailures.get(error as object);
}

export async function runConformance(fixtureValue: unknown, selectedValue: unknown): Promise<ConformanceReport> {
  let activeProfile: ContractProfile | undefined;
  let inputRule: SemanticRuleId = "RUNNER.METADATA";
  try {
    const fixture = readFixture(fixtureValue);
    inputRule = "RUNNER.INVALID_PROFILE";
    const selected = readSelection(selectedValue);
    const passed: AdapterProfile[] = [];
    const unsupported: ContractProfile[] = [];
    for (const profile of selected) {
      activeProfile = profile;
      if (profile !== "source-facts" && profile !== "source-outcomes") {
        unsupported.push(profile);
      } else if (!fixture.supported.includes(profile)) {
        unsupported.push(profile);
      } else {
        if (profile === "source-facts") await runSourceFacts(fixture);
        else await runSourceOutcomes(fixture);
        passed.push(profile);
      }
      activeProfile = undefined;
    }
    return {
      status: passed.length > 0 ? "passed" : "unsupported",
      passed: Object.freeze(passed),
      unsupported: Object.freeze(unsupported),
    };
  } catch (error) {
    const trustedRule = semanticRule(error);
    const fallback: SemanticRuleId = activeProfile === "source-outcomes" ? "SOURCE.OUTCOMES"
      : activeProfile === "source-facts" ? "SOURCE.FACTS"
        : activeProfile !== undefined ? "RUNNER.INVALID_PROFILE" : inputRule;
    throw new ConformanceFailure(trustedRule ?? fallback);
  }
}

async function runComposition(): Promise<void> {
  const currentQuery = query();
  let fallbackCalls = 0;
  const stale = accept(syntheticSource("facts", (current) => complete(current, "facts", [], now - 101)), acceptance);
  const fresh = accept(syntheticSource("facts", (current) => {
    fallbackCalls += 1;
    return complete(current, "facts", [{ permission: "records:read", effect: "grant" }]);
  }), acceptance);
  const fallbackResult = await fallback([stale, fresh]).resolve(currentQuery);
  assertContract(fallbackResult.status === "complete" && fallbackCalls === 1, "PLAN.FALLBACK");

  const fallbackMiss = accept(syntheticSource("facts", () => ({ status: "miss" })), acceptance);
  fallbackCalls = 0;
  const afterMiss = await fallback([fallbackMiss, fresh]).resolve(currentQuery);
  assertContract(afterMiss.status === "complete" && Number(fallbackCalls) === 1, "PLAN.FALLBACK");

  const fallbackUnavailable = accept(syntheticSource("facts", () => ({ status: "unavailable", code: "offline" })), acceptance);
  for (const policy of [undefined, "stop"] as const) {
    fallbackCalls = 0;
    const options = policy === undefined ? {} : { onUnavailable: policy };
    const stopped = await fallback([fallbackUnavailable, fresh], options).resolve(currentQuery);
    assertContract(stopped.status === "unavailable" && Number(fallbackCalls) === 0, "PLAN.FALLBACK");
  }
  fallbackCalls = 0;
  const continued = await fallback([fallbackUnavailable, fresh], { onUnavailable: "continue" }).resolve(currentQuery);
  assertContract(continued.status === "complete" && Number(fallbackCalls) === 1, "PLAN.FALLBACK");

  const completeEmpty = accept(syntheticSource("facts", (current) => complete(current, "facts")), acceptance);
  fallbackCalls = 0;
  const selectedEmpty = await fallback([completeEmpty, fresh]).resolve(currentQuery);
  assertContract(selectedEmpty.status === "complete" && Number(fallbackCalls) === 0
    && selectedEmpty.selected[0]?.evidence.snapshot.facts.length === 0, "PLAN.FALLBACK");

  const grant = accept(syntheticSource("grants", (current) => complete(current, "grants", [
    { permission: "records:read", effect: "grant" },
  ])), acceptance);
  const deny = accept(syntheticSource("denials", (current) => complete(current, "denials", [
    { permission: "records:read", effect: "deny" },
  ])), acceptance);
  const merged = all({ grants: grant, denials: deny });
  const mergedResult = await merged.resolve(currentQuery);
  assertContract(mergedResult.status === "complete" && mergedResult.selected.length === 2
    && mergedResult.selected.some(({ evidence }) => evidence.contribution === "grants"
      && evidence.snapshot.facts.some((fact) => fact.permission === "records:read" && fact.effect === "grant"))
    && mergedResult.selected.some(({ evidence }) => evidence.contribution === "denials"
      && evidence.snapshot.facts.some((fact) => fact.permission === "records:read" && fact.effect === "deny")),
    "PLAN.REQUIRED_CONTRIBUTOR");
  const missing = all({ grants: grant, absent: accept(syntheticSource("absent", () => ({ status: "miss" })), acceptance) });
  const offline = all({ grants: grant, unavailable: accept(syntheticSource("unavailable", () => ({ status: "unavailable", code: "offline" })), acceptance) });
  assertContract((await missing.resolve(currentQuery)).status === "miss", "PLAN.REQUIRED_CONTRIBUTOR");
  assertContract((await offline.resolve(currentQuery)).status === "unavailable", "PLAN.REQUIRED_CONTRIBUTOR");
  const decision = await makeAuthorizer(merged)
    .forContext({ subjectId: "alice", partitionKey: "tenant-a", scope: blueScope }).decide("records:read");
  assertContract(decision.outcome === "deny", "FACTS.DENY_PRECEDENCE");
}

async function runGuards(): Promise<void> {
  let sourceCalls = 0;
  const source: Source<CanonicalContext> = {
    contribution: "facts", recognitionDomains: [],
    resolve: (current) => {
      sourceCalls += 1;
      return complete(current, "facts", [{ permission: "records:read", effect: "grant" }]);
    },
  };
  const context: CanonicalContext = { subjectId: "alice", partitionKey: "tenant-a", scope: blueScope };
  const denied = await makeAuthorizer(source, [() => ({ status: "deny", code: "blocked" })]).forContext(context).decide("records:read");
  assertContract(denied.outcome === "deny" && sourceCalls === 0, "GUARD.DENIAL");
  const outage = await makeAuthorizer(source, [() => ({ status: "unavailable", code: "offline" })]).forContext(context).decide("records:read");
  assertContract(outage.outcome === "indeterminate" && outage.code === "guard-unavailable" && sourceCalls === 0, "GUARD.UNAVAILABLE");

  let guardCalls = 0;
  const changingGuard: Guard<CanonicalContext> = () => {
    guardCalls += 1;
    return guardCalls === 3 ? { status: "deny", code: "revoked" } : { status: "pass" };
  };
  const handle = makeAuthorizer(source, [changingGuard]).forContext(context);
  const first = await handle.decide("records:read");
  assertContract(first.outcome === "allow" && Number(guardCalls) === 2, "GUARD.PER_CALL");
  const second = await handle.decide("records:read");
  assertContract(second.outcome === "deny" && Number(guardCalls) === 3, "GUARD.PER_CALL");
  const third = await makeAuthorizer(source, [changingGuard]).forContext(context).decide("records:read");
  assertContract(third.outcome === "allow" && Number(guardCalls) === 5, "GUARD.PER_CALL");

  let finalCalls = 0;
  const finalGuard: Guard<CanonicalContext> = () => {
    finalCalls += 1;
    return finalCalls === 3 ? { status: "deny", code: "revoked" } : { status: "pass" };
  };
  const finalGuardAuthorizer = createAuthorizer({
    policy: { riskLevels: ["ordinary"] as const },
    bindContext: (value: CanonicalContext) => ({
      subjectId: value.subjectId, partitionKey: value.partitionKey, scope: value.scope,
    }),
    clock: () => now,
    actions: {
      "records:read": {
        source: accept(source, acceptance),
        recognitionRequirements: [],
        guards: [finalGuard],
        condition: {
          validate: (value: unknown): value is { readonly id: string } =>
            typeof value === "object" && value !== null && "id" in value,
          test: () => ({ status: "pass" as const }),
        },
      },
    },
  });
  const finalResult = await finalGuardAuthorizer.forContext(context).decide("records:read", { id: "r1" });
  assertContract(finalResult.outcome === "deny" && Number(finalCalls) === 3, "GUARD.PER_CALL");
}

export async function runComposeContracts(selected: readonly ComposeContractProfile[]): Promise<ComposeContractReport> {
  if (selected.length === 0) throw new ConformanceFailure("RUNNER.EMPTY_SELECTION");
  try {
    const passed: ComposeContractProfile[] = [];
    for (const profile of selected) {
      if (profile === "composition") await runComposition();
      else if (profile === "request-guards") await runGuards();
      else fail("RUNNER.INVALID_PROFILE");
      passed.push(profile);
    }
    return { status: "passed", passed: Object.freeze(passed) };
  } catch (error) {
    throw new ConformanceFailure(semanticRule(error) ?? "PLAN.COMPOSITION");
  }
}
