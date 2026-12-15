---
name: documentation-engineering
description: Use to write or reconcile user instructions, verify examples or address documentation drift across locales, generated output and shipped versions. Not for architectural decision records; use decision-notes.
---

# Documentation Engineering

Identify the reader, installed version, starting state and outcome. Choose the form that helps the reader finish. Give a first-time user one working path, put exact flags and defaults in reference material, and put the reasoning for a durable decision in the project's decision record.

## Resolve drift

1. Follow a claimed command from its public entry point to the parser, default resolution, effect and error path. Check the distributed artifact. A help example can be newer than the latest release.
2. Locate the maintained source, generated copies, translations and linked examples. Fix the source before regenerating. Preserve handwritten sections and historical claims about old versions.
3. For each behavior change, check prerequisites, command, working directory, side effects, visible success and recovery. Use synthetic input and remove private output from examples.

## Rehearse with a reader's environment

An install guide can succeed inside a checkout because a local executable or a generated file is present. Install the packaged artifact into an empty temporary consumer and run the documented entry point from there. Verify the claimed output, then omit one prerequisite and check the recovery instructions. Inspect side effects first. Use local substitutes for external actions and disclose the substitution.

Check links and anchors from the rendered page, including case, punctuation and locale-specific paths. Compare both language versions for defaults and scope. Report tested versions, examples exercised and any unavailable platforms. Label a future-only feature with its actual availability.

Read [the documentation checklist](references/checklist.md) when updating release docs, runbooks, or cross-locale READMEs. Hand off release-note checks to `release-engineering` and record durable architecture decisions with `decision-notes`.

See [Documentation and ADRs](https://github.com/addyosmani/agent-skills/blob/main/skills/documentation-and-adrs/SKILL.md) for matching existing conventions and identifying drift.
