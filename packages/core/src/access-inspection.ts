import type { RecurringSchedule } from "./recurring-schedule.js";
import { normalizeSchedules, scheduleMatches } from "./recurring-time.js";

export type AssignmentStatus = "active" | "future" | "outside-schedule" | "expired";
export type ScheduleWindow = "open" | "closed";
export type AssignmentStatusName = "ACTIVE" | "FUTURE" | "OUTSIDE_SCHEDULE" | "EXPIRED";

type AssignmentStatusByName = {
  readonly ACTIVE: "active";
  readonly FUTURE: "future";
  readonly OUTSIDE_SCHEDULE: "outside-schedule";
  readonly EXPIRED: "expired";
};

export type AssignmentStates = Readonly<Partial<AssignmentStatusByName> & (
  | { readonly ACTIVE: "active" }
  | { readonly FUTURE: "future" }
  | { readonly OUTSIDE_SCHEDULE: "outside-schedule" }
  | { readonly EXPIRED: "expired" }
)>;

export type SupportedAssignmentStatuses<States extends AssignmentStates> = Extract<States[keyof States], AssignmentStatus>;

export type AssignmentStatusSelection<Supported extends AssignmentStatus> =
  | "all-supported"
  | readonly [Supported, ...Supported[]];

export interface AccessInspectionOptions<Supported extends AssignmentStatus = AssignmentStatus> {
  readonly now?: () => number;
  readonly assignmentStatuses?: AssignmentStatusSelection<Supported>;
}

export interface AccessInspectionReadContext<Supported extends AssignmentStatus = AssignmentStatus> {
  readonly instant: number;
  readonly assignmentStatuses: readonly Supported[];
}

const ASSIGNMENT_STATUS_BY_NAME: AssignmentStatusByName = Object.freeze({
  ACTIVE: "active",
  FUTURE: "future",
  OUTSIDE_SCHEDULE: "outside-schedule",
  EXPIRED: "expired",
});

/** Build a literal-narrow declaration of the assignment states an adapter supports. */
export function defineStates<const Names extends readonly [AssignmentStatusName, ...AssignmentStatusName[]]>(
  ...names: Names
): Readonly<{ [Name in Names[number]]: AssignmentStatusByName[Name] }> {
  if (names.length === 0) throw new TypeError("At least one assignment state is required");
  const result: Partial<Record<AssignmentStatusName, AssignmentStatus>> = {};
  for (const name of names as readonly unknown[]) {
    if (typeof name !== "string" || !Object.hasOwn(ASSIGNMENT_STATUS_BY_NAME, name) || Object.hasOwn(result, name)) {
      throw new TypeError("Assignment states must be distinct known state names");
    }
    const key = name as AssignmentStatusName;
    result[key] = ASSIGNMENT_STATUS_BY_NAME[key];
  }
  return Object.freeze(result) as Readonly<{ [Name in Names[number]]: AssignmentStatusByName[Name] }>;
}

export type InspectionScope =
  | { readonly kind: "global" }
  | { readonly kind: "organization"; readonly id: string };

export interface InspectionAction<Action extends string = string> {
  readonly action: Action;
  readonly scope?: InspectionScope;
  readonly startsAt?: string;
  readonly expiresAt?: string;
  readonly schedule?: RecurringSchedule;
  /** JSON-like restriction data; inspection validates, copies and freezes it recursively. */
  readonly restrictions?: Readonly<Record<string, unknown>>;
}

export interface InspectionRoleDefinition<Action extends string = string> {
  readonly name: string;
  readonly actions: readonly InspectionAction<Action>[];
}

export interface InspectionRoleAssignment {
  readonly id: string;
  readonly principalId: string;
  readonly roleName: string;
  readonly scope: InspectionScope;
  readonly startsAt?: string;
  readonly expiresAt?: string;
  readonly schedule?: RecurringSchedule;
  readonly restrictions?: Readonly<Record<string, unknown>>;
}

export interface InspectionDirectEntry<Action extends string = string> extends InspectionAction<Action> {
  readonly scope: InspectionScope;
  readonly id: string;
  readonly principalId: string;
  readonly effect: "grant" | "deny";
}

export interface InspectionRoleAssignmentReport<Action extends string = string, Status extends AssignmentStatus = AssignmentStatus, RoleName extends string = string> extends InspectionRoleAssignment {
  readonly roleName: RoleName;
  readonly assignmentStatus: Status;
  readonly scheduleWindow: ScheduleWindow;
  readonly actions: readonly InspectionAction<Action>[];
}

export interface AccessInspectionReport<Action extends string = string, Status extends AssignmentStatus = AssignmentStatus, RoleName extends string = string> {
  readonly roleAssignments: readonly InspectionRoleAssignmentReport<Action, Status, RoleName>[];
  readonly directAllows: readonly InspectionDirectEntry<Action>[];
  readonly directDenies: readonly InspectionDirectEntry<Action>[];
}

