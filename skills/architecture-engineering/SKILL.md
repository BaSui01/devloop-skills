---
name: architecture-engineering
description: Use when choosing a module boundary, reversing dependencies or planning a cross-module migration. Produce an ownership decision, transition path and verification strategy. Not for local code cleanup; use refactoring.
---

# Architecture Engineering

Start with one change that was expensive or unsafe. Look at representative commits, domain terms and existing decisions. Use `devloop-skills graph`, `devloop-skills impact <path>` and `devloop-skills audit` when available. Confirm runtime wiring, callbacks, event handlers and generated clients in source.

## Find the responsibility that leaks

Draw one path from caller to durable effect. Mark who validates the rule, owns writes, commits, retries and exposes the result. If every caller has to know the same storage or ordering rule, name the operation that could hide it.

| Alternative | Good evidence | Cost to test |
| --- | --- | --- |
| Local change | One caller and one owner already enforce the invariant | Does a second call path duplicate it? |
| Deeper module | Multiple callers repeat policy and change together | Can callers test through one stable public operation? |
| Separate process | Independent scaling, isolation or release cadence is demonstrated | What happens on timeout, duplicate delivery or partial outage? |

For example, if HTTP and batch callers both validate stock and then deduct it separately, make the inventory owner expose one atomic reservation. A thin wrapper around the original two calls still permits a race. With two simultaneous claims on the last unit, verify one reservation and one denial.

## Migrate by caller

Introduce the compatible operation, keep one authoritative writer, migrate callers and check background consumers before retiring the old interface. For independently deployed clients, test old and new combinations. Rehearse rollback at the last reversible point. If a required atomic invariant would span two stores, settle failure recovery before moving the write.

Record the chosen ownership, rejected alternative, allowed dependency direction and a check for violations. For a behavior-preserving move, use `refactoring` to plan the comparisons.

Read [the architecture checklist](references/checklist.md) when evaluating cross-module migrations, dependency reversals, or shared invariants.

See [Matt Pocock's software architecture skill](https://github.com/mattpocock/skills/blob/main/skills/engineering/improve-codebase-architecture/SKILL.md) for identifying shallow modules and areas that change together.
