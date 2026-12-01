# Testing Wisdom

## Gallery saves need interaction characterization

The historical gallery already rechecked update permission at Save. Opening an editor as Admin, switching to Support, then dispatching a retained Save click denied the mutation and kept the car unchanged. The actual defects were stale trace output, restored controls and drafts lost during refresh.

**Always**: Exercise the real browser before naming a regression. Keep a passing authorization case as characterization, and use separate failing assertions for display defects. Browser tests should isolate storage, wait for stable layout before pointer input and avoid depending on optional remote fonts.

## Await all async assertions (🟡 Minor / false-positive risk)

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

When the spec says "malformed output is surfaced as a developer-facing error", test every malformation path:

- Unknown status
- Missing or non-array facts (empty array is valid — means no facts)
- Null/undefined outcome
- Non-array facts
- Invalid fact entries (missing permission, unknown effect)

## Test the complete end-to-end path

Don't stop at unit-testing the evaluator in isolation. Wire up the real adapter (`useMemoryAdapter`) and verify the full principal → adapter → core → decision flow. This catches integration bugs in source registration and fact collection.

## Denial-overrides-grant must be tested cross-source

Test that a denial from source B overrides a grant from source A, not just within the same source list. The cross-source case is the one that most easily regresses.

## Control lifecycle deadlines with fake timers

Short real-time sleeps made browser-driver timeout tests sensitive to a busy event loop. The driver accepts an injected clock and timers for bounded waits.

**Always**: use manual timers and deferred promises to trigger timeout and cleanup stages. Assert each asynchronous cleanup finishes before its operation settles.