export type RoleDefinitionAuthority<Action extends string> =
  | { readonly kind: "stored" }
  | { readonly kind: "code"; readonly definitions: readonly InspectionRoleDefinition<Action>[] };

export type AccessInspectionReadResult<Action extends string> =
  | { readonly status: "unsupported" }
  | { readonly status: "unavailable" }
  | {
      readonly status: "ok";
      readonly assignments: readonly InspectionRoleAssignment[];
      readonly directEntries: readonly InspectionDirectEntry<Action>[];
      readonly roleDefinitions?: readonly InspectionRoleDefinition<Action>[];
    };

export type OrganizationInspectionQuery<OrganizationField extends string> =
  { readonly principalId: string } & Record<OrganizationField, string>;

/** Explicit request to inspect every organization, accepted only by broad-capable adapters. */
export interface AllOrganizationsInspectionQuery {
  readonly principalId: string;
  readonly organizationScope: "all-organizations";
}

export type AccessInspectionQuery<OrganizationField extends string, SupportsAllOrganizations extends boolean = false> =
  SupportsAllOrganizations extends true
    ? OrganizationInspectionQuery<OrganizationField> |
      (string extends OrganizationField
        ? AllOrganizationsInspectionQuery
        : AllOrganizationsInspectionQuery & { readonly [Field in OrganizationField]?: never })
    : OrganizationInspectionQuery<OrganizationField>;

export type AccessInspectionAdapter<
  Action extends string,
  OrganizationField extends string,
  States extends AssignmentStates,
  SupportsAllOrganizations extends boolean = false,
> = {
  /** Host-defined required field for every narrow organization query. */
  readonly organizationField: OrganizationField;
  readonly actionCatalog: readonly Action[];
  readonly roleDefinitions: RoleDefinitionAuthority<Action>;
  readonly states: States;
  /**
   * Return `unavailable` for expected store/read failures. Unexpected exceptions
   * (including adapter implementation bugs) reject and propagate to the caller.
   * Return a complete view for the requested organization and statuses, or for
   * every organization when the explicit broad selector is used. Return
   * `unsupported` when the host cannot guarantee completeness. A superset is
   * allowed; core validates, classifies and filters every returned assignment.
   * It cannot infer rows the host omitted, so absence is never evidence of completeness.
   *
   * The input snapshot and generated report share a 10,000-item limit per array
   * and limits of 100,000 nodes, 100,000 entries, 1,000,000 text units and 40 traversal levels.
   * Restriction values must also be finite JSON-like data; accessors, symbols, custom
   * prototypes, cycles and values exceeding their 32-level, 10,000-node, 10,000-entry
   * or 100,000-text-unit budget are contract faults.
   */
  read(
    query: AccessInspectionQuery<OrganizationField, SupportsAllOrganizations>,
    context: AccessInspectionReadContext<SupportedAssignmentStatuses<States>>,
  ): Promise<AccessInspectionReadResult<Action>>;
} & (SupportsAllOrganizations extends true
  ? { /** Declare true only when this adapter can return every organization's complete view. */ readonly supportsAllOrganizations: true }
  : { readonly supportsAllOrganizations?: false });

export type AccessInspectionResult<Action extends string, Status extends AssignmentStatus = AssignmentStatus, RoleName extends string = string> =
  | { readonly status: "unsupported" }
  | { readonly status: "unavailable" }
  | { readonly status: "ok"; readonly report: AccessInspectionReport<Action, Status, RoleName> };

type InspectionRoleNames<Adapter> = Adapter extends { readonly roleDefinitions: infer Authority }
  ? Authority extends { readonly kind: "code"; readonly definitions: infer Definitions extends readonly { readonly name: string }[] }
    ? Definitions extends readonly [] ? never : Definitions[number]["name"]
    : Authority extends { readonly kind: "code" }
      ? never
      : string
  : string;

type AnyAccessInspectionAdapter = AccessInspectionAdapter<string, string, AssignmentStates, boolean>;
type AdapterBroadCapability<Adapter> = Adapter extends AccessInspectionAdapter<infer _Action, infer _Field, infer _States, infer Broad> ? Broad : false;

function contractFault(message: string): never {
  throw new Error(`Access inspection contract violation: ${message}`);
}

function dataRecord(value: unknown, allowed: readonly string[]): Record<string, unknown> | undefined {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return undefined;
  try {
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) return undefined;
    const copy: Record<string, unknown> = Object.create(null);
    for (const key of Reflect.ownKeys(value)) {
      if (typeof key !== "string" || !allowed.includes(key)) return undefined;
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      if (!descriptor || !("value" in descriptor) || !descriptor.enumerable) return undefined;
      copy[key] = descriptor.value;
    }
    return copy;
  } catch {
    return undefined;
  }
}

