# Select a probe from the symptom

| Report | Reproduce | Rule out a false positive |
| --- | --- | --- |
| “Save is visible but does nothing” | Bring the button into view. Compare center hit and focus. Tab to it and try keyboard activation in a safe fixture. | A child icon can be the true hit target. A center outside the viewport or a zero-size box gives no sample. Confirm an overlay with the actual hit stack. |
| “Mobile layout scrolls sideways” | Measure the page and the table wrapper at the same width. Compare first and last columns and the header. | Intentional scrolling within a table can coexist with zero page overflow. Check the focused cell remains visible. |
| “Dialog traps me” | Open by keyboard, walk forward and backward through focus stops, dismiss and check the return target. | Containment is expected in a modal. A missing exit, obscured focus or focus escaping behind it is evidence. |
| “Header jumps” | Capture the transition with a timeline. Correlate shifts with fonts, image dimensions or async insertion. | Two identical final screenshots can miss the entire shift. Check reduced motion separately. |

## Repeat a local comparison

Run the project's installed CLI on a synthetic, loopback page. Adapt selectors to actual markup. The URL must omit credentials, query and fragment. Use a fresh name for a new accepted baseline.

```sh
devloop-skills visual capture --name order-sheet --url http://localhost:3000/orders --click "#open" --wait "dialog[open]" --selector "#save" --viewport 390x844 --theme light
devloop-skills visual compare --name order-sheet --url http://localhost:3000/orders --click "#open" --wait "dialog[open]" --selector "#save" --viewport 390x844 --theme light
```

Run capture before the change and compare after it. For a peer, capture its URL, then pass that URL as `--reference-url` on compare with the target URL and the same recipe. The CLI isolates the context and blocks cross-origin resources. If that breaks sign-in or fonts, record the difference and use the approved live browser for that path. A tolerance for pixels cannot waive a geometry or runtime failure.

When polling or streaming continues, wait for the expected UI state. Use fresh locators after changes. Report observations separately for reproduced, cleared, not reproduced and blocked states.

Community references — [mblode UI Verification](https://github.com/mblode/agent-skills/blob/main/skills/ui-verification/SKILL.md) for scoped probes, [Anthropic Webapp Testing](https://skills.sh/anthropics/skills/webapp-testing) for inspecting the running app and [Playwright](https://playwright.dev/docs/best-practices) for independent sessions and user-facing locators.
