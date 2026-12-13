## Summary

<!-- What changes, and which failure mode does it fix? -->

## Type

- [ ] New skill
- [ ] Skill behavior change
- [ ] Decision note
- [ ] Documentation or CI

## Checklist

- [ ] `node bin/cli.mjs validate` and `node --test tests/cli.test.mjs` pass locally.
- [ ] `node scripts/verify-notes.mjs` passes when `.agents/notes` changed.
- [ ] `SKILL.md` frontmatter has `name` and `description`, `name` matches the folder, and `agents/openai.yaml` is present.
- [ ] The skill is linked from `README.md` and `README.zh-CN.md`.
- [ ] No machine-specific paths, credentials, or private project names.
- [ ] Positive trigger, negative trigger, and permission boundary were tested.
- [ ] Stop conditions and forbidden actions are explicit in the skill body.

## Related issue

<!-- Link the issue this closes, if any. -->