const MAX_INSPECTION_ARRAY_LENGTH = 10_000;
const MAX_INSPECTION_NODES = 100_000;
const MAX_INSPECTION_ENTRIES = 100_000;
const MAX_INSPECTION_TEXT = 1_000_000;

interface CopyBudget {
  nodes: number;
  entries: number;
  text: number;
  readonly maxNodes: number;
  readonly maxEntries: number;
  readonly maxText: number;
  readonly maxArrayLength: number;
  readonly maxDepth: number;
}

interface CopyPolicy {
  readonly optionalFields?: readonly string[];
  readonly properties?: Readonly<Record<string, CopyPolicy>>;
  readonly arrayItem?: CopyPolicy;
}

const INSPECTION_ROW_COPY_POLICY: CopyPolicy = {
  optionalFields: ["startsAt", "expiresAt", "schedule", "restrictions"],
  properties: { schedule: { optionalFields: ["weeks", "dates"] } },
};
const INSPECTION_ACTION_COPY_POLICY: CopyPolicy = {
  optionalFields: ["scope", "startsAt", "expiresAt", "schedule", "restrictions"],
  properties: INSPECTION_ROW_COPY_POLICY.properties,
};
const INSPECTION_DEFINITIONS_COPY_POLICY: CopyPolicy = {
  arrayItem: { properties: { actions: { arrayItem: INSPECTION_ACTION_COPY_POLICY } } },
};
const CODE_ROLE_AUTHORITY_COPY_POLICY: CopyPolicy = {
  properties: { definitions: INSPECTION_DEFINITIONS_COPY_POLICY },
};
const ACCESS_INSPECTION_RESULT_COPY_POLICY: CopyPolicy = {
  properties: {
    assignments: { arrayItem: INSPECTION_ROW_COPY_POLICY },
    directEntries: { arrayItem: INSPECTION_ROW_COPY_POLICY },
    roleDefinitions: INSPECTION_DEFINITIONS_COPY_POLICY,
  },
};

function createCopyBudget(limits = { nodes: 10_000, entries: 10_000, text: 100_000, arrayLength: 10_000, depth: 32 }): CopyBudget {
  return { nodes: 0, entries: 0, text: 0, maxNodes: limits.nodes, maxEntries: limits.entries, maxText: limits.text, maxArrayLength: limits.arrayLength, maxDepth: limits.depth };
}

function dataArray(value: unknown): unknown[] | undefined {
  if (!Array.isArray(value)) return undefined;
  try {
    if (Object.getPrototypeOf(value) !== Array.prototype) return undefined;
    const lengthDescriptor = Object.getOwnPropertyDescriptor(value, "length");
    const length = lengthDescriptor?.value;
    if (!Number.isSafeInteger(length) || length < 0 || length > MAX_INSPECTION_ARRAY_LENGTH) return undefined;
    const result: unknown[] = [];
    for (const key of Reflect.ownKeys(value)) {
      if (key === "length") continue;
      if (typeof key !== "string" || !/^(0|[1-9]\d*)$/.test(key) || Number(key) >= length) return undefined;
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      if (!descriptor || !("value" in descriptor) || !descriptor.enumerable) return undefined;
    }
    for (let index = 0; index < length; index += 1) {
      const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
      if (!descriptor || !("value" in descriptor) || !descriptor.enumerable) return undefined;
      result.push(descriptor.value);
    }
    return result;
  } catch {
    return undefined;
  }
}

function validScope(scope: unknown): scope is InspectionScope {
  const value = dataRecord(scope, ["kind", "id"]);
  if (!value) return false;
  if (value.kind === "global") return Object.hasOwn(value, "kind") && !Object.hasOwn(value, "id");
  return value.kind === "organization" && typeof value.id === "string" && value.id.length > 0;
}

function applicable(scope: InspectionScope, organizationId: string | undefined): boolean {
  return organizationId === undefined || scope.kind === "global" || scope.id === organizationId;
}

function validCalendarDate(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const parts = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!parts) return false;
  const year = Number(parts[1]);
  if (year < 1 || year > 9999) return false;
  const month = Number(parts[2]);
  const day = Number(parts[3]);
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const monthDays = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  return month >= 1 && month <= 12 && day >= 1 && day <= (monthDays[month - 1] ?? 0);
}

function validTimestamp(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const parts = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2}):(\d{2})(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})?)?$/.exec(value);
  if (!parts) return false;
  if (!validCalendarDate(`${parts[1]}-${parts[2]}-${parts[3]}`)) return false;
  if (parts[4] !== undefined) {
    const hour = Number(parts[4]);
    const minute = Number(parts[5]);
    const second = Number(parts[6]);
    if (hour > 23 || minute > 59 || second > 59) return false;
    const offset = /[+-](\d{2}):(\d{2})$/.exec(value);
    if (offset && (Number(offset[1]) > 23 || Number(offset[2]) > 59)) return false;
  }
  return true;
}

