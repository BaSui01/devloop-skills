# Git & PR Delivery Checklist

- **Scope check**: Confirm `git diff --name-only` contains only task-owned files and no generated artifacts or temporary scratch files.
- **Conflict resolution**: After rebasing or merging, search for conflict markers (`<<<<<<<`, `=======`, `>>>>>>>`) and re-run build + full test suite.
- **Commit hygiene**: Keep commits focused and descriptive (`<type>: <concise summary>`). Never amend or force-push shared branches.
- **PR summary**: State what changed, exact verification commands run after the last edit with observed results, and any remaining assumptions or follow-ups.
