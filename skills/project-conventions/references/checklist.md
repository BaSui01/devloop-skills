# Project Conventions Runbook

Use this checklist before writing code in an existing module to match local idioms.

## 1. Local Pattern Precedence
1. Active files in the target module and its direct tests.
2. Handwritten `.agents/rules/project-guide.md` and `.agents/notes/implemented/`.
3. Formatter/linter configs (`.eslintrc`, `tsconfig.json`, `biome.json`, `.editorconfig`).

## 2. Consistency Checks
- Reuse existing error wrappers, HTTP clients, state stores, and design tokens instead of introducing parallel abstractions.
- Flag conflicting legacy patterns explicitly rather than silently mixing styles.
