---
name: implement
description: "Implementation worker for TDD, code changes and focused proof. Loaded by feature-implement. Returns evidence to the lifecycle owner; does not commit, push, report ready or merge."
disable-model-invocation: true
---

# Implement — TDD Worker

This skill is called by `feature-implement` (Step 4). It handles implementation and focused proof only. Follow the [canonical engineering review policy](../../../docs/engineering-workflow.md#canonical-engineering-review-policy) for lifecycle order. It does not run architecture assessment or independent review, commit, push, open PRs, or merge. The lifecycle owner orders those steps.

## What to do

1. Use TDD at pre-agreed seams (red → green per slice).
2. Run typechecking after each slice.
3. Run the single test file after each slice.
4. Keep focused evidence tied to the exact source tree; the lifecycle owner runs full verification at the proper boundary.

## What NOT to do

- Do NOT run code-review. Code-review is step 5.5, owned by feature-implement,
  and runs after debate and test-audit (not inside implement).
- Do NOT push. Push is step 6 (orchestrated by feature-implement).
- Do NOT commit, report ready or merge.

## When done

Stop and let `feature-implement` proceed to the next step (quality check →
debate → test-audit → code-review → guard → push).
