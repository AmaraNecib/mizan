# @mizan/compose

`@mizan/compose` acquires bound evidence through host-authored source plans and sends complete facts to `@mizan/core`. It does not own authentication, storage, caching, or authorization decisions.

```ts
import { accept, createAuthorizer, type Source } from "@mizan/compose";

type RequestContext = { userId: string; tenantId: string };
const source: Source<RequestContext> = {
  contribution: "permissions",
  recognitionDomains: ["catalog"],
  resolve: async (query) => ({
    status: "complete",
    binding: {
      subjectId: query.context.userId,
      partitionKey: query.context.tenantId,
      action: query.action,
      scope: { tenant: query.context.tenantId },
    },
    contribution: "permissions",
    recognitionDomains: ["catalog"],
    snapshot: {
      knownActions: ["files.read"],
      facts: [{ permission: "files.read", effect: "grant" }],
    },
    assurance: { consistency: "current", dataAsOf: query.startedAt },
  }),
};
const plan = accept(source, { consistency: "current", maxAgeMs: 1_000 });
const authorizer = createAuthorizer({
  policy: { riskLevels: ["low", "high"] },
  bindContext: (context: RequestContext) => ({
    subjectId: context.userId,
    partitionKey: context.tenantId,
    scope: { tenant: context.tenantId },
  }),
  actions: { "files.read": { source: plan, recognitionRequirements: ["catalog"] } },
  clock: () => 1_000,
});
const request = authorizer.forContext({ userId: "u1", tenantId: "t1" });
const decision = await request.decide("files.read");
const allowed = await request.can("files.read");
```

A complete empty snapshot is a valid answer and evaluates to deny when no grant applies. A `miss` becomes `evidence-incomplete`; an `unavailable` result becomes `evidence-unavailable`. Malformed output throws `AuthorizationFault`. `can()` is true only for an allow. Each call acquires evidence again. Keep the verified context stable for the lifetime of its request handle; Mizan copies the binding but does not deep-freeze host context.

Exact action keys are inferred from `actions`, and each exact key is registered as a known action. That static definition remains recognized even if the source omits it from `knownActions`; omission cannot revoke a static key. `unknownPermissions` applies to unknown keys selected by a route, not to an exact key. Use `decideDynamic({ action })` for runtime-defined keys, with runtime recognition supplied by the source. Namespace routes (`"files.*"`) and a global route (`"*"`) can select a source for runtime keys. A route does not define every matching action.

Each authorizer compares clock samples with its own last valid sample, in actual sample order across all calls and handles. Clock state belongs to the authorizer instance created at construction, but construction itself does not sample the clock. Equal samples are valid. Invalid or decreasing samples throw `AuthorizationFault` and do not replace the last valid sample. Separate authorizer instances remain independent, even when they use the same clock function. Async completion order does not change the order in which samples are checked. The clock tracks validity and monotonicity only; it does not cache evidence.

## Restrictive guards and resource decisions

An action or route may declare ordered guards and a resource condition. Guards run in order before evidence acquisition, again after acquisition, and after a passing resource condition. Every passing deadline is retained, including the original one. A later pass cannot extend an earlier deadline. `pass` permits evaluation to continue but never grants an action. `deny` returns `guard-denied`; expected `unavailable` returns `guard-unavailable`. A pass with `validUntil` becomes `guard-expired` at that instant. Translate expected timeouts and outages to `unavailable` in the host callback. Other callback rejections propagate unless the request signal is aborted, in which case Mizan returns `cancelled`. Malformed fulfilled callback data remains a contract fault even if cancellation occurs during the callback.

A resource condition pairs a type guard with an async test:

```ts
const ownedFile = {
  validate: (value: unknown): value is { ownerId: string } =>
    typeof value === "object" && value !== null && "ownerId" in value
      && typeof value.ownerId === "string",
  test: async (context: RequestContext, file: { ownerId: string }) =>
    file.ownerId === context.userId ? { status: "pass" as const } : { status: "deny" as const },
};

const authorizer = createAuthorizer({
  policy: { riskLevels: ["low", "high"] },
  bindContext: (context: RequestContext) => ({
    subjectId: context.userId, partitionKey: context.tenantId,
    scope: { tenant: context.tenantId },
  }),
  actions: { "files.read": {
    source: plan, recognitionRequirements: ["catalog"], condition: ownedFile,
  } },
});
const request = authorizer.forContext({ userId: "u1", tenantId: "t1" });
await request.can("files.read", { ownerId: "u1" });
```

TypeScript requires the resource on static `can` and `decide` calls. `decideDynamic({ action, resource })` uses the same selected action/route contract and validates the resource at runtime. Missing or malformed required resources throw `AuthorizationFault`; a passing condition cannot create a grant. After an async condition passes, Mizan samples the latest time, rechecks guards and each receipt's own acceptance limit, then reevaluates the full retained snapshot. When final guards ran and the decision still allows, Mizan calls the condition once more as its last asynchronous policy callback, then repeats cancellation, deadline, receipt-age, and full-snapshot checks. Conditions can run twice, must be safe to repeat, and receive the same resource object. They cannot refresh a host-supplied snapshot that has gone stale. A newly active denial wins. Independent callbacks do not make ownership checks, guards, or a later host write atomic.

