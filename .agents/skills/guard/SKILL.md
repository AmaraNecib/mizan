---
name: guard
description: "Single source of truth for pre-flight checks: pre-commit, pre-push, pre-report. Tier-aware. Evidence-SHA-aware. Called by feature-implement. Do not bypass."
---

# Guard — Pre-flight Checks

Apply the [canonical engineering review policy](../../../docs/engineering-workflow.md#canonical-engineering-review-policy) for evidence provenance, current-head hosted gates, finding resolution and owner-only merge authorization.

Three phases. Each has explicit, checkable completion criteria.
If any check fails, stop and report. Do not proceed.

## Derive repository

```bash
gh repo view --json nameWithOwner --jq .nameWithOwner
```

## Phase 1 — Pre-commit

Run the actual NORMAL pre-commit hook. Do not bypass it. Record the exact source tree and result.

## Phase 2 — Pre-push

Run the actual NORMAL pre-push hook. Also verify the complete applicable local gate:

```
[ ] bun run typecheck — passes?
[ ] bun run lint — passes?
[ ] bun run test — all tests pass?
[ ] bun run build — compiles?
[ ] Applicable browser, integration and packed-consumer proof — passes?
[ ] git status — working tree clean?
```

### Review evidence checks

For uncommitted review, validate the canonical frozen candidate tree, index, source and untracked-path inventory before and after checks. A report keyed by that tree is not a review of HEAD. After the normal-hook commit, require `git rev-parse HEAD^{tree}` to equal the reviewed tree exactly before creating a committed-SHA evidence binding; retain original reports and execution times. If source differs, run the applicable verification and independent re-review before push. Do not compare a tree ID as though it were a commit SHA.

For committed evidence file `.scratch/reviews/<issue-id>/<sha>-*.md`:
- Extract the SHA from the filename
- Compare to current HEAD (`git rev-parse HEAD`)
- If they match → evidence is valid for the current code
- If they differ → inspect `git diff --name-only <evidence-sha> HEAD`:
  - If any reviewable file changed (any file in packages/, .github/workflows/,
    .agents/skills/, docs/engineering-workflow.md, etc.) → evidence is STALE,
    must regenerate
  - If only trivially non-reviewable files changed (.gitignore, .gitattributes,
    .scratch/, LICENSE) → evidence remains valid

**All Markdown files under `docs/`, `.agents/`, and `.github/` are reviewable.**
Only truly non-reviewable files (.gitignore, .gitattributes, LICENSE, scratch)
get the docs-only exemption.

### Independent review evidence

Every change requires current evidence from all three independent lenses:

```
[ ] Debate evidence exists and covers the exact current source tree
[ ] Test-audit evidence exists and covers the exact current source tree
[ ] Code-review evidence exists and covers the exact current source tree
```

A review tier adds scrutiny; it cannot omit a lens. Reviewers inspect the complete change, requirements and affected paths.

## Phase 3 — Pre-report

Run before reporting "ready for merge".

```
[ ] Current-head CI — all required checks, including Verify, pass?
[ ] Greptile 5/5 has no findings, and separate Security review is complete?
[ ] Every hosted comment and thread was inspected; actionable findings are resolved?
[ ] Effective branch protection and required contexts were verified live?
[ ] Explicit owner merge authorization exists?
[ ] PR description is accurate; each permitted deferral has evidence, rationale and linked issue?
[ ] Applicable production/release proof and wisdom checks are complete?
```

## When a check fails

1. Report to the user what failed and why
2. Do not proceed past the failing check
3. Do not continue past a failed or missing mandatory gate. Owner authorization cannot waive required checks, hosted verdicts, normal hooks, live protection, evidence freshness or owner-only merge approval.
4. Fix the cause, then rerun the relevant check normally. Do not bypass a gate or retry without a cause.

**Mandatory gates (never skip):** all three independent local lenses, typecheck, lint, test, build, applicable integration/browser/packed proof, NORMAL hooks, current-head Verify and hosted review, complete comment/thread inspection, live effective protection, finding resolution, production/release proof when applicable and explicit owner authorization.
