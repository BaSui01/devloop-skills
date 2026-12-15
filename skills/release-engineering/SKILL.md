---
name: release-engineering
description: Use for release preparation, package verification, staged rollout or rollback rehearsal. Distinguish local readiness from publication and production health. Not for routine branch commits or PR hygiene; use git-pr-delivery.
---

# Release Engineering

Identify the last shipped revision, candidate revision and working tree contents. Compare public behavior, manifest versions, locks, plugins, minimum runtime, migrations and release notes. Separate released changes from work still in the checkout. Follow the project's version policy when compatibility changes.

## Prove what ships

Inspect build, packaging and lifecycle hooks before invoking them. Use the project's local packaging path. Check entry points, generated files, relative resources, executable permissions and unwanted credentials or caches. For a skill package, install just one skill from the artifact and open its linked guide. A source symlink can mask an omitted file.

Record the package digest after building. Install that exact artifact in a clean consumer outside the repository. Exercise the public command, inspect generated files and repeat with a representative previous installation containing a local customization. Check which changes survive upgrade and uninstall.

## Rehearse a decision to stop

| Evidence | Action |
| --- | --- |
| Clean install passes, upgrade loses settings | Block the upgrade and isolate migration or ownership handling |
| Previous binary cannot read migrated data | Test a compatible repair or restore before declaring rollback available |
| Staged release breaches an agreed error or latency budget | Pause expansion and follow the verified recovery path |
| Too little representative traffic | Keep the result inconclusive and report the missing sample |

Name the cohort, observation interval, comparator, thresholds and owner of the rollout decision. Separate prepared, packaged, published and observed states. Keep tags, publication and deployment within the requested scope. Recheck the artifact identity if any build input changes.

Read [the release checklist](references/checklist.md) before tagging or publishing. Verify branch and commit hygiene with `git-pr-delivery`, coordinate release docs with `documentation-engineering`, and route post-release regressions to `diagnosing-bugs` / `retro`.

See [Baoyu Release Skills](https://skills.sh/jimliu/baoyu-skills/release-skills) for version discovery, dry runs and multilingual changelogs.
