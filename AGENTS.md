# Agent Setup

This project uses a skills-and-workflow system for AI coding agents.

## In-development API changes

Follow the [API stability policy](README.md#api-stability-during-development). Do not add an alias, overload, or fallback solely to preserve an obsolete API. Replace it and update affected callers, tests, and documentation in the same change. For example, if an inspection adapter must declare a capability, fix adapters that omit it rather than guessing the capability. This policy concerns API shape; it does not waive authorization checks or verification. It does not authorize unrelated legacy API removal or override the release and retirement decisions in [consumer compatibility](docs/consumer-compatibility.md).

## Entry point

All feature implementation work starts at **`feature-implement`** (`.agents/skills/feature-implement/SKILL.md`). It orchestrates the full lifecycle: design → implement → review → PR → report.

Do not bypass `feature-implement` for code-changing work. Read it first.

## Supporting skills

- `.agents/skills/` — task-specific skills (implement, debate, guard, code-review, etc.)
- `docs/engineering-workflow.md` — the full development lifecycle and canonical engineering review policy
- `docs/agents/issue-tracker.md` — issue tracker configuration
- `docs/agents/triage-labels.md` — label vocabulary
- `docs/agents/domain.md` — domain glossary layout
- `CONTEXT.md` — domain glossary and ubiquitous language

## For agents

Start by reading `feature-implement`. It will load the engineering workflow
and delegate each step to the right skill.
