# Review policy consistency evidence

| Previous instruction | Canonical rule now | Static check |
|---|---|---|
| Tracker said no required checks were configured | State CI's `Verify (typecheck + test + build)` name; verify live effective protection per PR | Legacy-claim negative control |
| Guard skipped three lenses for Lightweight and allowed waiver | All three independent lenses and mandatory gates remain required | Tier-skip and waiver negative controls |
| Debate and test audit ran only for High-assurance | Both roles run for every change | Two tier-gate negative controls |
| Missing Spec allowed the lens to be skipped | Spec is blocked pending requirements; not reported as passed | Spec-skip negative control |
| Architecture assessment was absent from feature lifecycle | PR-scoped assessment precedes independent review | Architecture-omission negative control |
| Implement skill called review and committed before orchestration | Lifecycle owner runs architecture/reviews and owns commits | Positive worker no-commit and owner-orchestration assertions, each with a removal mutation |
| Required verification clause could be deleted without detection | Mandatory obligations remain present in their canonical sections | Individual removal controls for local gates, hooks, hosted verdicts, CI, comments, protection and owner authority |
| Negative-control metadata could be empty, duplicate or untyped | IDs and fields are validated before using controls | Ten malformed-control schema mutations rejected |

Run `node scripts/test-review-policy.mjs --baseline e35291d1ffaf4b6f86ec26dabde4cc4636aabebd` from the repository root. It checks source consistency, relative policy links and prompt fixture shape. It derives the legacy-rule control count from the fixture, checks those rules against the old Git revision, then injects each rule into current files and verifies rejection. The current fixture contains 16 legacy-rule controls, including the old CI-only merge-readiness instruction. Each mandatory-obligation assertion also has an independent removal control. These protect named source clauses, not every possible paraphrase or policy meaning. It does not evaluate the prompts or claim policy behavior was tested. Separate parent-run blinded model evaluations remain necessary.
