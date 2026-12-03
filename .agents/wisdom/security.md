# Security Wisdom

## Retain restrictions across asynchronous conditions

Rerun guards after evidence acquisition and after a passing asynchronous resource condition, but never refresh an expired passing deadline. Preserve every original pass and recheck its deadline before returning allow. Retain selected evidence and each receipt's own acceptance budget, then reevaluate the complete snapshot at the latest instant. A newly active denial from another required contributor still wins.

Final guard callbacks can also outlast an earlier condition pass. On a prospective allow path, recheck the condition at most once after those guards as the last asynchronous policy callback. Check cancellation, retained deadlines, receipt acceptance and the full evaluator before starting it and after a pass. Conditions must be safe to repeat with the same resource; a stale host snapshot and independent callbacks cannot provide atomic ownership or write guarantees.

Exact actions must inspect every matching namespace route. Comparing an exact key's string length with a route length misses one-character leaves such as `files.x` under `files.*`. Require explicit restrictive declarations there too.

A resource predicate and its test callback must share one inferred resource type. An erased `never` callback parameter accepts narrower callbacks and is not a public validation constraint. Keep expected-negative declaration cases for mismatched resource shapes and annotated imported definitions.

## Gregorian formatting needs an era for date-specific grants

Created: 2026-11-27. Date source: first recorded on develop at `fc64d52`. Reviewed: 2026-12-01.

`Intl.DateTimeFormat` returns era-relative years. Without an explicit era, a BCE instant can look like CE year 0001 and match a date-specific grant. The direct evaluator accepts negative epoch milliseconds, so this is a reachable false allow.

**Always**: Request the Gregorian era and convert BC years to astronomical year numbering before local calendar arithmetic. Keep a public evaluator regression that denies a BCE instant against a CE date grant.

## Timezone rejection must cover aliases and case variants

Created: 2026-11-27. Date source: first recorded on develop at `fc64d52`. Reviewed: 2026-12-01.

`Intl.DateTimeFormat` accepts case-insensitive timezone names and fixed-offset aliases such as `GMT0` and `Etc/GMT`. A case-sensitive filter for `Etc/GMT+` misses both aliases and lowercase offset names.

**Always**: Enforce the declared timezone contract before constructing the formatter. Test rejected aliases through `evaluate` and `expandRoles`, plus supported UTC names so validation does not remove the documented exception.

## Duplicate source names silently override (🟠 Major)

Created: 2026-07-19. Date source: first recorded on develop at `e15bb6c`. Reviewed: 2026-12-01.

Scope: legacy `registerSource` in `packages/core/src/index.ts`.

`Map.set()` silently overwrites entries. If a denial source is registered then accidentally re-registered with a grant-only resolver, the denial disappears and authorization could flip to allow.

**Always**: Check for existing keys before registering. Throw on duplicates.

## Unavailable source must fail closed (🔴 Critical)

Created: 2026-07-19. Date source: first recorded on develop at `e15bb6c`. Reviewed: 2026-12-01.

Scope: legacy `SourceOutcome` collection in `packages/core/src/index.ts`.
Compose instead models noncomplete evidence and supports declared fallback;
its behavior is governed by the compose contract, not a blanket throw rule.

When a source returns `status: "unavailable"`, you cannot silently skip it — the unavailable source might contain a denial that overrides a grant from another source. Skipping it opens an allow path.

**Always**: Treat `"unavailable"` as a hard error — throw or return a structured denial. Never continue evaluation.

## Null outcome from resolver (🟠 Major)

Created: 2026-07-19. Date source: first recorded on develop at `e15bb6c`. Reviewed: 2026-12-01.

Scope: legacy `SourceOutcome` validation in `packages/core/src/index.ts`.

A resolver can return `null` (or `undefined`) instead of a proper `SourceOutcome`. Accessing `.status` on null crashes with a cryptic `TypeError`, and if it somehow slips past, the authorization decision is undefined behavior.

**Always**: Validate the outcome object itself before accessing its properties. Throw a descriptive contract-violation error.

## Source should not expose decisions (💡 Design Principle)

Created: 2026-07-19. Date source: first recorded on develop at `e15bb6c`. Reviewed: 2026-12-01.

Scope: the legacy memory adapter in `packages/memory/src/index.ts`.

The memory adapter returns `SourceOutcome` with facts only — no `decision` field. The core owns the decision. An adapter that smuggles a final allow/deny breaks the separation and can produce conflicting outcomes.

**Always**: Verify adapters return facts, not decisions. Test that `"decision" in outcome` is false.

## Validate and project adapter inspection data (🟠 Major)

TypeScript adapter types do not validate values read from storage. A malformed timestamp can pass as a string, and spreading a database row into a public report can expose internal columns.

**Always**: Validate dates and scopes at the runtime seam. Reject undeclared row fields or construct reports from an explicit allowlist.

## Copy validated data without changing its meaning

Created: 2026-11-28. Date source: first recorded on develop at `c1cabaa`. Reviewed: 2026-12-01.

Compose review found that enumerable-only copies dropped checked policy fields, and shared receipt requirements let one resolution change later acceptance. Reading a status getter before validation also bypassed the typed-fault contract.

**Always**: Copy checked own data descriptors, including non-enumerable fields. Reject accessors before reading discriminants. Give method callbacks isolated declaration copies and each receipt its own acceptance requirements. Bound recursive data validation and reject cycles with `AuthorizationFault`.

## Check cancellation between composed callbacks

Created: 2026-12-01. Date source: first recorded on develop at `2888bbb`. Reviewed: 2026-12-01.

A final authorizer cancellation check prevents allow but does not stop later fallback or required-source callbacks. Check the live signal before each child resolution. Stop with noncomplete evidence rather than a partial complete receipt set, so final validation cannot mistake cancelled work for malformed contribution coverage. Validate a child result that already fulfilled before moving to the next checkpoint.

## Preserve set semantics across fallback alternatives

Created: 2026-12-01. Date source: first recorded on develop at `2888bbb`. Reviewed: 2026-12-01.

Fallback alternatives can declare identical recognition sets in different orders. Source-local declaration order remains checked by `accept`, but the selected receipt must satisfy the outer plan by set coverage. Comparing its order to the first alternative rejects a valid later answer. Keep the receipt metadata unchanged and test this through the authorizer, not only `plan.resolve`.

## Validate structural evidence before fallback can discard it

Created: 2026-12-01. Date source: first recorded on develop at `2888bbb`. Reviewed: 2026-12-01.

An expired structural-plan receipt can contain malformed facts. If fallback checks age before validating those facts, a later valid answer hides a contract fault. Validate every selected snapshot before treating assurance failure as a recoverable alternative. Share snapshot budgets across the complete selected receipt set, so splitting facts among contributors cannot bypass a plan limit.

## Bound snapshot copies by width and text as well as depth

Created: 2026-11-28. Date source: first recorded on develop at `c1cabaa`. Reviewed: 2026-12-01.

Depth and cycle checks do not bound broad arrays, wide scopes or repeated references. Compose now checks root array lengths before key enumeration and shares entry/text budgets across facts and known actions. Oversized evidence is a contract fault, never a partial snapshot. Removing the receipt-tree clone is safe only when its container and each field still receive descriptor-based validation. Keep the source and structural-plan snapshot copies because public plan wrappers can mutate their results.

**Always**: Count repeated occurrences, object property names and both snapshot arrays. Document reflection and source-allocation costs that JavaScript validation cannot prevent. Do not describe a traversal budget as an exact memory bound.
