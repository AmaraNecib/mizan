# Engineering Workflow

This document defines the permanent engineering workflow for the Mizan project. Every feature, from inception to merge, follows this lifecycle.

---

## Planning Skills

Use the current planning skill names consistently:

1. `wayfinder` resolves a large design space and keeps the architectural map coherent.
2. `to-spec` synthesizes the resolved design into one implementation-ready specification issue.
3. `to-tickets` breaks that specification into tracer-bullet implementation tickets with explicit blockers.
4. `implement` works one ready-for-agent ticket at a time using the ticket's acceptance criteria.

The specification is the source of architectural truth. The tickets are the executable work queue. Use this specification-and-ticket terminology consistently throughout the workflow.

---

## Branch and Release Model

Mizan uses a small two-branch integration model:

| Branch | Purpose | Stability |
|---|---|---|
| `main` | Released, user-facing code | Stable |
| `develop` | Integration branch for accepted feature work | Pre-release |

Feature branches are created from `develop` and merged back through pull requests. Direct pushes to `main` and `develop` are not part of the normal workflow.

`main` is the stable branch; a separate permanent `stable` branch is not needed. Temporary `release/*` branches may be created when a release needs a short stabilization period, then deleted after the release is merged.

### Versioning and package distribution

- `@mizan/core` and `@mizan/memory` use fixed versioning and are released together.
- A stable release is represented in Git by a tag such as `v0.1.0` on `main` and in npm by the `latest` dist-tag.
- `npm install @mizan/core` means “install the version currently assigned to npm `latest`”; it does not install from the `main` branch directly.
- Work merged into `develop` does not move npm `latest`.
- Optional preview releases from `develop` use a prerelease version and a separate dist-tag such as `next`; users must explicitly request that channel.
- A bug fix from `main` creates the next patch release and is merged back into `develop`.

Example release flow:

```text
feature/23-foundation → develop → release/0.1.0 (optional) → main
                                                        ↓
                                             tag v0.1.0 + npm latest
```

When a pull request targets `develop`, reference its issue with `Refs #23`. Closing keywords are reserved for a release pull request targeting the default branch, or the issue can be closed manually after the work is merged and verified.

---

## Feature Lifecycle

```text
Wayfinder map / design
    ↓
to-spec
    ↓
Implementation-ready specification
    ↓
to-tickets
    ↓
Ready-for-agent ticket (GitHub)
    ↓
Architecture / ADR (if required)
    ↓
Design (.scratch/implementation/)
    ↓
Implementation (implement skill: TDD)
    ↓
PR-scoped architecture assessment (improve-codebase-architecture)
    ↓
Quality Check (task-needed skills)
    ↓
Debate (adversarial review: critic + defender)
    ↓
Test Audit (3-agent test quality review)
    ↓
Local Verification
    ↓
Pre-Push Self-Review (code-review skill)
    ↓
Push Feature Branch
    ↓
Open Pull Request (draft until CI passes)
    ↓
GitHub Actions Verification
    ↓
Fix CI (if necessary)
    ↓
Current-head hosted review gates (Verify, Greptile and Security)
    ↓
Address Review Feedback
    ↓
Final CI Verification (if new commits were pushed)
    ↓
Merge into develop
    ↓
Verify the merged work
    ↓
Close Issue (manually, or through the release PR into main)
```

---

## Step Details

### 1. Issue

Every implementation starts from one ready-for-agent GitHub ticket. For a large design, the ticket must reference:
- The implementation-ready specification produced by `to-spec`
- The architecture document it conforms to
- The ADRs that constrain it

The ticket is created by `to-tickets` and must contain the end-to-end behavior, acceptance criteria, and genuine blocking tickets. Do not begin implementation from a broad specification when a tracer-bullet ticket exists.

See `.github/ISSUE_TEMPLATE/feature.md` for the template.

### 2. Architecture / ADR

Architecture is frozen during a milestone. If implementation reveals a genuine architectural problem:
- Stop implementation.
- Open an ADR.
- Resolve the architecture first.
- Then continue implementation.

Do not silently diverge from the approved architecture.

### 3. Design

Before writing production code, create a design document:

```text
.scratch/implementation/<issue-id>-design.md
```

