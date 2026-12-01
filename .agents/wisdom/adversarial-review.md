# Adversarial Review Wisdom

Review-provider specifics moved to [the historical archive](archive/2026-12-01-review-provider.md).
Use the active [evidence lesson](process.md#review-evidence-is-more-than-a-status-check)
and current review policy instead.

## Critic + Defender pattern catches real bugs (🟠 Major)

Created: 2026-07-20. Date source: first recorded on develop at `4b0d0f5`. Reviewed: 2026-12-01.

Running a critic and defender in parallel sub-agents catches things a single
reviewer misses. In practice this found: overnight window over-match,
schedule mismatch conflated with "expired", and empty schedule foot-gun.

**Always**: When the current review policy requires adversarial review, run it
before code-review. Fix actionable findings and document deferred ones. This
lesson is not a tier exemption; current owner instructions decide review depth.
