# Composed evidence example

Run from the repository root:

```bash
bun run examples/composed-evidence/main.ts
bun node_modules/typescript/bin/tsc --project examples/composed-evidence/tsconfig.json
```

This local example uses actual `@mizan/compose` and `@mizan/core` exports with in-memory fixtures. It shows:

- A cache `miss` falling through to a complete source, while complete-empty is accepted and stops fallback.
- A required grant contributor combined with a required denial contributor; core returns deny when the denial matches.
- A receipt retaining its stored subject/partition/scope binding, revision, consistency, `dataAsOf`, and acceptance limit.
- Evidence aging past `maxAgeMs` becoming indeterminate rather than being used to allow.

`current` and revision values are fixture assertions, not guarantees Mizan can independently establish. Independent contributor reads do not prove that their facts coexisted in one aggregate snapshot. The source must use its own transaction or revision protocol when that matters. Authorization and a later write are not atomic; the host must enforce them within its persistence boundary.

The interactive decision demo remains in `examples/interactive-decision-demo` and is not replaced by this runnable composition example. #62 may reuse selected receipts to revalidate and rerun the full evaluator after async conditions; this example and #61 do not implement conditions or guards.
