# Agent Note: Align skills catalog and evolution engine with progressive-disclosure best practices
Status: implemented

## Problem

While the 38 existing skills were concise, 16 lacked explicit negative exclusion boundaries in `description`, only 7 had deterministic `scripts/` probes, `validate-skills.mjs` rejected standard `agentskills.io` optional frontmatter (`license`, `compatibility`, `metadata`), `evals/skills/cases.json` lacked near-miss boundary confusion pairs and no-skill ablation support, `SkillEvolutionEngine` only mutated `SKILL.md` inline, and Python, CI/container, and MCP server workflows lacked dedicated skills.

## Decision

- Extended `scripts/validate-skills.mjs` and `scripts/skill-frontmatter.mjs` to support `license`, `compatibility`, `metadata`, 500-line L2 body bounds, and dual-format `allowed-tools` parsing.
- Added negative exclusion clauses across all original skills, created 7 additional deterministic probes (`probe-react.mjs`, `check-migrations.mjs`, `probe-backend.mjs`, `summarize-diff-risk.mjs`, `probe-python.mjs`, `check-ci-docker.mjs`, `check-mcp-schema.mjs`), and added 3 high-ROI skills (`python-engineering`, `ci-cd-containers`, `mcp-agent-engineering`).
- Upgraded `evals/skills/compare.mjs` and `cases.json` with `nearMiss` confusion pairs and `--ablation`, expanded `evals/coding/fixtures/` from 4 to 7 with trajectory efficiency scoring, and added `I_DESCRIPTION` and `J_OFFLOAD_REF` strategies plus domain-aware `classifyUserIntent` routing.

## Alternatives considered

- **Leave skills prose-only and append evolution lessons to `SKILL.md`**: Rejected because prose rules drift under model variance and repeated appends bloat L2 context.
- **Replace Snow-style `allowed-tools` lists across every skill**: Rejected to preserve Snow App compatibility while keeping parser support for both list and space-delimited forms.

## Consequences

- `npm run validate`, `node evals/skills/compare.mjs`, and `npm run release:check` validate 41 skills, 8 near-miss boundary cases, and 7 coding fixtures offline.
- Installed copies under `.agents/skills` and `.snow/skills` must be re-synced via `npm run sync` when working from a source checkout.
