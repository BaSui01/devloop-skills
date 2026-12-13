---
name: grilling
description: Use for a design interview or genuinely unresolved product choices affecting scope, permissions, compatibility or irreversible changes. Ask grouped questions with recommendations after checking project evidence. Skip settled choices and routine implementation details.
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

Resolve consequential choices the project cannot answer. The user can request an interview alone or authorize implementation once those choices are settled.

## When not to use

- The answer is a fact or a file lookup, not a decision: look it up instead.
- The decision is already settled and the user wants implementation: use `plan-execute`.
- The task is a one-line fix with no design branch: just do it.

## Hard boundaries

- Keep the interview read-only. Do not implement disputed choices. Continue independent authorized work outside the interview.
- Find verifiable facts in project sources. Respect prior approvals and avoid asking for routine reversible choices.
- Reply in the user's language. No decorative headings, no recap of the process.

## 1. Build the tree

- Restate the target and known constraints in one sentence; if the target is vague, ask one scoping question.
- Design tree: each decision is a node; its children are the decisions it unlocks.
- Check the project guide, relevant decisions and current contracts. Use host memory only when available and authorized.

## 2. Find facts (never ask the user)

Pick the narrowest available host tool per gap. Map these examples to the current host.

- Project code, symbols, call chains, contracts: `lsp-*`, `filesystem-read`; use `grep-search` only for literal text such as logs, config and comments.
- Application settings truth: `config-get` / `config-list` (identify the right scope; do not guess files).
- Plugin or MCP tool names and parameters: `toolSearch-discover`.
- For in-repo data flow or existing implementations, inspect the owner directly. When delegation is authorized, available roles include the Snow App custom `researcher` (or `agent_general`), Antigravity `researcher` role or built-in research, Codex `researcher` `.toml` subagent.
- For external facts use the allowed documentation or search tools and cite the source.
- For complex trade-offs, compare constraints directly or use an available `architect` when permitted.

Research is an unsettled prerequisite: only questions downstream of it wait. Ask the rest of the frontier now; do not stall.

## 3. Ask the whole frontier each round

Frontier = decisions whose prerequisites are settled and that you can ask now without guessing.

- Ask using **your host agent's native interactive question tool** (`user-interaction-askUserQuestion` in Snow App — one call per question in one batch; `ask_question` in Antigravity — all questions of the round in one `questions` array; native prompt tool in Codex), and never mix research or file reads into the question batch.
- For choices with meaningful alternatives, give at least two options. The first is "Recommended: <full recommended answer>", the rest are concrete alternatives. The user can still add free text.
- Never substitute a Q1/Q2 text list in the message for the interactive tool when one is available.
- Wait for every answer before computing the next frontier; questions that depend on an open item belong to the next round.
- If the user selects mutually exclusive options, ask exactly one follow-up on that point; do not pick for them.

## Example of a dependent choice

“Share a draft with reviewers” leaves reader scope open. If team membership is already mandatory, check the current invite and revocation rules before asking about public links. Otherwise ask who may open the draft, giving concrete consequences for named reviewers, organization members and anyone with a link. Recommend the option consistent with current expectations.

If the answer is named reviewers, remove public-link expiry from the tree. If the answer permits anonymous access, resolve lifetime and revocation before deciding cache behavior. A settled read-only policy already rules out editing. Preserve independent questions about what a reviewer actually needs to see.

When only a free-form answer can establish the product goal, ask directly. Where native prompts are unavailable, use one concise message. Treat a preselected option or silence as unresolved. Recompute only the affected branches after a correction.

See [Matt Pocock's Grilling](https://github.com/mattpocock/skills/blob/main/skills/productivity/grilling/SKILL.md) on decision dependencies and recommendations.

## 4. Record

- After each settled batch, update progress natively (`todo-todo-manage` in Snow App, `update_steps` in Antigravity): decided items, open questions, questions blocked on research. This survives context compaction.
- Report only deltas each round: newly settled decisions, assumptions that were overturned, the next frontier.
- Carry settled decisions into the current plan. Preserve durable choices with the project’s approved decision workflow.

## 5. Converge

The frontier is empty when every branch has been visited and nothing is silently assumed.

Close with four items only: settled decisions, remaining risks and costs, dropped alternatives and why, suggested next verification.

For an interview-only request, stop after reporting the outcome. For an authorized change, continue with `plan-execute` once all necessary answers are known. Use `decision-notes` when a lasting decision warrants it. Ask for authorization only when the user has not given it or the selected mode requires it.
