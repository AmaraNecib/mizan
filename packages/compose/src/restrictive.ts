import { AuthorizationFault } from "@mizan/core";
import type { SourceQuery } from "./index.js";

export type GuardOutcome =
  | { readonly status: "pass"; readonly validUntil?: number }
  | { readonly status: "deny"; readonly code: string }
  | { readonly status: "unavailable"; readonly code: string };
export type ConditionOutcome =
  | { readonly status: "pass" }
  | { readonly status: "deny" }
  | { readonly status: "unavailable"; readonly code: string };
export type ResourceCondition<Context, Resource> = {
  readonly validate: (value: unknown) => value is Resource;
  readonly test: (context: Context, resource: Resource) => ConditionOutcome | PromiseLike<ConditionOutcome>;
};
export type Guard<Context> = (query: SourceQuery<Context>) => GuardOutcome | PromiseLike<GuardOutcome>;

function record(value: unknown, label: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new AuthorizationFault(`${label} returned a malformed result`);
  }
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) throw new AuthorizationFault(`${label} returned a malformed result`);
  const result: Record<string, unknown> = Object.create(null);
  for (const key of Reflect.ownKeys(value)) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (typeof key !== "string" || !descriptor || !("value" in descriptor)) {
      throw new AuthorizationFault(`${label} result must contain plain data properties`);
    }
    result[key] = descriptor.value;
  }
  return result;
}

export function readGuardOutcome(value: unknown): GuardOutcome {
  const result = record(value, "Guard");
  if (result.status === "pass") {
    if (Reflect.ownKeys(result).some((key) => key !== "status" && key !== "validUntil")) throw new AuthorizationFault("Guard outcome contains an unsupported field");
    if (result.validUntil !== undefined && (typeof result.validUntil !== "number" || !Number.isSafeInteger(result.validUntil))) {
      throw new AuthorizationFault("Guard validUntil must be safe integer epoch milliseconds");
    }
    return result.validUntil === undefined ? { status: "pass" } : { status: "pass", validUntil: result.validUntil };
  }
  if (result.status === "deny" || result.status === "unavailable") {
    if (Reflect.ownKeys(result).some((key) => key !== "status" && key !== "code")
      || typeof result.code !== "string" || result.code.length === 0) {
      throw new AuthorizationFault("Guard outcome requires a code and supported fields");
    }
    return { status: result.status, code: result.code };
  }
  throw new AuthorizationFault("Guard returned an unknown status");
}

export function readConditionOutcome(value: unknown): ConditionOutcome {
  const result = record(value, "Resource condition");
  if (result.status === "pass" || result.status === "deny") {
    if (Reflect.ownKeys(result).length !== 1) throw new AuthorizationFault("Condition outcome contains unsupported fields");
    return { status: result.status };
  }
  if (result.status === "unavailable") {
    if (Reflect.ownKeys(result).some((key) => key !== "status" && key !== "code")
      || typeof result.code !== "string" || result.code.length === 0) {
      throw new AuthorizationFault("Unavailable condition requires a code");
    }
    return { status: "unavailable", code: result.code };
  }
  throw new AuthorizationFault("Resource condition returned an unknown status");
}