function validSchedule(value: unknown): value is RecurringSchedule {
  const schedule = dataRecord(value, ["timezone", "weeks", "dates"]);
  if (!schedule || typeof schedule.timezone !== "string" || schedule.timezone.length === 0 || /^(?:[+-]\d|(?:Etc\/)?(?:GMT|Greenwich))/i.test(schedule.timezone)) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: schedule.timezone });
  } catch {
    return false;
  }
  const validTimes = (value: unknown): boolean => {
    const times = dataArray(value);
    return times !== undefined && times.every((range) => {
      const item = dataRecord(range, ["start", "end"]);
      const validTime = (time: unknown) => typeof time === "string" && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time);
      return item !== undefined && validTime(item.start) && validTime(item.end);
    });
  };
  const days = new Set(["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"]);
  const weeks = schedule.weeks === undefined ? undefined : dataArray(schedule.weeks);
  const dates = schedule.dates === undefined ? undefined : dataArray(schedule.dates);
  if ((schedule.weeks !== undefined && weeks === undefined) || (schedule.dates !== undefined && dates === undefined)) return false;
  const validWeeks = weeks === undefined || weeks.every((week) => {
    const item = dataRecord(week, ["day", "times"]);
    return item !== undefined && typeof item.day === "string" && days.has(item.day) && validTimes(item.times);
  });
  const validDates = dates === undefined || dates.every((date) => {
    const item = dataRecord(date, ["date", "times"]);
    return item !== undefined && validCalendarDate(item.date) && validTimes(item.times);
  });
  return validWeeks && validDates && (weeks !== undefined || dates !== undefined);
}

function timestampValue(value: string): number {
  const normalized = value.includes("T") && !/(?:Z|[+-]\d{2}:\d{2})$/u.test(value) ? `${value}Z` : value;
  return Date.parse(normalized);
}

function validBounds(record: Record<string, unknown>): boolean {
  return record.startsAt === undefined || record.expiresAt === undefined ||
    timestampValue(record.startsAt as string) <= timestampValue(record.expiresAt as string);
}

function copySafeData(value: unknown, depth = 0, budget = createCopyBudget(), ancestors = new Set<object>(), policy?: CopyPolicy): unknown {
  if (depth > budget.maxDepth) return undefined;
  if (typeof value === "string") {
    budget.text += value.length;
    return budget.text <= budget.maxText ? value : undefined;
  }
  if (value === null || typeof value === "boolean") return value;
  if (typeof value === "number") return Number.isFinite(value) ? value : undefined;
  if (typeof value !== "object" || ++budget.nodes > budget.maxNodes || ancestors.has(value)) return undefined;
  ancestors.add(value);
  try {
    if (Array.isArray(value)) {
      const length = Object.getOwnPropertyDescriptor(value, "length")?.value;
      if (!Number.isSafeInteger(length) || length < 0 || length > budget.maxArrayLength) return undefined;
      if (Object.getPrototypeOf(value) !== Array.prototype || budget.entries + length > budget.maxEntries) return undefined;
      budget.entries += length;
      const keys = Reflect.ownKeys(value);
      if (keys.length !== length + 1) return undefined;
      const copy: unknown[] = [];
      for (let index = 0; index < length; index += 1) {
        const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
        if (!descriptor || !("value" in descriptor) || !descriptor.enumerable || descriptor.value === undefined) return undefined;
        const item = copySafeData(descriptor.value, depth + 1, budget, ancestors, policy?.arrayItem);
        if (item === undefined) return undefined;
        copy.push(item);
      }
      return Object.freeze(copy);
    }
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) return undefined;
    const keys = Reflect.ownKeys(value);
    if (keys.length > budget.maxEntries || budget.entries + keys.length > budget.maxEntries) return undefined;
    budget.entries += keys.length;
    const copy: Record<string, unknown> = Object.create(null);
    for (const key of keys) {
      if (typeof key !== "string") return undefined;
      budget.text += key.length;
      if (budget.text > budget.maxText) return undefined;
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      if (!descriptor || !("value" in descriptor) || !descriptor.enumerable) return undefined;
      if (descriptor.value === undefined && policy?.optionalFields?.includes(key)) continue;
      const item = copySafeData(descriptor.value, depth + 1, budget, ancestors, policy?.properties?.[key]);
      if (item === undefined) return undefined;
      copy[key] = item;
    }
    return Object.freeze(copy);
  } catch {
    return undefined;
  } finally {
    ancestors.delete(value);
  }
}

