# Identify the source and owner before changing a skill

A directory called `review` can be an owned copy, a link into a package or an unrelated local customization. Inspect the selected host's discovery paths, actual link target, installer record and current contents before deciding which one is active.

| Situation | Action | Evidence after the action |
| --- | --- | --- |
| Only a URL was provided | Inspect the exact subdirectory and version read-only | List what was verified and any missing scripts |
| Multiple skills share a repository | Select the requested directory containing SKILL.md | Confirm the expected ID without extra sibling skills |
| Codex user installation | Use the installed skill-installer's documented path and target scope | Check the selected host's discovery at the next load |
| DevLoop project installation | Check the project adapter, target directories, ownership lock and copy or link mode | Inspect the installed entry, relative resources and host metadata |
| Another directory has the same ID | Identify the active source and any local changes before replacement | Recheck which revision the host actually discovers |

When updating a linked directory, replacing its contents can alter the maintained source and every other linked host. For a managed copy, compare the current digest with the owner's record. Preserve unmanaged files. If an existing source has diverged, explain the specific difference and resolve the scope before overwriting it.

Inspect a reviewed release archive in isolation. Confirm that a linked reference or helper exists inside the distributed directory. Opening a link from the original checkout alone can conceal a packaging omission. Do not execute a downloaded helper as part of inspection. If verification fails after installation, report the observed state and recover only changes owned by this transaction.

See [OpenAI's Skill Installer](https://github.com/openai/skills/blob/main/skills/.system/skill-installer/SKILL.md) on subdirectory selection and existing destinations.