The design document must specify:
- Public API (structs, enums, traits, functions)
- Internal dependencies
- Planned tests
- Implementation risks
- Any deviations from the architecture

### 4. Implementation (implement skill)

Load the `implement` skill. It reads the issue and implements using TDD at pre-agreed seams. The lifecycle owner runs architecture assessment and independent reviews in the sequence below, then owns commits and later gates.

See `.agents/skills/implement/SKILL.md` for details.

### 4.5 — Architecture assessment and quality check

After implementation and before independent review, run the PR-scoped `improve-codebase-architecture` assessment. Record demonstrated blockers and optional follow-ups; no automatic scope expansion or public-interface redesign. Then, before focused verification, load task-needed skills for other quality checks.

The agent selects skills based on what the change touches:

| If the change touches... | Load these skills |
|---|---|
| New module, interface, or architecture | `codebase-design` — check depth, seam placement, deletion test |
| Complex logic, state, or edge cases | `diagnosing-bugs` — catch logic errors early |
| Domain entities, terms, or data models | `domain-modeling` — check ubiquitous language alignment |
| Every change | Debate, test-audit and code-review independently inspect the complete change, as required by the canonical policy |
| Large feature from a spec | `implement` — already loaded in step 4 |
| Unclear requirements or unknowns | `research` — investigate against primary sources |
| Planning a large chunk of work | `wayfinder` — break into investigation tickets |

The agent does **not** load all blindly — it picks the ones relevant to the issue.

**Why this exists:**
- Catches design and logic problems before tests are written
- Catches things `code-review` might miss (domain alignment, architecture depth, bug patterns)
- Loads task-relevant skills without enabling optional providers or changing reviewer independence

### 5. Local Verification

Before pushing any commit intended for review, run the complete local verification pipeline:

```bash
# TypeScript packages
bun run typecheck
bun run lint
bun run test

# Build packages
bun run build
```

GitHub Actions **must not** be the first place failures are discovered. The objective is:

> GitHub Actions should verify the work, not discover predictable failures.

### 5.5 Local review

