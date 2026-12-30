---
name: test-audit
description: "Audit test quality across the complete change using independent edge-case, coverage and quality roles. Required for every change; use after debate and before code-review."
---

# Test Audit — test quality review

Use the [canonical engineering review policy](../../../docs/engineering-workflow.md#canonical-engineering-review-policy). Each role reviews the complete diff, requirements and affected paths, with extra attention to tests. Findings use P0-P3 and required evidence fields. Keep all required independent roles in each started round; the shared local cycle cap applies across lenses.

## Parameters

The caller (feature-implement) provides:
- **base SHA** — the merge-base commit to diff against
- **issue ID** — for the evidence file path
- **HEAD and candidate tree** — current commit and frozen review tree; use the tree for uncommitted evidence paths

## When to run

Run for every change after debate and before final local verification and code-review. Each role reads the complete change and requirements.

## How to run

### 1. Determine what to audit

Use the canonical frozen review candidate procedure: receive the resolved base SHA, HEAD, candidate tree and intended-path inventory. Inspect `git diff <base-sha> <candidate-tree>` and its full path list, including uncommitted additions and deletions. Verify the index matches the tree, no unstaged source changes exist and the untracked inventory omits no candidate. Repeat those checks after reading. Do not use a HEAD-only diff. Identify test files and related implementation; each role reads all changed files and requirements, not just test paths.

### 2. Launch all 3 agents in parallel

Each role reads the complete change, with its assigned test-quality emphasis. Include the canonical finding template in every role's brief. Each finding must state P0-P3 severity, exact reviewed tree/SHA, file and line, evidence or counterexample, impact and correction.

**Agent 1: Edge Case Hunter**
```
You are an EDGE CASE HUNTER. Read the complete diff, requirements and affected paths, then examine test files and source code for missing edge cases: empty inputs, boundary values, invalid input, error states, overflow, zero values and races.

For each missing edge case:
- Name it, show where it could break, write a test snippet
- Use P0-P3 severity and the canonical finding fields; do not introduce a second risk scale.
```

**Agent 2: Coverage Analyst**
```
You are a COVERAGE ANALYST. Read the complete diff, requirements and affected paths, including tests and source. Evaluate:
1. Does each acceptance criterion have a test?
2. Are tests diverse or all same pattern?
3. Any duplicate coverage?
4. What's missing?
For each finding, use P0-P3 severity and the canonical finding fields.
```

**Agent 3: Quality Reviewer**
```
You are a TEST QUALITY REVIEWER. Read the complete diff, requirements and affected paths, then evaluate test names, async handling, setup duplication, assertion quality, isolation and readability.
Report each finding with P0-P3 severity and the canonical finding fields. An optional A / B / C / D quality grade is advisory, not finding severity or a gate verdict.
```

### 3. Wait for all 3 to finish

Collect all outputs.

### 4. Synthesize

| Finding type | Action |
|-------------|--------|
| Missing edge case that would break | Fix it |
| Missing edge case, subtle bug | Fix it |
| Claimed duplicate coverage | Verify that removing a case loses no behavior proof; do not remove tests by count or appearance alone. |
| Poor test names or structure | Assess severity, evidence, value and cost under the canonical policy; the lifecycle owner records the disposition. |
| Missing await on async assertions | Fix it |

### 5. Apply fixes, save evidence

Reviewers return findings and evidence to the lifecycle owner; they do not edit or commit fixes. The owner adjudicates each claim, assigns accepted fixes to the implementation worker, verifies current-source proof and owns commits through the applicable normal gates.

Save findings to `.scratch/reviews/<issue-id>/<candidate-tree>-test-audit.md` while uncommitted. Bind to the eventual commit SHA only after exact tree equality under the canonical procedure; retain the original report.

The caller (feature-implement) will publish a summary as a PR comment after
the PR is opened.
