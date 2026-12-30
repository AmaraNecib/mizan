# Issue Tracker: GitHub

Mizan uses GitHub Issues natively.

## Repository

- Owner/name: `AmaraNecib/mizan`
- Default integration branch: `develop`

## Issue relationships

Wayfinder produces map tickets (`wayfinder:map` label) broken down into
grilling tickets (`wayfinder:grilling` label). These are tracked as:

- **Map → child tickets**: child tickets list the parent map ticket in their
  body with `Parent: #<num>`. GitHub does not natively support issue
  dependencies on the free plan; this body-link convention is the fallback.
- **Blocking relationships**: child tickets list genuine blocking tickets
  explicitly with `Blocked by #<num>` in the body. This is convention-only;
  no native GitHub dependency graph is enforced.
- **PR → issue**: PRs reference issues with `Refs #<num>` (targeting `develop`)
  or `Closes #<num>` (targeting `main` on release).

## Review evidence

The [canonical engineering review policy](../engineering-workflow.md#canonical-engineering-review-policy) defines review rules. Reviewers inspect the complete diff; evidence records each lens separately and names the exact reviewed tree.

While the candidate is uncommitted, architecture and independent review evidence are saved locally by frozen candidate tree:

```text
.scratch/reviews/<issue-id>/<candidate-tree>-{architecture,debate,test-audit,code-review}.md
```

After the normal-hook commit, bind reports to its SHA only when its tree exactly matches the reviewed candidate. Preserve original tree-keyed reports and execution times. A different candidate at the same HEAD has a different evidence identity.

Keep the three independent lens reports separate. The shared cycle ledger belongs in the issue's review evidence and records each required role per round.

After the PR is opened, a concise summary is posted as a PR comment. The
local files are provenance, not remote links.

## Labels

See `docs/agents/triage-labels.md` for the full vocabulary.

## Required status checks

The CI job is named `Verify (typecheck + test + build)` in `.github/workflows/ci.yml`. For each PR, inspect live effective branch protection and compare its required status contexts with this job name. This file does not claim whether the context is currently required.
