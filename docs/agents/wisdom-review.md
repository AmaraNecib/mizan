# Review and retire wisdom

Read active `.agents/wisdom/*.md` at task start. Check the latest dated record
in [the review log](../../.agents/wisdom/reviews/). Archives are historical
context, not current instructions. This process maintains lessons; it does not
change verification tiers, hosted reviews or merge authority.

## Cadence and ownership

Run a full review monthly. A completed review sets the next due date to the
same UTC calendar day in the following month, clamped to that month's last
day. Each actual completion date becomes the new anchor; there is no retained
original day-of-month. For example, a review on 2027-01-31 is due 2027-02-28;
if completed on February 28, its next due date is March 28, not March 31.
Review sooner when an API, workflow or owner instruction contradicts a lesson. Do not wait for the monthly date to fix a known contradiction.

The first task agent on or after the due date flags the rotation to its
coordinating parent. That coordinator assigns exactly one rotation owner in
the shared task thread before edits begin. Other agents receive an assignment;
they do not race to self-claim. Record the assignment source and assignee in
the rotation record. Include the rotation in a PR before opening the task's PR.

For independent sessions without a shared coordinator, the repository owner
assigns one agent in a comment on [issue #50](https://github.com/AmaraNecib/mizan/issues/50).
Use that comment as the shared source of truth, even after the issue is closed.
Until assignment, agents may report that review is overdue but must not start
competing rotations. Only the assigning coordinator or repository owner may
hand off ownership; record the reassignment in the same place and stop the
previous writer before the new writer starts.

The repository owner, `AmaraNecib`, is accountable for completion and resolves
policy questions that the agent cannot settle from authoritative sources.
If no task runs during a month, review at the next task; do not invent a
background job. With no completed record, the review is due now.

## One rotation

1. Record the UTC date, reviewer, integration branch and exact base SHA. List
   every active heading in `.agents/wisdom/*.md`; do not count archive entries
   as active. Read the last review's unresolved items.
2. Check each lesson against current owner instructions, `AGENTS.md`,
   `docs/engineering-workflow.md`, the applicable skill and the current public
   API or tests. Compare related headings across all active wisdom files.
   Record a source for the decision, not only "still valid".
3. Assign each heading one disposition from the table below. Preserve its
   creation metadata. Resolve contradictory advice before presenting it as
   current guidance; if a policy decision needs the owner, mark it unresolved
   in the record and remove the disputed imperative from active guidance.
4. Check local paths, Markdown links, creation provenance and the resulting
   active inventory. For behavior guidance, map at least one concrete example
   or regression to the lesson. Use the task's normal review and guard gates.
5. Commit the edits and a dated record in `.agents/wisdom/reviews/` with the
   reviewed SHA, per-heading dispositions and sources, archive destinations,
   unresolved items and next due date. Name repeat reviews on the same day
   `YYYY-MM-DD-2.md`, then `-3.md`; use the last completed record. An incomplete
   or blocked rotation does not reset the previous due date.

| Disposition | Action |
|---|---|
| Keep | Preserve the lesson; set `Reviewed` to this review date and cite the checked source in the record. |
| Update | Correct stale details, narrow the applicable API or merge duplicates. Keep `Created`; record the reason and source. |
| Archive | Move the original entry into `archive/YYYY-MM-DD-topic.md`, including its creation provenance. Add archive date, reason and replacement link, or say no replacement. Remove the active imperative. |
| Unresolved | Record the specific conflict, accountable owner and required decision. Keep only a clearly scoped historical statement, or archive the disputed advice pending resolution. Do not claim review completion. |

Do not archive a useful lesson merely because it is old. Do not delete history
or silently replace one policy with another. Only reactivate an archived
lesson after checking current sources, retaining its creation date and adding
a new review record. When another entry replaces it, link both directions.

## Creation dates

Every active and archived lesson has `Created`, `Date source` and `Reviewed`
metadata. New lessons use their actual UTC capture date. An update does not
restart the creation clock. For old entries, find the first commit containing
the lesson, not just the file, for example:

```bash
git log --reverse --format='%H %aI' origin/develop -- .agents/wisdom/testing.md
git show <commit>:.agents/wisdom/testing.md
```

State what the evidence proves. The initial rotation uses the first recorded
appearance in `develop` ancestry and that commit's recorded author date. A
squash merge may hide an earlier session date; do not claim that this is the
original capture date. If a heading changed, inspect the older wording too.
Use `Created: unknown` with the inspected history and reason when provenance
cannot be established. Do not infer dates from issue or PR numbers.

## Contradiction checks

Compare the action, its scope and authority, not just matching words. Current
owner instructions and repository policy govern; wisdom is supporting evidence.
A past choice of review provider does not create a permanent gate. If the
workflow itself conflicts with an owner instruction, record that distinction
and escalate policy alignment rather than rewriting unrelated governance.

For test advice, map acceptance criteria to distinct behaviors and boundaries.
Similar setup does not mean duplicate coverage. Remove tests only when their
removal loses no behavioral proof. The #50 example is checked in the
[initial rotation](../../.agents/wisdom/reviews/2026-12-01.md); neither "3" nor
"19" is a test-count rule.

## Review record template

```markdown
# Wisdom review YYYY-MM-DD

Status: completed, or blocked with the reason.
Reviewer: actual person or agent. Accountable owner: AmaraNecib.
Assignment source and assignee: shared coordinator task thread or owner comment.
Reviewed branch and SHA: exact integration snapshot.
Previous record: path, or initial rotation.
Next due: YYYY-MM-DD, only after a completed rotation.

## Dispositions and sources

List every original active heading with keep, update or archive, its checked
source and destination if moved. List any new active headings separately.
Record the resulting active and archive counts.

## Contradictions and example

Describe conflicting claims, governing source, resolution and one checked
behavioral example. Distinguish historical decisions from current policy.

## Validation and unresolved items

Record date provenance checks and path/link checks. Name unresolved issues,
owner and next action, or explicitly write none. A blocked rotation does not
advance the due date.
```