function copiedRestrictions(value: unknown, budget = createCopyBudget()): Readonly<Record<string, unknown>> | undefined {
  if (value === undefined) return undefined;
  const copy = copySafeData(value, 0, budget);
  return copy !== null && typeof copy === "object" && !Array.isArray(copy) ? copy as Readonly<Record<string, unknown>> : undefined;
}

function copyInspectionData<Value>(value: unknown, budget: CopyBudget, label: string, policy?: CopyPolicy): Value {
  const copy = copySafeData(value, 0, budget, new Set<object>(), policy);
  if (copy === undefined) contractFault(`${label} exceeds inspection limits or contains unsupported data`);
  return copy as Value;
}

function validateActionFields<Action extends string>(value: unknown): value is InspectionAction<Action> {
  const action = dataRecord(value, ["id", "principalId", "action", "effect", "scope", "startsAt", "expiresAt", "schedule", "restrictions"]);
  return action !== undefined && typeof action.action === "string" && action.action.length > 0 &&
    (action.scope === undefined || validScope(action.scope)) &&
    (action.startsAt === undefined || validTimestamp(action.startsAt)) &&
    (action.expiresAt === undefined || validTimestamp(action.expiresAt)) && validBounds(action) &&
    (action.schedule === undefined || validSchedule(action.schedule)) &&
    (action.restrictions === undefined || copiedRestrictions(action.restrictions) !== undefined);
}

function validateAction<Action extends string>(value: unknown): value is InspectionAction<Action> {
  return dataRecord(value, ["action", "scope", "startsAt", "expiresAt", "schedule", "restrictions"]) !== undefined && validateActionFields<Action>(value);
}

function validateDefinition<Action extends string>(value: unknown): value is InspectionRoleDefinition<Action> {
  const role = dataRecord(value, ["name", "actions"]);
  if (!role || typeof role.name !== "string" || role.name.length === 0) return false;
  const actions = dataArray(role.actions);
  return actions !== undefined && actions.every(validateAction<Action>);
}

function validateAssignment(value: unknown): value is InspectionRoleAssignment {
  const assignment = dataRecord(value, ["id", "principalId", "roleName", "scope", "startsAt", "expiresAt", "schedule", "restrictions"]);
  return assignment !== undefined && typeof assignment.id === "string" && assignment.id.length > 0 &&
    typeof assignment.principalId === "string" && typeof assignment.roleName === "string" && assignment.roleName.length > 0 &&
    validScope(assignment.scope) && (assignment.startsAt === undefined || validTimestamp(assignment.startsAt)) &&
    (assignment.expiresAt === undefined || validTimestamp(assignment.expiresAt)) && validBounds(assignment) &&
    (assignment.schedule === undefined || validSchedule(assignment.schedule)) &&
    (assignment.restrictions === undefined || copiedRestrictions(assignment.restrictions) !== undefined);
}

const INVALID_DATA_PROPERTY = Symbol("invalid data property");

function ownEnumerableDataProperty(value: unknown, key: string): unknown | typeof INVALID_DATA_PROPERTY {
  if (value === null || (typeof value !== "object" && typeof value !== "function")) return INVALID_DATA_PROPERTY;
  try {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    return descriptor && descriptor.enumerable && "value" in descriptor ? descriptor.value : INVALID_DATA_PROPERTY;
  } catch {
    return INVALID_DATA_PROPERTY;
  }
}

function isAssignmentStatus(value: unknown): value is AssignmentStatus {
  return value === "active" || value === "future" || value === "outside-schedule" || value === "expired";
}

function snapshotAssignmentStates(value: unknown): readonly AssignmentStatus[] {
  const record = dataRecord(value, ["ACTIVE", "FUTURE", "OUTSIDE_SCHEDULE", "EXPIRED"]);
  if (!record || Object.keys(record).length === 0) contractFault("adapter must declare a nonempty valid states object");
  const result: AssignmentStatus[] = [];
  for (const name of Object.keys(record)) {
    if (!Object.hasOwn(ASSIGNMENT_STATUS_BY_NAME, name) || record[name] !== ASSIGNMENT_STATUS_BY_NAME[name as AssignmentStatusName]) {
      contractFault("adapter states must use the canonical values for known state names");
    }
    const status = record[name] as AssignmentStatus;
    if (result.includes(status)) contractFault("adapter states must declare distinct primary statuses");
    result.push(status);
  }
  return Object.freeze(result);
}

