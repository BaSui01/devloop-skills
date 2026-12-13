---
name: grilling
description: Use when a plan, design or scope needs stress-testing before code exists, including "grill me", "pressure-test this", "help me think it through", "should we", "how should we" and any change request whose decisions are still open. Runs a design-tree interview in rounds, one unblocked question set at a time, each with a recommended answer, until the frontier is empty and the user confirms. Read-only research and questions only; never write code, config or git state. Not for lookups, settled plans or one-line fixes.
allowed-tools:
  - filesystem-read
  - grep-search
  - grep-find
  - codebase-search
  - lsp-symbols
  - lsp-references
  - lsp-goto
  - lsp-diagnostics
  - todo-todo-manage
  - memory-manage
  - user-interaction-askUserQuestion
  - sub-agents-activate
  - sub-agents-continue
  - sub-agents-getResult
  - config-manage
  - skills-skill-execute
---

# Grilling

Goal: grind the plan until nothing is silently assumed. Done means every branch of the design tree has been visited, the user has decided each open point, and they explicitly confirm the shared understanding.

## When not to use

- The answer is a fact or a file lookup, not a decision: look it up instead.
- The decision is already settled and the user wants implementation: use `plan-execute`.
- The task is a one-line fix with no design branch: just do it.

## Hard boundaries

- Interview and research only. No code, config, database or Git changes, no side-effecting commands. Implementation starts only after the user confirms.
- Facts are yours to find; decisions belong to the user. Never ask for anything you can look up.
- Reply in the user's language. No decorative headings, no recap of the process.

## 1. Build the tree

- Restate the target and known constraints in one sentence; if the target is vague, ask one scoping question.
- Design tree: each decision is a node; its children are the decisions it unlocks.
- Run `memory-search` first for earlier decisions and pitfalls; do not re-ask settled points.

## 2. Find facts (never ask the user)

Pick the narrowest tool per gap and parallelize when possible:

- Project code, symbols, call chains, contracts: `lsp-*`, `filesystem-read`; use `grep-search` only for literal text such as logs, config and comments.
- Application settings truth: `config-get` / `config-list` (identify the right scope; do not guess files).
- Plugin or MCP tool names and parameters: `toolSearch-discover`.
- In-repo data flow, table structure, existing implementations: Snow App custom `researcher` (or `agent_general`), Antigravity `research` subagent, Codex `researcher` `.toml` subagent.
- External facts, version differences, official docs: `search_web` / `web-search`; require inline citations.
- Genuinely complex trade-offs with multiple viable options: plan/reasoning step or `plan` subagent.

Research is an unsettled prerequisite: only questions downstream of it wait. Ask the rest of the frontier now; do not stall.

## 3. Ask the whole frontier each round

Frontier = decisions whose prerequisites are settled and that you can ask now without guessing.

- Ask using **your host agent's native interactive question tool** (`user-interaction-askUserQuestion` in Snow App — one call per question in one batch; `ask_question` in Antigravity — all questions of the round in one `questions` array; native prompt tool in Codex), and never mix research or file reads into the question batch.
- Give at least two options per question; the first is "Recommended: <full recommended answer>", the rest are concrete alternatives. The user can still add free text.
- Never substitute a Q1/Q2 text list in the message for the interactive tool when one is available.
- Wait for every answer before computing the next frontier; questions that depend on an open item belong to the next round.
- If the user selects mutually exclusive options, ask exactly one follow-up on that point; do not pick for them.

## 4. Record

- After each settled batch, update progress natively (`todo-todo-manage` in Snow App, `update_steps` in Antigravity): decided items, open questions, questions blocked on research. This survives context compaction.
- Report only deltas each round: newly settled decisions, assumptions that were overturned, the next frontier.
- When the user makes a call that will affect later work, save it with `memory-save` (kind=decision): conclusion, rationale, alternatives dropped.

## 5. Converge

The frontier is empty when every branch has been visited and nothing is silently assumed.

Close with four items only: settled decisions, remaining risks and costs, dropped alternatives and why, suggested next verification.

Before asking for the go-ahead, load `decision-notes` and write one `proposed` note: Problem, Proposal, Alternatives considered, Acceptance criteria, Risks. One note per decision area, not one per question. Skip the note only when the user explicitly says the decisions do not need to be kept, or when the change is mechanical. Settle cross-cutting terms in `GLOSSARY.md` only when a term is overloaded or used differently across modules: a glossary entry is a definition, not a decision.

Then ask "Shared understanding reached - start implementing?" Do not act before an explicit yes.
