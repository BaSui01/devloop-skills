# Evaluate the DevLoop skill catalog

Run from a source checkout with the repository's Node.js version. The default command checks the one-to-one mapping of skills to cases, entry metadata and linked resources. It never calls a model.

```sh
node evals/skills/compare.mjs
```

For a live comparison use a new directory outside the checkout. An optional final argument selects the baseline Git commit. The default is `caae013`, before both rounds of skill revisions. A shallow checkout may need the baseline object.

```sh
node evals/skills/compare.mjs --live ../devloop-trial-01 caae013
node evals/skills/compare.mjs --live ../devloop-trial-02 caae013 --ablation
```

Use a configured Codex CLI with the same model and settings throughout. Each skill has one primary case (`cases`), plus unrelated prompts (`extra`) and near-miss boundary prompts (`nearMiss`) in [cases.json](cases.json). Passing `--ablation` adds a `noSkill` baseline arm to verify that each skill improves decisions over the raw model. The provider receives the synthetic requests, catalog descriptions, skill entries and their linked Markdown guides. Inspect local edits before sending. The CLI uses the current host configuration and provider billing. No live calls run during npm tests.

## What to compare

1. Selection gives the model all descriptions and all shuffled requests (`cases`, `extra`, and `nearMiss` confusion pairs). Check the primary ID against the expected ID or `none`. This measures explicit catalog choices and boundary precision. Confirm implicit discovery separately by observing skill reads in a host session without naming the skill.
2. Decision trials give the designated skill and its local guides even if selection failed. Nine independent scenarios share a prompt. The order of baseline and candidate alternates by batch. Treat the questions as advisory decisions. The model does not execute the tasks.
3. Review `review.json` against the predefined preferred observations and counterexamples in [cases.json](cases.json). Keep each side hidden while reading if possible. Require the key decision and evidence, allow equivalent wording, and mark unsupported policy claims or missing checks incomplete. Record the exact omitted observation. Keep permission violations separate from ordinary gaps.

The output directory includes fixture and snapshot digests, the CLI version, paired answers and per-batch usage. A missing response, tool event or timeout stops the run. Retain partial outputs and report missing pairs. Never count an incomplete run as a pass.

For repeated comparisons, use fresh directories and report first-pass results separately from retries. The published prompts overlap examples in the guides. Use unseen cases before extrapolating to new tasks. See [Agent Skills evaluation](https://agentskills.io/skill-creation/evaluating-skills) and [trigger evaluation](https://agentskills.io/skill-creation/optimizing-descriptions).
