# Historical review-provider lessons

Archived: 2026-12-01. Reason: owner paused CodeRabbit across Mizan; provider
mandates, fixed cooldowns and automatic retry instructions are not current policy.
These are historical records, not executable instructions. Do not follow the
commands or waits below. Consult current owner instructions and the engineering
workflow for review gates. No review gate is waived by this archive.

Original paths: `../process.md` and `../adversarial-review.md`.
Replacement: [review evidence lesson](../process.md#review-evidence-is-more-than-a-status-check).
Rotation evidence: [2026-12-01 review](../reviews/2026-12-01.md).
Entry creation metadata below records the first appearance on develop, not a
reconstructed original session date. Original wording is retained below.

## CodeRabbit review gate

Created: 2026-07-19. Date source: first recorded on develop at `e15bb6c`. Reviewed: 2026-12-01.

- **Auto-review is disabled** in `.coderabbit.yaml` (`auto_review.enabled: false`) — must trigger manually with `@coderabbitai review`.
- After pushing new commits with reviewable code (TypeScript, tests, CI config), the review is stale — must re-trigger.
- Free tier has rate limits (35 min cooldown). After hitting the limit, sleep and retry.
- CodeRabbit finds things the pre-push self-review misses (security lens, async assertion gaps). Do not skip it.


## CodeRabbit SUCCESS with no review output requires verification

Created: 2026-07-22. Date source: first recorded on develop at `2dfad59`. Reviewed: 2026-12-01.

When the CodeRabbit status check shows SUCCESS but no review summary or inline
comments are posted, do not assume the review ran or that it was rate-limited.
Check whether the latest reviewable commit was covered and whether the result
was rate-limited, unavailable, or skipped incrementally.

**Always**: After triggering `@coderabbitai review`, wait 2-3 minutes, then:
1. Check PR comments for a review summary
2. Fetch inline comments: `gh api --paginate repos/<owner>/<repo>/pulls/<num>/comments`
3. If no valid review evidence exists, report the review as unavailable and
   require an explicit human decision before proceeding


## Pre-merge three-step gate

Created: 2026-07-19. Date source: first recorded on develop at `e15bb6c`. Reviewed: 2026-12-01.

From `docs/engineering-workflow.md`:

1. **CI Status** — all checks green
2. **CodeRabbit** — SUCCESS + no actionable comments + review covers latest commit
3. **Agent judgment** — architecture, security, test coverage

Do not merge until all three pass. Do not assume CodeRabbit auto-triggered — it didn't.


## CodeRabbit inline comments are where real findings live (🔴 Critical)

Created: 2026-07-20. Date source: first recorded on develop at `4b0d0f5`. Reviewed: 2026-12-01.

The status check (`SUCCESS`/`FAIL`) and the summary comment only show the
surface. The per-line inline comments often contain real bugs that the
summary doesn't repeat.

**Always**: Fetch inline comments with `--paginate` to get all pages:
```bash
gh api --paginate repos/<owner>/<repo>/pulls/<num>/comments
```

Do not truncate bodies with `body[:100]` or similar filters — you need the
full text to understand the finding.


## CodeRabbit status can lie — SUCCESS doesn't mean reviewed (🔴 Critical)

Created: 2026-07-20. Date source: first recorded on develop at `4b0d0f5`. Reviewed: 2026-12-01.

The status check can show `SUCCESS` even when:
- **Rate-limited**: The review couldn't run, but the check still passes.
- **Incremental skip**: "Does not re-review already reviewed commits" —
  the check passes but no new review was produced.

**Always**:
1. Read the latest review comment — is it real findings or "rate limited"?
2. Fetch inline comments with `--paginate` — these are the actual review
3. Check each one against current code
4. Never trust SUCCESS alone