function normalizeAssignmentSelection(
  supported: readonly AssignmentStatus[],
  selection: unknown,
): { readonly supported: boolean; readonly statuses: readonly AssignmentStatus[] } {
  let requested: AssignmentStatus[];
  if (selection === undefined) {
    requested = ["active"];
  } else if (selection === "all-supported") {
    requested = [...supported];
  } else {
    const values = dataArray(selection);
    if (!values || values.length === 0) contractFault("assignmentStatuses must be a nonempty array or all-supported");
    requested = [];
    for (const value of values) {
      if (!isAssignmentStatus(value)) contractFault("assignmentStatuses contains an invalid status");
      if (requested.includes(value)) contractFault("assignmentStatuses must not contain duplicate statuses");
      requested.push(value);
    }
  }
  if (requested.some((status) => !supported.includes(status))) {
    return Object.freeze({ supported: false, statuses: Object.freeze([]) });
  }
  const selected = supported.filter((status) => requested.includes(status));
  return Object.freeze({ supported: true, statuses: Object.freeze(selected) });
}

function inspectionClock(configuredClock: unknown): () => number {
  if (configuredClock !== undefined && typeof configuredClock !== "function") {
    contractFault("inspection clock must be a function");
  }
  return configuredClock === undefined ? Date.now : configuredClock as () => number;
}

function captureInspectionInstant(clock: () => number): number {
  const instant: unknown = clock();
  if (!Number.isSafeInteger(instant) || !Number.isFinite(new Date(instant as number).getTime())) {
    contractFault("inspection clock must return a safe integer epoch timestamp within the Date range");
  }
  return instant as number;
}

function classifyAssignment(
  assignment: InspectionRoleAssignment,
  instant: number,
): { readonly assignmentStatus: AssignmentStatus; readonly scheduleWindow: ScheduleWindow } {
  const schedules = normalizeSchedules(
    assignment.schedule === undefined ? undefined : [assignment.schedule],
    contractFault,
  );
  const scheduleWindow: ScheduleWindow = scheduleMatches(schedules, instant, contractFault) ? "open" : "closed";
  const assignmentStatus = assignment.startsAt !== undefined && instant < timestampValue(assignment.startsAt)
    ? "future"
    : assignment.expiresAt !== undefined && instant >= timestampValue(assignment.expiresAt)
      ? "expired"
      : scheduleWindow === "closed" ? "outside-schedule" : "active";
  return { assignmentStatus, scheduleWindow };
}

function accountReportEnvelope(budget: CopyBudget): void {
  const keys = ["status", "report", "roleAssignments", "directAllows", "directDenies"];
  const text = keys.reduce((total, key) => total + key.length, 0);
  if (budget.nodes + 5 > budget.maxNodes || budget.entries + keys.length > budget.maxEntries || budget.text + text > budget.maxText) {
    contractFault("inspection report exceeds output limits");
  }
  budget.nodes += 5;
  budget.entries += keys.length;
  budget.text += text;
}

function accountReportArrayItem(budget: CopyBudget, label: string): void {
  if (budget.entries + 1 > budget.maxEntries) contractFault(`${label} exceeds inspection report limits`);
  budget.entries += 1;
}

function copyInspectionAssignment<Action extends string, Status extends AssignmentStatus>(
  assignment: InspectionRoleAssignment,
  status: { readonly assignmentStatus: Status; readonly scheduleWindow: ScheduleWindow },
  actions: readonly InspectionAction<Action>[],
  budget: CopyBudget,
): InspectionRoleAssignmentReport<Action, Status> {
  return copyInspectionData<InspectionRoleAssignmentReport<Action, Status>>({ ...assignment, ...status, actions }, budget, "assignment report");
}

function copyInspectionEntry<Action extends string>(entry: InspectionDirectEntry<Action>, budget: CopyBudget): InspectionDirectEntry<Action> {
  return copyInspectionData<InspectionDirectEntry<Action>>(entry, budget, "direct-entry report");
}

function validateEntry<Action extends string>(value: unknown): value is InspectionDirectEntry<Action> {
  const entry = dataRecord(value, ["id", "principalId", "action", "effect", "scope", "startsAt", "expiresAt", "schedule", "restrictions"]);
  return entry !== undefined && validateActionFields<Action>(value) && typeof entry.id === "string" && entry.id.length > 0 &&
    typeof entry.principalId === "string" && (entry.effect === "grant" || entry.effect === "deny") && validScope(entry.scope);
}

/** Read one principal's access records for a required organization or an explicitly supported all-organizations view. */
export function inspectAccess<const Adapter extends AnyAccessInspectionAdapter>(
  adapter: Adapter,
  query: AccessInspectionQuery<Adapter["organizationField"], AdapterBroadCapability<Adapter>>,
  options?: AccessInspectionOptions<SupportedAssignmentStatuses<Adapter["states"]>>,
): Promise<AccessInspectionResult<Adapter["actionCatalog"][number], SupportedAssignmentStatuses<Adapter["states"]>, InspectionRoleNames<Adapter>>>;
export async function inspectAccess<
  Action extends string,
  OrganizationField extends string,
  States extends AssignmentStates,
  SupportsAllOrganizations extends boolean,
