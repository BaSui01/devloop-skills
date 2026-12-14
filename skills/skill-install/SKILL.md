---
name: skill-install
description: Use to inspect a skill link or install, update and remove agent skills in a specific host and scope. A link alone permits inspection. Verify ownership and resources before writes. Skip package dependencies.
---

# Skill Install

Goal: install exactly the Skill the user asked for, into the scope they chose, after showing what it will run. This is environment maintenance, not development.

## When not to use

- The target is an npm package, a system package or a project dependency: use the project's package manager.
- The user only shared a link without asking to install: read it, summarize it, and ask before writing anything.
- The repository is private and the user did not provide access: report it instead of guessing contents.

## 1. Verify the source

Fetch the repository page and its `SKILL.md` before any write:

- repository owner, license and last activity;
- the real `SKILL.md` frontmatter: `name`, `description`, `allowed-tools`;
- every referenced script, template and dependency, and whether it runs `npx`, network calls or installers;
- whether it depends on another Skill.

If the contents cannot be read, stop. Do not install from a name alone.

## 2. Decide the scope

Check the active host and its actual discovery directories. For Codex, DevLoop, multi-skill sources or conflicting installations, use [the installation comparison](references/installation.md). The table below describes common Snow and shared project locations.

| Scope | Where it lands | Use when |
| --- | --- | --- |
| global | `~/.snow/skills/<id>/` | the Skill is useful across projects |
| project | `<project>/.snow/skills/<id>/` | one project only; usually gitignored |
| versioned | `<project>/.agents/skills/<id>/` committed | the team must get it with the repository |

State which one you will use and why. A multi-Skill repository can be installed with a subdirectory pointing at its `skills` folder; a single Skill uses its own directory.

## 3. Show the impact

Before the write, report in one short block:

- source URL and the Skill id that will be created;
- scope and target path;
- scripts that will exist on disk and whether they execute anything;
- whether an existing Skill with the same id will be replaced.

Proceed within the user’s specified scope. If the request covers inspection only, stop after reporting. Resolve an ambiguous destination or an unapproved replacement before changing it.

## 4. Install and read back

Use the selected host’s supported installer. For Snow App with the matching tool schema, use the following operation.

```text
config-manage action=set scope=skills key=<skill-id> projectId=<projectId-or-empty>
  value={"url":"<owner>/<repo>@<branch>:<subdir>","location":"global|project"}
```

Then `config-manage action=list scope=skills` and check the id, `path`, `location`, `source` and enabled state. Report the actual values; do not claim success from the write result alone.

## 5. Update and uninstall

- Update: compare the recorded revision with the requested target. Review the diff and verify which revision the installer actually resolves. A moving branch and a pinned commit have different update behavior.
- Uninstall: only for Skills with a GitHub install record. Show scope, id, projectId and the directory that will be deleted, get explicit confirmation, then `config-manage action=delete scope=skills key=<id> confirmed=true`.
- A manually placed Skill has no install record: delete its directory only after confirming the exact path.

## Stop conditions

- The repository has no `SKILL.md` at the target level: report where it actually is instead of installing the wrong directory.
- The Skill runs an installer, requests credentials, or writes outside its own directory: stop and report; this needs a separate decision.
- The same id exists in another scope: report the collision and ask which one wins.

## Output

Source, verified facts, chosen scope and path, confirmation, read-back values, and any script or dependency the user should know about.

Route post-install activation or routing defects to `skill-evolution` or `retro`.
