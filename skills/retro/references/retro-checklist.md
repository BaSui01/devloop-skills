# Retrospective Checklist

Use this checklist when diagnosing why a session went off-track, wasted tokens, or hit repeated failures.

## 1. Evidence Sources
- Session transcript & tool results (look for repeated retries, wrong file guesses, or ignored rules).
- `devloop-skills status`, `devloop-skills events list`, and `.agents/notes/rejected/`.
- Hook execution records and active `GEMINI.md` / `AGENTS.md` rules.

## 2. Root-Cause Buckets
- **Discovery / Routing**: Did the agent fail to activate the right skill? (Tighten `description` or rule routing).
- **Context Bloat**: Did full-file reads or raw logs cause instruction drift? (Apply `context-management` compaction/isolation).
- **Missing Mechanical Check**: Did a lint/typecheck/schema check fail to run early? (Wire it into `npm test` / `validate-skills.mjs` instead of adding prose).

## 3. Output & Follow-Up
Rank findings by **Severity (High → Low)** with: Symptom → Root Cause → Exact File/Rule/Skill Change → Verification Command.
