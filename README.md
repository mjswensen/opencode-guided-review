# opencode-guided-review

Guided review for OpenCode Desktop. A model splits a branch's committed changes into ordered steps. Each step has a short title, one or two sentences of explanation, and the changed files it covers. Every changed file belongs to exactly one step. Lockfiles, generated code and mechanical changes go into a final **Skim** step.

## How it works

- **Guide button.** It sits at the end of the side region's tab strip, and is also available as the "Guide changes" command and in the **+** menu. It opens the Guide rail and writes a guide only when you ask.
- **Rail.** Clicking a step makes it active and shows its first file in the Review panel. Clicking a file in the active step shows that file. When you open a file in the Review panel, the rail switches to the step that holds it.
- **What a guide covers.** It covers committed changes, from the branch's merge base to `HEAD`. Guides are cached per head commit. Uncommitted changes don't invalidate the cache; instead the rail notes that it is older than the working tree. After a new commit, the rail keeps showing the old guide, marks it stale and offers **Update**.
- **Review progress.** Each file has a checkbox for marking it reviewed. A step's checkbox is checked when all its files are, unchecked when none are, and indeterminate in between; clicking it checks or clears the whole step. Progress is saved in plugin storage as a fingerprint of each checked file's diff (its blob at the merge base and at the head), so it survives regenerating the guide and syncs across windows. After a new commit, an amend or a rebase, only the files whose diff changed are unchecked.
- **Model.** Choose it under **Settings → Guided review**. If none is set there, the plugin uses its `model` option, and then the server default.

> Tip: drag the Guide tab to the bottom pane. It then stays open while the Review panel shows the diff.

## Install

The GUI part loads only from the global config, `~/.config/opencode/opencode.json`:

```jsonc
{
  "plugins": [
    { "package": "/path/to/opencode-guided-review", "options": { "model": "anthropic/claude-haiku-5-5" } }
  ]
}
```

Build the GUI bundle once with `bun run build`, or run `bun run dev` to rebuild on every change.

## Layout

| File | Part |
|---|---|
| `src/guide.ts` | Pure logic: skim heuristics, prompt, reply parsing and normalization, review log |
| `src/git.ts` | Server helpers: merge base and per-file diff fingerprints |
| `src/rpc.ts` | RPC contract `guided-diff`: `get`, `generate`, `progress`, `mark` |
| `src/index.ts` | Server part: reads `HEAD` and the committed diff, calls the model, caches results in plugin storage |
| `src/gui.tsx`, `src/gui/*` | GUI part: rail panel, Guide button, commands, settings page |

## Limits

- OpenCode's plugin API can open a file in the Review panel but can't scroll to or highlight lines inside it, so the rail highlights steps and files rather than diff lines.
- A file outside the Review panel's current mode (for example, when it shows only uncommitted changes) appears dimmed in the rail. Clicking it explains why it can't be shown.
- Sessions on remote servers aren't supported. RPC calls go to the desktop app's own server.

## Develop

```sh
mise install      # installs the pinned Bun
bun install
bun run test      # unit tests for src/guide.ts
bun run typecheck
bun run build
```
