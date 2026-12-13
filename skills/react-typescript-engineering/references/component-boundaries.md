# Choose an interface from the invalid states

| Pressure | Smallest useful change | Check |
| --- | --- | --- |
| One independent option such as disabled | Keep the flag | Other variants still behave independently |
| Create and edit require different data | Use a discriminated union, narrow before accessing fields | Creating cannot require a persisted ID |
| Header and footer vary independently | Pass children or explicit slots to a common frame | Variants share markup without branching in every child |
| Siblings coordinate a draft | Lift state to their closest common owner. Expose a scoped provider only for distant consumers | Two mounted editors stay independent |
| Input loses focus every render | Check inline component definitions and changing keys | The same DOM node survives typing |

For a draft editor, distinguish an identity change from a background refresh. A key based on the document ID can reset state on navigation. A key based on a changing timestamp can discard typing on every refetch. Preserve dirty fields, handle revision conflicts explicitly and follow the product's unsaved-change policy.

```ts
type EditorProps =
  | { mode: "create"; initialTitle: string }
  | { mode: "edit"; documentId: string; revision: number }
```

Keep the draft out of a broad provider if only the editor consumes it. In a profiler, compare commit counts and time for a fixed keystroke sequence. Split a hot subscription or move the expensive child before adding memoization. A stable callback helps only if a consumer can skip work.

Respect the supported peer range. A shared library that still supports React 18 must keep a compatible ref contract even if the consuming app uses React 19. Test both the app and the exported types.

Further reading — [Vercel Composition Patterns](https://skills.sh/vercel-labs/agent-skills/vercel-composition-patterns) on explicit variants, composition and ownership.