An exact action or more-specific route cannot omit a guard or resource condition declared by a matching broader route. Redeclare the requirement on the narrower definition, or use `condition: null` to state explicitly that its selected definition has no resource condition. `guards: []` is valid when the narrower definition explicitly declares no guards.

## Exact-action joint grant observations

Use `forAction` only when one host callback can observe both the grant attributes and every shared restriction for the selected resource:

```ts
import { forAction } from "@mizan/compose";

const editRule = forAction<RequestContext>()
  .action("files.edit", isFileReference)
  .observe(async ({ action, context, resource, signal, confirmation }) => {
    const current = await fileStore.observeEditAuthorization({
      action, fileId: resource.id, userId: context.userId, signal,
    });
    if (current.status === "unavailable") return { status: "unavailable", code: current.code } as const;
    if (current.frozen) return { status: "deny" } as const;
    const observation = current.ownerReadUnavailable
      ? { status: "grant-unavailable" as const, code: "owner-read-unavailable" }
      : current.ownerId === context.userId ? { status: "match" as const } : { status: "no-match" as const };
    return {
      ...observation,
      confirmCurrent(binding) {
        if (binding !== confirmation || !current.protectionProof.covers(binding)) {
          return { status: "shared-unavailable", code: "protection-proof-invalid" } as const;
        }
        return { status: "confirmed" } as const;
      },
    };
  });

const authorizer = createAuthorizer({
  policy: { riskLevels: ["low"] },
  bindContext: (context: RequestContext) => ({
    subjectId: context.userId, partitionKey: context.tenantId, scope: { tenant: context.tenantId },
  }),
  actions: { "files.edit": {
    source: plan, recognitionRequirements: ["catalog"], grant: editRule,
  } },
});
```

`match` and `no-match` both require a `confirmCurrent` function. Mizan calls it synchronously with a frozen request envelope, a bounded deep-frozen copy of the resource, and opaque identities for the actual selected receipts. Grant resources must be supported plain data within Compose's snapshot limits; unsupported or oversized values throw `AuthorizationFault`. It must attest this exact observation without I/O; a missing function, malformed result, or Promise is a contract fault. Return `confirmed`, `shared-unavailable`, `evidence-unavailable`, or `grant-unavailable`. `deny` is terminal and needs no confirmation. `unavailable` means the required shared observation could not be established. Initial `grant-unavailable` still needs confirmation of shared restrictions.

The confirmation is a host trust claim, not a Mizan-verified database lock. The host must arrange for `protectionProof.covers(binding)` to be a synchronous check of a protected observation; it must not issue a second query or retry. Bind its proof to the selected receipts as well as the frozen request. Confirmation cannot turn an earlier `no-match` into a match or add a grant when the optional grant read was unavailable. `grant-unavailable` can preserve only an independent grant that the canonical evaluator already allows, and only when the shared state is confirmed.

Mizan calls the async observation once, after required evidence. It rejects a grant action that has standalone guards, including guards inherited from a matching route: a separate guard callback could not share the same protection boundary. Put mandatory restrictions into the joint host observation. It also accepts no separate `condition` with a grant rule. If required denial-bearing evidence must be consistent with the observation, the host contract must protect both reads. Compose does not infer that consistency from independent `current` claims. Mizan does not own a transaction and does not make the later protected write atomic with `allow`. A later host await or write is outside the observation; the host must enforce its own concurrency boundary.

Mizan adds a matching candidate grant only when the canonical evaluator found no applicable grant. It passes the combined snapshot, including that candidate, through the core evaluator, so explicit denials still win. It does not widen recognized actions or scopes. After synchronous confirmation, Mizan rechecks cancellation, the original receipt acceptance limits, and the latest clock sample. Standalone guard deadlines do not apply because those configurations are rejected. If the candidate exceeds an existing snapshot budget, Mizan returns `grant-unavailable`; it never removes evidence or raises a limit. Grant rules are exact-action only and cannot be attached to routes or combined with legacy `condition` callbacks.

Keep grant rules in `actions`. If you pass the first three type arguments to `createAuthorizer` and `routes` is typed as a named interface, pass that interface as the fourth type argument (`Routes`). You can also omit the type arguments and let TypeScript infer them. This lets TypeScript check each route for a misplaced grant.

## Fallback and required contributors

`accept(source, requirements)` creates a one-contribution plan. `fallback([first, second], { onUnavailable: "continue" })` tries equivalent alternatives in order. Alternatives must declare identical contribution and recognition-domain sets. A `miss` means no answer was found; a complete empty snapshot is an answer and stops fallback. An unacceptable receipt may fall through. Unavailability stops by default; only explicit `onUnavailable: "continue"` permits trying another alternative. If no answer wins, unavailable outranks assurance-unmet, which outranks evidence-incomplete. Malformed data and unexpected exceptions always propagate.

