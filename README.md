# @deepseek-ai/dsh-client-ui-thinking-keywords


[手写README](README_HUMAN.md)


[机写README中文](README.zh.md)

Thinking-chain keyword surface for the dsh web GUI.

## Model Experience

- **Underlines**: every occurrence of a configured keyword inside a Think
  block is underlined in the rule's color (CSS Custom Highlight API — the
  React-managed text nodes are never mutated, so streaming stays stable).
- **Block bars**: each Think block shows one color bar per distinct matched
  keyword at its bottom (the same keyword marks one bar only). Bars are
  computed against the full reasoning text even while the block is collapsed.
- **Rules**: ship with `let me` (red) and `i am` (green) presets; add,
  remove, recolor, or rename keywords, and toggle case sensitivity.
- **Per-rule action** (dropdown):
  - `none` — highlight only (default);
  - `notify` — in-app toast + OS notification when granted (10 s cooldown);
  - `stop-and-restart` — while the session is running: cancel the current
    turn, open a new session in the same workspace, and resend the first
    user prompt. Once per session; consecutive budget defaults to 1000.
- **Notify-then-disable**: once a rule's notify action fired, that rule's
  restart action is disabled until reset from the settings page.
- **Workspace gate**: actions are OFF by default. A dot toggle injected at
  the front of every workspace row in the sidebar enables notify/restart for
  that workspace only; highlighting is never gated.
- **Persistence**: the whole configuration is stored through the slot store
  engine's `persist` seat (localStorage key `thinkkw.config.v2`), with a
  migration from the dynamic-plugin era key `thinkkw.config.v1`.

## Enabling

The package ships as a `dsh.client` roster row. In a bundle composition:

```yaml
- id: ui-thinking-keywords
  name: '@deepseek-ai/dsh-client-ui-thinking-keywords'
```

and as a dependency of the composing bundle package. Sharing to another
deployment means publishing (or vendoring) this package, adding the
dependency, and adding the row above — no host-side rows are required:
stop/send ride the scope-addressed `conversation` service.