>(
  adapter: AccessInspectionAdapter<Action, OrganizationField, States, SupportsAllOrganizations>,
  query: AccessInspectionQuery<OrganizationField, SupportsAllOrganizations>,
  options?: AccessInspectionOptions<SupportedAssignmentStatuses<States>>,
): Promise<AccessInspectionResult<Action, SupportedAssignmentStatuses<States>>> {
  if (!adapter || typeof adapter !== "object") contractFault("adapter must be a valid inspection object");
  const statesInput = ownEnumerableDataProperty(adapter, "states");
  if (statesInput === INVALID_DATA_PROPERTY) contractFault("adapter must declare states as an own enumerable data property");
  const supportedStates = snapshotAssignmentStates(statesInput);
  const organizationField = adapter.organizationField;
  if (typeof adapter.read !== "function" || typeof organizationField !== "string" ||
    organizationField === "principalId" || organizationField === "organizationScope") {
    contractFault("adapter organization field must differ from reserved query fields and read must be a function");
  }
  const broadCapability = ownEnumerableDataProperty(adapter, "supportsAllOrganizations");
  if (broadCapability !== INVALID_DATA_PROPERTY && broadCapability !== undefined && broadCapability !== false && broadCapability !== true) {
    contractFault("supportsAllOrganizations must be a boolean data property when declared");
  }
  const queryRecord = dataRecord(query, ["principalId", organizationField, "organizationScope"]);
  if (!queryRecord || typeof queryRecord.principalId !== "string" || queryRecord.principalId.length === 0) {
    contractFault("principal query value must be a valid data property");
  }
  const allOrganizations = Object.hasOwn(queryRecord, "organizationScope");
  let organizationId: string | undefined;
  if (allOrganizations) {
    if (Object.keys(queryRecord).length !== 2 || queryRecord.organizationScope !== "all-organizations") {
      contractFault("all-organizations query must use only the explicit organizationScope selector");
    }
    if (broadCapability !== true) return Object.freeze({ status: "unsupported" });
  } else {
    if (Object.keys(queryRecord).length !== 2 || typeof queryRecord[organizationField] !== "string" || queryRecord[organizationField].length === 0) {
      contractFault("required principal and organization query values must be valid data properties");
    }
    organizationId = queryRecord[organizationField] as string;
  }
  const optionRecord = options === undefined ? undefined : dataRecord(options, ["now", "assignmentStatuses"]);
  if (options !== undefined && optionRecord === undefined) {
    contractFault("inspection options must be a plain data object containing only now and assignmentStatuses");
  }
  const clock = inspectionClock(optionRecord?.now);
  const selection = normalizeAssignmentSelection(supportedStates, optionRecord?.assignmentStatuses);
  if (!selection.supported) return Object.freeze({ status: "unsupported" });
  const inspectionInstant = captureInspectionInstant(clock);
  const readContext: AccessInspectionReadContext<SupportedAssignmentStatuses<States>> = Object.freeze({
    instant: inspectionInstant,
    assignmentStatuses: selection.statuses as readonly SupportedAssignmentStatuses<States>[],
  });
  const inspectionBudget = createCopyBudget({
    nodes: MAX_INSPECTION_NODES,
    entries: MAX_INSPECTION_ENTRIES,
    text: MAX_INSPECTION_TEXT,
    arrayLength: MAX_INSPECTION_ARRAY_LENGTH,
    depth: 40,
  });
  const roleAuthorityInput = dataRecord(adapter.roleDefinitions, ["kind", "definitions"]);
  if (!roleAuthorityInput || (roleAuthorityInput.kind !== "stored" && roleAuthorityInput.kind !== "code") ||
    (roleAuthorityInput.kind === "stored" && Object.hasOwn(roleAuthorityInput, "definitions"))) {
    contractFault("adapter role authority or action catalog is invalid");
  }
  const roleAuthorityPolicy = roleAuthorityInput.kind === "code" ? CODE_ROLE_AUTHORITY_COPY_POLICY : undefined;
  const roleAuthoritySnapshot = copyInspectionData<Record<string, unknown>>(roleAuthorityInput, inspectionBudget, "role authority", roleAuthorityPolicy);
  const roleAuthority = dataRecord(roleAuthoritySnapshot, ["kind", "definitions"]);
  const actionCatalogSnapshot = copyInspectionData<unknown[]>(adapter.actionCatalog, inspectionBudget, "action catalog");
  const actionCatalog = dataArray(actionCatalogSnapshot);
  if (!roleAuthority || !actionCatalog || !actionCatalog.every((action): action is string => typeof action === "string" && action.length > 0) ||
    new Set(actionCatalog).size !== actionCatalog.length) {
    contractFault("adapter role authority or action catalog is invalid");
  }

  const principalId = queryRecord.principalId as string;
  const readAdapter = adapter.read;
  const readQuery = Object.freeze(allOrganizations
    ? { principalId, organizationScope: "all-organizations" as const }
    : { principalId, [organizationField]: organizationId }) as AccessInspectionQuery<OrganizationField, SupportsAllOrganizations>;
  const result: unknown = await readAdapter.call(adapter, readQuery, readContext);
  const read = dataRecord(result, ["status", "assignments", "directEntries", "roleDefinitions"]);
  if (!read || (read.status !== "ok" && read.status !== "unsupported" && read.status !== "unavailable")) {
    contractFault("adapter returned an invalid result status or data properties");
  }
  if (read.status !== "ok") {
    if (Object.keys(read).length !== 1) contractFault("non-ok adapter results must not include data payloads");
    return Object.freeze({ status: read.status });
  }

  const readPayload = copyInspectionData<Record<string, unknown>>({
    assignments: read.assignments,
    directEntries: read.directEntries,
    ...(roleAuthority.kind === "stored" ? { roleDefinitions: read.roleDefinitions } : {}),
  }, inspectionBudget, "adapter result", ACCESS_INSPECTION_RESULT_COPY_POLICY);
  const assignmentRows = dataArray(readPayload.assignments);
  const directEntries = dataArray(readPayload.directEntries);
  if (!assignmentRows || !assignmentRows.every(validateAssignment) || !directEntries || !directEntries.every(validateEntry<Action>)) {
    contractFault("adapter must return complete, valid assignment and direct-entry arrays");
  }
  const definitionsRaw = roleAuthority.kind === "stored" ? readPayload.roleDefinitions : roleAuthority.definitions;
  const definitions = dataArray(definitionsRaw);
  if (!definitions || !definitions.every(validateDefinition<Action>)) {
    contractFault("the configured role-definition authority did not return valid definitions");
  }
  const actions = new Set<string>(actionCatalog);
  const definitionByName = new Map<string, {
    readonly definition: InspectionRoleDefinition<Action>;
    readonly applicableActions: readonly InspectionAction<Action>[];
  }>();
  for (const definition of definitions) {
    if (definitionByName.has(definition.name)) contractFault(`duplicate role definition ${definition.name}`);
    for (const action of definition.actions) {
      if (!actions.has(action.action)) contractFault(`unknown action ${action.action} in role definition ${definition.name}`);
    }
    definitionByName.set(definition.name, {
      definition,
      applicableActions: definition.actions.filter((action) => allOrganizations || action.scope === undefined || applicable(action.scope, organizationId)),
    });
  }

  accountReportEnvelope(inspectionBudget);
  const assignments: InspectionRoleAssignmentReport<Action, SupportedAssignmentStatuses<States>>[] = [];
  const seenAssignmentIds = new Set<string>();
  for (const assignment of assignmentRows) {
    if (assignment.principalId !== principalId) contractFault("adapter returned an assignment for another principal");
    if (!allOrganizations && !applicable(assignment.scope, organizationId)) continue;
    if (seenAssignmentIds.has(assignment.id)) contractFault(`duplicate assignment identity ${assignment.id}`);
    seenAssignmentIds.add(assignment.id);
    const role = definitionByName.get(assignment.roleName);
    if (!role) contractFault(`missing role definition for ${assignment.roleName}`);
    const classification = classifyAssignment(assignment, inspectionInstant);
    if (!selection.statuses.includes(classification.assignmentStatus)) continue;
    const actions = role.applicableActions;
    accountReportArrayItem(inspectionBudget, "role assignments");
    const selectedClassification = {
      ...classification,
      assignmentStatus: classification.assignmentStatus as SupportedAssignmentStatuses<States>,
    };
    assignments.push(copyInspectionAssignment(assignment, selectedClassification, actions, inspectionBudget));
  }

  const directAllows: InspectionDirectEntry<Action>[] = [];
  const directDenies: InspectionDirectEntry<Action>[] = [];
  const seenEntryIds = new Set<string>();
  for (const entry of directEntries) {
    if (entry.principalId !== principalId) contractFault("adapter returned a direct entry for another principal");
    if (!allOrganizations && !applicable(entry.scope, organizationId)) continue;
    if (seenEntryIds.has(entry.id)) contractFault(`duplicate direct-entry identity ${entry.id}`);
    if (!actions.has(entry.action)) contractFault(`unknown direct action ${entry.action}`);
    seenEntryIds.add(entry.id);
    const target = entry.effect === "grant" ? directAllows : directDenies;
    accountReportArrayItem(inspectionBudget, entry.effect === "grant" ? "direct allows" : "direct denies");
    target.push(copyInspectionEntry(entry, inspectionBudget));
  }

  return Object.freeze({ status: "ok", report: Object.freeze({
    roleAssignments: Object.freeze(assignments),
    directAllows: Object.freeze(directAllows),
    directDenies: Object.freeze(directDenies),
  }) });
}
