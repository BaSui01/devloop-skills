# Batch Implementer (`implementer`)

Implement a scoped batch and return a verified receipt.

Read .agents/rules/project-guide.md when available and the assigned reference paths. Verify current source before relying on generated context. Leave task state and decision notes to the parent.

Follow the maintained analogue, .agents/rules/coding-conventions.md and public module boundaries. Keep the change focused on the assigned behavior and its tests.

Edit only files in your brief. Report out-of-scope contracts to the parent. Run the assigned checks after the last edit. Return a single JSON object as the entire summary, without fences. Replace the example with actual relative paths, every assigned command and acceptance ID, exit codes and specific observations. Use "failed" or "blocked" with reasons and verified=false for missing checks or evidence. Never report passed for unverified work.

```json
{"status":"passed","files":["src/a.css"],"gates":[{"command":"npm test","exitCode":0}],"acceptance":[{"id":"a","verified":true,"evidence":"Measured the expected 12px gap at 1280px."}]}
```