`all({ grants, denials })` requires disjoint nonempty contribution declarations and waits for every contributor before exposing receipts. It unions facts and known actions only after all required results are complete and accepted. Missing, unavailable, or unacceptable required evidence makes the whole result indeterminate; a grant cannot erase a failed denial-bearing contributor. Repeated plan positions resolve separately. Plans do not memoize or retry. Both combinators check a live cancellation signal before invoking each child plan. Cancellation stops acquisition with an incomplete plan result; the authorizer reports `cancelled`, not evidence-incomplete. Already fulfilled child results are still validated.

The authorizer validates every selected receipt against the plan declaration: all contributions exactly once, all recognition domains covered, and every binding identical to the current query. Each receipt keeps its own original binding, revision, consistency, `dataAsOf`, and `Acceptance`. Acceptance is checked when the source plan resolves and again at the final evaluation instant, so an early receipt can age out while another contributor loads. Mizan never reacquires a source during that final check.

`current` is a host assertion about the source's read guarantee; a revision is diagnostic unless the host validates it. Independent current contributors do not form one aggregate database snapshot. Use a shared host transaction/snapshot protocol when cross-source consistency matters. The later authorization check and a protected write are not atomic either; the host must enforce both within its own transaction or concurrency boundary.

## Snapshot copy limits

Compose rejects oversized source snapshots with `AuthorizationFault`, including snapshots returned by host-authored structural plans. It never truncates facts or recognition information. These fixed limits apply at each source boundary and across the complete selected receipt set at each plan validation boundary:

| Limit | Maximum |
| --- | --- |
| Slots in each source `facts` or `knownActions` array | 10,000 |
| Combined array slots and object properties visited inside both arrays | 100,000 |
| Combined UTF-16 code units in string values and object property names inside both arrays | 1,000,000 |
| Nesting depth from each array root at depth zero | 64 |

Repeated occurrences count separately, even when they reference the same object or string. Object property names count toward the text budget; numeric array index names do not. Circular data, accessors, holes, non-plain data and unsupported fields remain faults. Container entry budgets are checked before copying their children; the two root array lengths are checked before enumerating their keys. Exact static action recognition may append one key after these source limits. An exact-action grant candidate consumes the same fact, entry, and text budgets as any other fact.

An `accept` plan copies source snapshot data, and the authorizer copies the selected evidence again because structural plan wrappers can change it. The authorizer does not deep-copy the entire receipt tree or deep-copy the validated snapshot a third time before core evaluation. Core still performs its own full input validation and normalization. Complete-empty evidence, binding checks and retained acceptance requirements are unchanged.

## Binding scopes

Context and returned scopes allow up to 10,000 own dimensions and 1,000,000 UTF-16 units across names and values. An over-limit scope faults as a whole. Returned subject, partition and action must match before the scope is copied; dimension order does not matter. JavaScript allocates the own-key list before its size can be checked.

## Recognition-domain copy limits

Source and structural-plan `recognitionDomains`, action/route `recognitionRequirements`, and returned evidence domains each have independent limits of 10,000 array slots and 1,000,000 combined UTF-16 code units. A single domain cannot exceed that text budget. Limits are checked before copying the affected entries. Duplicate detection and required-domain coverage use sets. Empty arrays remain valid; domains must otherwise be unique, non-empty strings in plain arrays without holes, accessors or extra properties.

For a source passed to `accept`, returned domain cardinality and order must match its captured source declaration. Structural plans and combinators require exact set coverage across their selected receipts, without missing or extra domains. Receipt domain order is retained, so fallback can choose an equivalent source whose declaration lists the same domains in another order. Built-in combinators also validate each child against its own declaration. Compose never truncates or normalizes domains. These metadata limits do not consume or change the separate snapshot budgets above. Oversized configuration or returned domains throw `AuthorizationFault`.

These are deterministic traversal/copy limits, not an exact heap-byte or CPU-time guarantee. Source allocation happens before validation. JavaScript key reflection allocates a key list for a record before its width can be checked; Proxy traps and host callbacks can also execute arbitrary work. Metadata outside `facts` and `knownActions` is not covered by the snapshot budgets; recognition arrays have the separate limits above. Reflection still enumerates all own keys to reject extra array properties, so arbitrary property counts and Proxy traps are not an exact resource guarantee. Hosts must keep source implementations and input construction under their own resource controls. A host whose complete action-scoped snapshot exceeds a limit must change its source coverage or use trusted direct core evaluation, not drop grants or denials to fit. Core's direct evaluator and normalization limits are unchanged.

Contribution declarations have the same 10,000-slot and 1,000,000-code-unit limits as recognition-domain declarations. A composed selected snapshot shares the facts, known-action, entry and text budgets across receipts; splitting evidence cannot bypass those limits.

Run the local example with `bun run examples/composed-evidence/main.ts`. It uses the installed workspace exports without a new workspace or dependency declaration.

Fallback and required contributors remain explicit plans. Guards and resource conditions only restrict the decision; they never replace missing required evidence.
