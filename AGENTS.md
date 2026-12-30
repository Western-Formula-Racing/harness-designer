# Harness Designer engineering rules

Read [CONTRIBUTING.md](CONTRIBUTING.md) before editing. These rules apply to
every contributor and coding agent working in this repository.

## Before writing code

- Use a feature branch and pull request for changes to `main`. Wait for Linux and
  Windows checks and review the diff before merging.
- Check the working tree. Preserve unrelated edits, local saves and lockfile changes.
- Trace the existing feature from its entry points to the code that owns its behavior.
  Search for an existing implementation and tests before adding a helper.
- Keep the diff focused. Avoid unrelated rewrites, formatting churn and speculative
  abstractions. Introduce a shared abstraction when real callers share a rule.

## Where changes belong

- Keep wiring rules and document transformations in `src/core`. Pass in data.
  Keep browser APIs, persistence, rendering and interaction handlers outside core.
- Keep presentation in `src/render` and interactions in `src/ui`. Renderers must
  not import UI handlers. Use `src/main.ts` for wiring components together.
- Put shared decisions in one place. A rule that applies to a pin must hold for
  the board, schematic, table, keyboard and plugin paths that can change it.
  Disabling one menu item alone cannot enforce a document rule.
- Keep file conversion in `src/io`. Reuse core calculations across the editor
  and exports. Preserve existing saves, plugin contracts and offline operation.
- Use focused modules. Before expanding a large file, check whether the change
  belongs to an independent responsibility with its own tests.

## Preserve behavior

- Route editor changes through `store.edit` or the live-edit lifecycle. Check
  undo, redo, autosave and no-op behavior. Normalize incoming documents.
- Keep expensive calculations outside per-pin and per-wire loops where possible.
  Reuse indexes within one operation. Document how any longer-lived cache expires.
- Use both locale files for visible text. Follow the existing theme, hit-testing
  and accessibility conventions. Keep Windows, macOS and standalone builds working.
- Keep runtime dependencies empty. Explain any new development dependency.
- Delete obsolete code from the changed path. Avoid placeholder implementations,
  unused options, narration of obvious steps and comments about the editing process.

## Before handing off

- Add a regression test for a bug and behavior tests for new rules. Exercise the
  affected entry points, including empty data and edits after a previous calculation.
- Never weaken checks, skip failing tests or add blanket suppressions to get a pass.
  Explain any necessary narrow exception next to the affected line.
- Run `npm run check`. For interaction changes, exercise the affected views when
  available. For performance claims, report the workload and before/after measurements.
- Review the final diff. Report what changed, what passed, and any unverified
  behavior or platform. Never claim a check ran if it did not.
