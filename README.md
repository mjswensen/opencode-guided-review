# opencode-guided-review

Guided review for OpenCode Desktop. A model splits a branch's committed changes into ordered steps. Each step has a short title, one or two sentences of explanation, and the changed files it covers. Every changed file belongs to exactly one step. Lockfiles, generated code and mechanical changes go into a final **Skim** step.

## How it works

- **Guide button.** It sits at the end of the side region's tab strip, and is also available as the "Guide changes" command and in the **+** menu. It opens the Guide panel and writes a guide only when you ask.
- **Guide panel.** The rail of steps sits beside the branch's diff (above it in a narrow pane). Clicking a step makes it active and shows its first file's diff. Clicking a file shows that file. "Guide: next step" and "Guide: previous step" move through the steps.
- **What a guide covers.** It covers committed changes, from the branch's merge base to `HEAD`. Guides are cached per head commit. Uncommitted changes don't invalidate the cache; instead the rail notes that it is older than the working tree. After a new commit, the rail keeps showing the old guide, marks it stale and offers **Update**.
- **Review progress.** Each file has a checkbox for marking it reviewed. A step's checkbox is checked when all its files are, unchecked when none are, and indeterminate in between; clicking it checks or clears the whole step. Progress is saved in plugin storage as a fingerprint of each checked file's diff (its blob at the merge base and at the head), so it survives regenerating the guide and syncs across windows. After a new commit, an amend or a rebase, only the files whose diff changed are unchecked.
- **Model.** Choose it under **Settings → Guided review**. If none is set there, the plugin uses its `model` option, and then the server default.

## Install

Requires OpenCode 2.6.1 or later. Install the plugin from the `release` branch. This adds it to your **global** config, `~/.config/opencode/opencode.jsonc`, which is the only config OpenCode Desktop loads GUI plugins from:

```sh
opencode plugin add github:mjswensen/opencode-guided-review#release
```

To set the plugin's fallback model, turn the entry into an object:

```jsonc
{
  "plugins": [
    { "package": "github:mjswensen/opencode-guided-review#release", "options": { "model": "anthropic/claude-haiku-5-5" } }
  ]
}
```

The `release` branch holds the built plugin, including the Desktop GUI bundle `gui/init.js`, which is gitignored on `main`. A GitHub Action (`.github/workflows/release.yml`) runs the checks, builds the plugin and updates `release` on every push to `main`. Because the config entry follows a branch, OpenCode checks for a newer build at startup and every 24 hours. Run `opencode plugin update` to update right away.

## Layout

| File | Part |
|---|---|
| `src/guide.ts` | Pure logic: skim heuristics, prompt, reply parsing and normalization, review log |
| `src/git.ts` | Server helpers: merge base and per-file diff fingerprints |
| `src/rpc.ts` | RPC contract `opencode-guided-review`: `get`, `generate`, `progress`, `mark` |
| `src/index.ts` | Server part: reads `HEAD` and the committed diff, calls the model, caches results in plugin storage |
| `gui/plugin.toml` | GUI manifest (Psychoscript contract 1.21), exported as `./gui-experimental` |
| `gui/src/*` | GUI part: Guide panel, Guide button, commands, settings page. Bundled into `gui/init.js` |
| `gui/locales/en.json` | GUI messages |

## Limits

- The plugin API can't open a file in OpenCode's own Review panel, so the Guide panel draws the branch's diff itself.
- A guide file the branch diff no longer lists (for example, after its change was reverted) appears dimmed in the rail. Clicking it explains why it can't be shown.

## Develop

```sh
mise install      # installs the pinned Bun
bun install
bun run test      # unit tests for src/guide.ts and src/git.ts
bun run typecheck # server part, then the GUI against the Psychoscript declarations
bun run build
```

To run a local checkout instead of the `release` build, point your global config at the checkout. Remove the `release` entry first so only one copy loads.

```jsonc
{
  "plugins": [{ "package": "/absolute/path/to/opencode-guided-review", "options": {} }],
}
```

Run `bun run build` (or `bun run dev` to rebuild on every change), then use **Reload** on the plugin in Settings › Extensions › Plugins.
