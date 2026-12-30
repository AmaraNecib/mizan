---
name: feature-implement
description: "Mandatory lifecycle orchestrator for code-changing issues. Delegates to implement, debate, guard, code-review, capture-wisdom. Read this first when the user says 'work on issue #N' or 'implement this feature'."
---

# Feature Implementation Orchestration

**Start here.** This is the mandatory entry point for all feature work.
Read `@docs/engineering-workflow.md` and active `.agents/wisdom/*.md` first.
Load `capture-wisdom` to check the [monthly wisdom review](../../../docs/agents/wisdom-review.md)
due date at task start. If due, coordinate assignment through that process;
only the assigned rotation owner performs the review and edits. Complete the
rotation before opening the task's PR. Do not treat archived lessons as current policy.

## Enforced order

Do not skip or reorder these steps.

### 1. Tier and base SHA

Record the review tier and base SHA. All changes require independent `debate`, `test-audit` and `code-review` lenses. A tier may add scrutiny but never removes a lens. Pass the tier and evidence SHA to `guard`.

**Resolve base commit once:**

1. Determine target branch: default `develop`. If the PR specifies a different
   base, use that.
2. Fetch: `git fetch origin <target-remote-ref>` (e.g. `origin/develop`).
   Never produce bare `git fetch origin origin/develop` — use
   `git fetch origin develop` then reference `origin/develop`.
3. Compute merge-base: `git merge-base FETCH_HEAD HEAD`
4. Record target branch name and SHA for all subsequent steps.

### 2. Implement (Step 4)

Load `implement` for TDD and focused tests. The lifecycle owner retains architecture assessment, review and commit orchestration.

### 3. Guard pre-review (Step 4.5)

Run `guard` Phase 1 (pre-commit) to confirm everything compiles before
proceeding to reviews.

### 4. Quality check and architecture assessment (Step 4.5)

Before architecture or independent readers start, follow the canonical frozen review candidate procedure. Record base SHA, HEAD, intended paths and `git write-tree`; pass `git diff <base-sha> <candidate-tree>` to every role. Keep readers on that unchanged tree. Store uncommitted evidence by candidate tree, not HEAD. After local gates and the normal-hook commit, bind evidence to the commit only if `HEAD^{tree}` exactly equals the reviewed tree.

Before independent review, run `improve-codebase-architecture` against this PR's scope and affected paths. Save the concise assessment at `.scratch/reviews/<issue-id>/<candidate-tree>-architecture.md`; record demonstrated blockers and optional follow-ups. Do not run a whole-project assessment here, create owner-facing HTML unless requested, or expand scope for optional refactors. Then load only task-needed skills from the workflow's quality-check table (`codebase-design`, `diagnosing-bugs`, `domain-modeling`, `research`).

### 5. Debate (Step 4.75)

Follow the [canonical engineering review policy](../../../docs/engineering-workflow.md#canonical-engineering-review-policy) for full-diff responsibility, findings and cycle limits.

Load `debate` with resolved base SHA. Saves evidence to
`.scratch/reviews/<issue-id>/<candidate-tree>-debate.md`.

### 6. Test audit (Step 4.9)

Load `test-audit` with resolved base SHA. Saves evidence to
`.scratch/reviews/<issue-id>/<candidate-tree>-test-audit.md`.

### 7. Code-review (Step 5.5)

Run `code-review` against the complete diff, requirements and affected paths. Follow the [canonical engineering review policy](../../../docs/engineering-workflow.md#canonical-engineering-review-policy). Save output to
`.scratch/reviews/<issue-id>/<candidate-tree>-code-review.md`.

### 8. Guard pre-push

Run `guard` Phase 2 (pre-push). Must pass before pushing.
Evidence must be for the current HEAD — otherwise stale.

### 9. Push + PR (Step 6)

```bash
git push origin feature/<issue-id>-<description>
gh pr create ...
```

After opening the PR, publish a concise review-evidence summary as a PR
comment referencing the local evidence files.

### 10. CI + hosted review (Step 8)

Wait for required CI and current-head hosted review gates. CodeRabbit is paused. Greptile is requested once per head; unavailable credit blocks the PR. Follow the canonical engineering review policy.
Read inline comments with `--paginate` — do not truncate. Do not rely on
status alone.

### 11. Guard pre-report

Run `guard` Phase 3 (pre-report). Must pass before reporting.

### 12. Report

Run `capture-wisdom` to save lessons. Report the PR link, CI status, current-head hosted review evidence, unresolved blockers and any justified deferrals.

## Merge rules

- Follow every applicable gate in the [canonical engineering review policy](../../../docs/engineering-workflow.md#canonical-engineering-review-policy), including all three local lenses, current-head CI and hosted verdicts, full comment/thread inspection, effective protection, applicable release proof and explicit owner authorization.
- Missing or failed mandatory gates block merge. Do not downgrade, waive or substitute them.

## Evidence staleness

- Review evidence must identify the exact source tree and SHA. Follow the canonical engineering review policy for evidence reuse and staleness.

## Where to start

| State | Start at |
|-------|----------|
| Nothing exists | Read workflow + wisdom |
| No design doc | Step 1 → design |
| Code not written | Step 2 — implement |
| No reviews done | Step 3 — guard pre-review |
| No quality check | Step 4 — quality check |
| No debate | Step 5 — debate |
| No test audit | Step 6 — test audit |
| No code-review | Step 7 — code-review |
| Locally unverified | Step 8 — guard pre-push |
| Not pushed | Step 9 — push + PR |
| CI or hosted review incomplete | Step 10 — CI + hosted review |
| All done | Step 11 — guard pre-report → Step 12 — report |
