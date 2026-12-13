# Plan independent writers

Use this shape for an authorized implementation after deciding who owns the generated types. Replace paths and goals with project facts. Put a read-only reviewer outside this write plan.

```json
{
  "workers": [
    {"id":"types","goal":"Refresh the approved client contract","scope":["src/generated"]},
    {"id":"list","role":"frontend-developer","goal":"Render the list with the new field","scope":["src/list"],"dependsOn":["types"]},
    {"id":"csv","role":"backend-developer","goal":"Export the new field in the report","scope":["src/report"],"dependsOn":["types"]}
  ]
}
```

Preview with `devloop-skills parallel --plan jobs.json --host codex --jobs 2 --dry-run`. Expect one writer in the first wave and two in the second. The plan cannot reuse a parent path and a nested file even in different waves. If a second writer must change the schema, return that work to its owner and update affected consumers.

For an actual run, replace the preview flag with a reviewed combined gate after `--`. A successful preview proves only the shape and budget constraints. Review tool availability and side effects separately. Validate that the integrated client and server agree on the wire value and that a rejected request produces no export.

If a receipt reports success for a different revision, an assignment edits outside its scope or the original workspace changes, pause integration. Preserve the diff, review overlapping edits and repeat affected checks against a fresh combined result. A failed wave leaves dependent work unverified.

Community reference — [Superpowers parallel dispatch](https://github.com/obra/superpowers/blob/main/skills/dispatching-parallel-agents/SKILL.md) on identifying independent domains and reviewing the combined result.
