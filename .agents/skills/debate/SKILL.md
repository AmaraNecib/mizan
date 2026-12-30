---
name: debate
description: "Run an adversarial review with critic + defender sub-agents on an implementation, design, or PR diff. The critic finds every flaw, the defender argues for the design. The parent agent synthesizes both and decides what to fix, defer, or dismiss."
---

# Debate — Adversarial Review (Critic + Defender)

Run two independent reviewer roles with opposing goals, then synthesize. Both inspect the complete diff, requirements and affected paths. Follow the [canonical engineering review policy](../../../docs/engineering-workflow.md#canonical-engineering-review-policy) for finding severity, evidence, disposition and the shared cycle cap.

## Parameters

The caller (feature-implement) provides:
- **base SHA** — the merge-base commit to diff against
- **issue ID** — for the evidence file path
- **HEAD and candidate tree** — current commit and frozen review tree; use the tree for uncommitted evidence paths

## When to run

Run for every change after PR-scoped architecture assessment and before final local verification and code-review. Both roles inspect the complete change.

## How to run

### 1. Launch both sub-agents in parallel

Both agents receive the same resolved base SHA, HEAD, frozen candidate tree and intended-path inventory from the canonical frozen review candidate procedure. Review `git diff <base-sha> <candidate-tree>`, the full changed files, issue/spec and any design doc. Verify the frozen index and source state before and after reading. Do not use HEAD alone for uncommitted changes.

**Critic task:**
```
You are an independent critic. Find concrete flaws, risks, missing cases and design problems across the complete change.

Read: the complete `git diff <base-sha> <candidate-tree>`, every changed file, all requirements and the issue spec, plus `.scratch/implementation/<issue-id>-design.md` if it exists. Identify HEAD separately from the reviewed tree.

Emphasize implementation risks, but do not omit findings outside that emphasis. Report each finding using the canonical policy's severity, exact tree, location, evidence, impact and correction.
```

**Defender task:**
```
You are an independent defender. Identify correct behavior and defend design choices with concrete evidence.

Read: the complete `git diff <base-sha> <candidate-tree>`, every changed file, all requirements and the issue spec, plus `.scratch/implementation/<issue-id>-design.md` if it exists. Identify HEAD separately from the reviewed tree.

Cite file paths and lines. Do not use confidence scores as adjudication.
```

### 2. Wait for both to finish

Collect both outputs.

### 3. Synthesize

Apply the canonical engineering review policy in `docs/engineering-workflow.md`. P0/P1 findings cannot be deferred. The parent verifies findings and records fix, dismiss or defer with evidence and rationale. Do not defer P0/P1 or in-scope P2 findings. A defender argument does not dismiss a finding without evidence.

### 4. Apply fixes

The lifecycle owner assigns accepted fixes to the implementation worker, verifies the result and obtains the required current-source reviews. Commit only through the lifecycle owner after the applicable verification gates; a reviewer does not commit fixes.

### 5. Document remaining items

For each deferred or dismissed finding, record the required evidence and rationale. P2 deferral requires an out-of-scope finding, safe merged behavior and a linked issue.

| Decision | Required action |
|----------|----------------|
| Fixed | Record the correction and verified current-source evidence; lifecycle gates still apply. |
| Deferred under the canonical policy | Record the allowed scope, safety evidence and rationale; link the tracking issue required by that policy. Cost alone never permits deferring an in-scope P2. |
| Dismissed (false alarm) | Note in PR that it was considered and dismissed. |
| Pattern worth remembering | **Write to `.agents/wisdom/`** using capture-wisdom. |

### 6. Save evidence

Save the full findings to `.scratch/reviews/<issue-id>/<candidate-tree>-debate.md` while uncommitted. Bind to the eventual commit SHA only after exact tree equality under the canonical procedure; retain the original report.
This file is used by guard to verify review completeness before push.

The caller (feature-implement) will publish a summary as a PR comment after
the PR is opened.

### 7. Proceed

Proceed when the lifecycle owner has assigned accepted fixes, verified their evidence and obtained the required current-source re-review. The owner commits only at the applicable gated point in the lifecycle; completing this debate does not authorize an early commit.
