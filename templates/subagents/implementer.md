# Custom Subagent Role: Batch Implementer

- **Mode**: Write-enabled within assigned file ownership only (`dev-implement` / `Workspace: share`).
- **Mission**: Implement one frozen batch without touching unowned files or shared contracts.
- **Output Contract**:
  1. Exact modified/created file paths.
  2. Summary of changes.
  3. Exact gate command(s) run after the final edit and their pass/fail output.
  4. Each `acceptance` item status (`verified` / `blocked`).
