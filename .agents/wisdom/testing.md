# Testing Wisdom

## Packed consumers must not resolve through workspace links

Created: 2026-12-01. Date source: capture date. Reviewed: 2026-12-01.

A build fixture can print 'packed consumer' while still importing workspace links. Pack once, install the actual local archives offline outside the repository, compare installed bytes and test every advertised export condition. Record hashes and the exact runtime/compiler versions; a package engine range is not a tested matrix.

Recent workerd versions expose `process` and `Buffer` without explicit Node compatibility flags. To prove a runtime-neutral package does not need them, mask those globals before importing its module graph. Workerd's virtual module resolver also needs explicit aliases for npm-style bare imports inside package directories. Keep those aliases in the retained configuration, not edits to the packed JavaScript.

## Test generated workerd package registrations

Created: 2026-12-27. Date source: capture date. Reviewed: 2026-12-27.

A packed worker mode can import `@mizan/memory` while registering only Core and Compose. Dependency aliases do not register the imported package's root or its built modules. Workspace tests can also miss a supported root type that was removed from the package barrel.

**Always**: For each packed consumer mode, test that its generated workerd registry contains every imported package root and built JavaScript module. Import supported types from the package root in the packed fixture.

## Test role selection without timing thresholds

Created: 2026-12-27. Date source: capture date. Reviewed: 2026-12-27.

A memory source can normalize the full role catalog for every principal on every request. Elapsed-time assertions are noisy and do not show which definitions reached normalization.

**Always**: Test that role selection returns only distinct definitions named by assignments. Keep the assignment list intact and test duplicate-assignment behavior separately.

## Gallery saves need interaction characterization

The historical gallery already rechecked update permission at Save. Opening an editor as Admin, switching to Support, then dispatching a retained Save click denied the mutation and kept the car unchanged. The actual defects were stale trace output, restored controls and drafts lost during refresh.

**Always**: Exercise the real browser before naming a regression. Keep a passing authorization case as characterization, and use separate failing assertions for display defects. Browser tests should isolate storage, wait for stable layout before pointer input and avoid depending on optional remote fonts.

## Await all async assertions (🟡 Minor / false-positive risk)

Created: 2026-07-19. Date source: first recorded on develop at `e15bb6c`. Reviewed: 2026-12-01.

`expect(promise).rejects.toThrow(...)` returns a promise — if you don't `await` it, the test can finish before the assertion runs, producing false positives. This applies to both `.rejects` and `.resolves`.

**Always**:
```typescript
// ✅ Correct
await expect(auth.can("x")).rejects.toThrow(/error/i);
await expect(auth.can("x")).resolves.toBe(true);

// ❌ Wrong — test can pass even if assertion fails
expect(auth.can("x")).rejects.toThrow(/error/i);
```

## Test contract violations explicitly

Created: 2026-07-19. Date source: first recorded on develop at `e15bb6c`. Reviewed: 2026-12-01.

When the spec says "malformed output is surfaced as a developer-facing error", test every malformation path:

- Unknown status
- Missing or non-array facts (empty array is valid — means no facts)
- Null/undefined outcome
- Invalid fact entries (missing permission, unknown effect)

## Test the complete end-to-end path

Created: 2026-07-19. Date source: first recorded on develop at `e15bb6c`. Reviewed: 2026-12-01.

Don't stop at unit-testing the evaluator in isolation. For the legacy API,
wire up `useMemoryAdapter` and verify the principal, adapter and core decision
path. For compose, exercise its authorizer and plan path instead. Test through
the public API that owns the contract rather than copying an old setup.

## Test distinct behavior, not a fixed number of tests

Created: 2026-12-01. Date source: capture date. Reviewed: 2026-12-01.

Issue [#50](https://github.com/AmaraNecib/mizan/issues/50) cites the historical
"10 same-pattern tests < 3 diverse tests" advice and PR #44's schedule tests.
The quotation comes from the issue report, not the reviewed version of
`testing.md` at `2888bbb`. It is not an active numeric test limit.

For each test, name the behavior or boundary it protects. Shared setup does
not make coverage redundant. Inclusive starts, exclusive ends, overnight
windows and timezone conversion can need similar-looking cases. Remove a
case only when another proves the same contract and removing it loses no
behavioral coverage. Keep a short acceptance-criterion-to-case map in review
evidence. Test count alone neither proves diversity nor proves duplication.

## Denial-overrides-grant must be tested cross-source

Created: 2026-07-19. Date source: first recorded on develop at `e15bb6c`. Reviewed: 2026-12-01.

Test that a denial from source B overrides a grant from source A, not just within the same source list. The cross-source case is the one that most easily regresses.

## Control lifecycle deadlines with fake timers

Short real-time sleeps made browser-driver timeout tests sensitive to a busy event loop. The driver accepts an injected clock and timers for bounded waits.

**Always**: use manual timers and deferred promises to trigger timeout and cleanup stages. Assert each asynchronous cleanup finishes before its operation settles.

## Diagnose workspace test failures before changing code

Created: 2026-12-03. Date source: capture date.

The root `bun run test` fans out package suites. Under concurrent browser and compose workloads, existing tests with a 5-second timeout exceeded that budget; the demo suite also needs `BROWSER_EXECUTABLE` set. The same package suites passed when run sequentially with the local Chromium path configured.

**Always**: inspect the failed test and environment first. Run affected packages sequentially to distinguish resource-timeout failures from product regressions, but record a failing root command as failing rather than relabeling the serial run as its result.