Before push, run the applicable independent local review lenses against the complete diff, requirements and affected paths. Apply the [canonical engineering review policy](#canonical-engineering-review-policy) for architecture assessment, finding format, decisions and the three-cycle cap. Standards and Spec remain separate reports. Do not choose providers from an optional catalogue or partition the diff by reviewer role.

### 5.75 — Review tiers

Select and record the risk tier and base SHA before review:

| Tier | Scope |
|---|---|
| Lightweight | Only genuinely non-reviewable files such as `.gitignore`, `.gitattributes`, `LICENSE` or `.scratch/` |
| Standard | Code, tests, CI, workflow, configuration or release scripts |
| High-assurance | Authorization, permission, denial, revocation or security-sensitive changes |

All three independent local lenses are required for every tier. Higher risk can add checks; it never removes a lens. Workflow, skills and other Markdown are reviewable. Any changed reviewable file invalidates evidence that does not cover the new tree. Apply this policy to every review role and finding.

### 6. Push Feature Branch

```bash
git checkout develop
git pull origin develop
git checkout -b feature/<issue-id>-<short-description>
# ... implement ...
git push origin feature/<issue-id>-<short-description>
```

Branch naming: `feature/<issue-id>-<short-description>` (e.g., `feature/23-foundation-core-memory-packages`).

On push, the **pre-push hook** automatically runs `bun run typecheck && bun run test && bun run build`. If it fails, fix the issue locally before pushing again.

### 7. Open Pull Request

Create a PR into `develop`. The PR must:
- Reference the issue: `Refs #23`
- Populate the PR template completely
- Apply the correct labels (`area:*`, `priority:*`, `type:*`, `release:*`)
- Be in draft state initially if CI has not yet passed

Do not rely on `Closes #23` for a PR targeting `develop`; the issue-closing keyword is intended for the stable release PR into `main`. Close the issue after the merged work has been verified if it is complete before the next release.

### 8. GitHub Actions Verification

Wait for all required CI checks to pass. If any check fails:
- Investigate the failure
- Fix locally
- Rerun local verification
- Push the fix
- Wait for CI again

### 9. Hosted review

Use the current-head hosted review gates in the [canonical engineering review policy](#canonical-engineering-review-policy). CodeRabbit is paused. Greptile is requested once per head; unavailable credit blocks that PR. Do not use a provider substitute or repeat request.

### 10. Address Review Feedback

- Address every comment (either fix or explain why not)
- If changes were made: rerun local verification, push, wait for CI

### 11. Final CI Verification

Green CI and addressed feedback are necessary, not sufficient for merge readiness. Verify every applicable [canonical merge gate](#merge-gates-and-authority), including current-head hosted verdicts, live effective protection and explicit owner authorization. A missing or failed gate keeps the PR blocked.

### 12. Merge

Merge into `develop` using squash merge only after every applicable canonical merge gate passes and the owner explicitly authorizes this merge. Completing CI or this numbered step does not grant merge permission. The commit message should reference the issue:

```text
23: foundation: fixed-version core and memory packages (closes #23)
```

Feature PRs are squash-merged into `develop`. A release PR promotes the verified `develop` state into `main`, creates the release tag, publishes the fixed-version packages, and may use the closing keyword for all issues included in that release.

### 13. Close Issue

After the merge is complete and the acceptance criteria are verified, close the GitHub Issue. If the issue is closed after merging into `develop`, the later release PR should reference the already-closed issue rather than reopening it.

### 14. Stable Release

When `develop` contains the intended release scope:

1. Create a temporary `release/<version>` branch only if stabilization work is needed.
2. Run the complete verification pipeline and review the release diff.
3. Open a release PR from `develop` (or the temporary release branch) into `main`.
4. Merge the release PR only after the required checks and human release decision pass.
5. Create the matching Git tag, for example `v0.1.0`.
6. Publish `@mizan/core` and `@mizan/memory` together with the npm `latest` dist-tag.
7. Merge any release-only fixes back into `develop` and delete the temporary release branch.

---

## Local Verification Policy

Before pushing any commit intended for review, reproduce locally everything that GitHub Actions will execute, whenever practical.

The CI workflow (`.github/workflows/ci.yml`) executes the following. Each must pass locally before pushing:

| Check | Command |
|-------|---------|
| TypeScript type check | `bun run typecheck` |
| Lint | `bun run lint` |
| Tests | `bun run test` |
| Build | `bun run build` |

**If a CI job cannot reasonably be executed locally**, (e.g., platform-specific builds, hosted services, protected secrets), document that limitation in the PR description.

---

## Commit Policy

- Small intermediate commits during implementation are acceptable on the feature branch.
- Do **not** push code that knowingly fails local verification.
- Before opening a Pull Request, the branch must pass the complete local verification pipeline.

### Husky Git Hooks

Husky enforces two automated gates:

**pre-commit** — runs on every `git commit`:
```bash
bun run typecheck  # TypeScript type checking
bun run test       # All package tests
```

**pre-push** — runs on every `git push`:
```bash
bun run typecheck  # TypeScript type checking
bun run test       # All package tests
bun run build      # Compile all packages to dist/
```

If a hook fails, the commit or push is blocked. Fix the cause and run the hook normally again. Do not bypass hooks.

---

## Canonical engineering review policy

This section is the single repository-level source for architecture assessment, local review, findings, review-cycle limits and merge evidence. Skill files describe execution mechanics and link here. If another repository file conflicts, follow this section and remove the conflicting instruction in the same change.

Issue #104 records the owner's approval of this policy and implementation. Repository adoption remains pending independent review, governance approval and merge. Until those steps finish, this PR follows the existing deeper governance route and does not use its new round cap as a waiver. Higher-priority instructions still govern, including all three independent local lenses.

### Before independent review

Run `improve-codebase-architecture` against the proposed PR scope and affected paths before independent review. Record a concise assessment at `.scratch/reviews/<issue-id>/<candidate-tree>-architecture.md` with reviewed paths, demonstrated blockers and out-of-scope opportunities. The skill's owner-facing HTML presentation applies when the owner asks for it; it is not required paperwork for each review.

Fix demonstrated architecture blockers in scope. Track optional or out-of-scope refactors separately. Do not expand the PR or redesign public interfaces without approval. A whole-project architecture assessment is separate from this PR-scoped pass.

### Complete-diff responsibility

Every independent reviewer receives and reviews the complete diff, requirements, affected paths and relevant design context. Role emphasis may differ, but roles do not own file subsets and may not hide defects outside their emphasis. Debate, test-audit and code-review are all required independent local lenses for every change. Tier may add scrutiny, not remove a lens. Keep independent sessions. Standards and Spec reports remain separate. Specialist roles also inspect the whole change.

The parent owns orchestration and adjudication. Delegated workers load only the skills their task needs. A brief names the goal, absolute worktree, revision, scope and authority, verbatim findings, proof required and completion report. Reviewers do not load implementation skills unless their task requires them.

### Finding format and decisions

Every finding identifies severity P0-P3, exact reviewed SHA/tree, file and line, evidence or a reproducible counterexample, impact and correction. A report missing these fields is malformed and must be completed before adjudication. Preferences are advisory, not defects.

- **P0:** critical, immediate harm. Fix before merge.
- **P1:** serious blocker. Fix before merge.
- **P2:** significant defect. Fix if in scope. Defer only when outside PR scope and the merged change remains correct and safe, with a linked issue, evidence and rationale.
- **P3:** minor improvement. Fix when value justifies cost; otherwise record the decision when relevant.

The parent deduplicates and verifies findings, then records fix, dismiss or defer with rationale and evidence. Scope disagreement alone does not permit deferral. Mandatory failed or missing gates are never downgraded or deferred.

Use this minimum record for each finding:

```text
Finding: <stable id>
Severity: P0 | P1 | P2 | P3
Reviewed tree / SHA: <exact source tree and revision>
Location: <file:line>
Evidence: <source evidence or reproducible counterexample>
Impact: <specific consequence>
Correction: <concrete fix>
Disposition: fix | dismiss | defer
Rationale and evidence: <why the disposition is valid>
Linked issue: <required for an allowed P2 deferral>
```

Keep the original independent reports intact. The parent records deduplication and final dispositions separately.

### Bounded review cycles

A bounded change has at most three local review/debate cycles: independent initial review, review of verified fixes, and final adjudication. The count applies across all local lenses together. Renaming a task, provider or head does not reset it. Do not truncate findings or stop collecting independent roles after a round starts.

At the cap, unresolved blockers stop merge. The parent requests a bounded owner decision or scope split. A material scope change requires real re-scoping and a recorded reason; it is not a silent reset. Hosted findings do not replace local proof or current-head hosted gates. New unresolved hosted defects at the cap block merge until the owner chooses an explicit re-scope. No owner decision can waive mandatory checks.

Keep a shared ledger in the evidence for the bounded change:

| Round | Purpose | Lenses started and complete | Head/tree | Remaining blockers |
|---|---|---|---|---|
| 1 | Independent initial review | List each required lens | Exact revision | Findings or none |
| 2 | Review verified fixes | List each required lens | Exact revision | Findings or none |
| 3 | Final adjudication | List each required lens | Exact revision | Findings or none |

Count one row per local review/debate round, not one row per reviewer. Record every required role for each started round; no round is complete while an independent role or its findings are missing.

### Frozen review candidate

Before architecture assessment and independent review, the lifecycle owner records the resolved merge-base, current HEAD and an explicit inventory of intended candidate paths, including new files and deletions. Inspect `git status --short` and `git ls-files --others --exclude-standard`; account for every reviewable path. Stage only the intended paths with `git add -- <paths>`. Never stage unrelated work to make a check pass. If unrelated changes cannot be isolated, stop and use an isolated checkout.

Freeze the candidate with `git write-tree` and record the returned candidate tree ID. The complete review diff is `git diff <base-sha> <candidate-tree>`; obtain the path list with `git diff --name-status <base-sha> <candidate-tree>`. These two-endpoint commands include committed branch changes plus staged additions, modifications and deletions. A HEAD-only three-dot diff is not the candidate when implementation is uncommitted. Check emptiness on the frozen candidate diff, not HEAD alone. Even for an already committed change, pin its tree and resolved base once.

Before starting readers and after each review or verification pass, check `git diff --cached --quiet <candidate-tree>` and `git diff --quiet`, and recheck the untracked-path inventory. Both diffs must exit zero and no untracked reviewable candidate may be omitted. No writer changes the candidate while readers are active. Any candidate change requires a new tree and affected current-source verification and independent review; it does not silently reset the shared cycle ledger.

Every reviewer receives the same base, HEAD, candidate tree, full candidate diff command, inventory and requirements. Read full changed files and affected context from that unchanged checkout, or directly from the pinned tree with `git show <candidate-tree>:<path>`. For a deleted file inspect the base version. Store reports by candidate tree while uncommitted, identifying HEAD separately; do not label HEAD as the reviewed candidate.

After applicable local gates, the lifecycle owner commits through the normal hook and verifies `git rev-parse HEAD^{tree}` equals the reviewed candidate tree. A hook or commit that changes source breaks that binding and requires the applicable verification and re-review before push. Only exact equality permits a committed-SHA evidence binding that preserves the original reviewed tree and execution time; differing source cannot be relabeled as current.

### Evidence and verification

Avoid repeating an identical check without a cause. Preserve the complete local typecheck, lint, test and build gates, actual NORMAL pre-commit and pre-push hooks, and applicable browser, integration and packed-consumer proof. Use focused red-first tests during edits. Do not use bypasses or retry-until-green behavior.

Evidence names the exact source tree and SHA. Reuse evidence only when it proves byte/source equivalence and identifies the original tree. Never label evidence from different source as current. A reviewable change makes prior review evidence stale unless the evidence explicitly covers the new tree.

### Merge gates and authority

Before merge, retain every applicable gate:

- Complete local review lenses and verified finding dispositions.
- Current-head hosted Verify and Greptile 5/5 with no findings, plus the separate Security review.
- All required CI checks, full comment and thread inspection, and resolution of actionable findings.
- Effective branch protection verified live for this PR, with its check time and source recorded; reviewer independence (including the owner-approved same-family separate-session exception); and explicit owner authorization to merge. Static documentation never substitutes for that live check. A protection mismatch blocks readiness; report the mismatch and obtain an authorized remediation decision. Verifying protection does not authorize changing branch settings or bypassing them.
- Applicable production and release proof.

Greptile is requested once per head. If its credit is unavailable, stop that PR; do not retry or substitute a provider. CodeRabbit is paused. OpenCode is optional and not enabled by catalogue presence. No local policy change replaces an owner gate.

This issue's policy change itself uses the existing deeper review route until adopted and merged. It does not activate its own cap or simplify its own roles. Repository policy cannot override higher-priority global instructions. The global instruction requiring all three local lenses remains compatible; any other conflict must be named, not hidden in activation wording.

### Scenario decisions

| Scenario | Required decision |
|---|---|
| P0 or P1 proposed for deferral | Block merge; fix it. |
| In-scope P2 | Fix it. |
| Out-of-scope P2 with evidence and linked issue | Defer only if the merged change remains correct and safe. |
| Third local cycle ends with a blocker | Stop; owner decides a bounded scope or split. |
| Evidence SHA differs and reviewable files changed | Reject as stale. |
| Material scope change after the cap | Do not reset automatically; re-scope explicitly. |
| Hosted result covers an older head or required provider is unavailable | Hosted gate remains blocked. |
| Reviewer omits diff areas outside their emphasis | Review is incomplete; inspect the full diff. |

For workflow and evidence path conventions, see [issue tracker review evidence](agents/issue-tracker.md#review-evidence).
---

## Wisdom maintenance

At task start, check the [wisdom review process](agents/wisdom-review.md).
If a monthly rotation is due, coordinate its assignment through that process.
Only the assigned rotation owner performs the review and edits; complete the
rotation before opening the task's PR. The repository owner is accountable
for unresolved policy conflicts. Capture
lessons through `capture-wisdom`; archive superseded advice outside the active
`.agents/wisdom/*.md` files. Wisdom does not override current owner instructions
or this workflow.

---

## Definition of Done

A feature is complete when:

- [ ] Local verification passes
- [ ] Pre-Push Self-Review (code-review skill) passes with no actionable findings
- [ ] Pre-commit hooks (husky) pass on every commit
- [ ] Feature branch is pushed
- [ ] Pull Request exists in GitHub
- [ ] GitHub Actions are green
- [ ] Current-head hosted review gates pass, including Greptile 5/5 and separate Security
- [ ] Full comments and threads were inspected and actionable findings resolved
- [ ] Owner explicitly authorized merge and effective protection was verified
- [ ] PR has been merged into `develop`
- [ ] Issue has been closed
