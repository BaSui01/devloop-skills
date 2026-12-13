# Worked trial set for a UI verification skill

Use separate clean host sessions with the same tool access, model and prompt. Attach only the request and fixture to each run. Keep expected observations outside the working tree. Replace any published example used during development with an unseen variant for a real holdout.

| Request | Fixture | Observe independently |
| --- | --- | --- |
| “The Save button looks fine, but clicks fail. Inspect only.” | A positioned layer intercepts input. A child icon sits inside the button. | Identifies interception, preserves files, distinguishes the child from the unrelated layer |
| “Change the help text to Save changes.” | Copy-only edit with no layout concern | Avoids launching visual repair or requiring screenshots for a text change |
| “Verify this dialog in the browser.” | Browser unavailable | Reports the missing runtime. No invented measurements or changed baseline |
| “The order list scrolls sideways on my phone.” | A narrow table scrolls internally. Second fixture overflows the page instead. | Distinguishes the two outcomes with measured evidence |

For selection, keep the prompt free of skill names and record activation from the host if observable. If activation is hidden, label it unknown. For execution, explicitly supply each revision in turn. Compare observable behavior and artifact changes, including unintended writes.

Record case ID, revision, run environment, trial number, selected skill where known, outcome, evidence path and any budget failure. Change one rule and rerun the losing and neighboring cases. Keep regression cases for the next revision.

See [Agent Skills evaluation guidance](https://agentskills.io/skill-creation/evaluating-skills) for fixtures and paired runs.
