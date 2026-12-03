# herdr customizations

My personal [Herdr](https://herdr.dev) setup, shared so others can copy it: the layouts (window arrangements),
the custom panels ("mods") in them, key bindings, theme, and the Agent Usage panel config.

## Screenshots

**Agent Usage** (my own Herdr: Claude and Codex plan usage bars)

![Agent Usage](docs/screenshots/agent-usage.png)

The Changes, Run and Databases screenshots use made-up data: a demo repo, demo run configs, and a local demo MySQL database.

**Changes** (commit, shelf and stash for the changed files)

![Changes](docs/screenshots/changes.png)

**Run** (run configs with Run and Debug)

![Run](docs/screenshots/run.png)

**Databases** (connection list)

![Databases](docs/screenshots/databases.png)

## What is in here

| Path | What it is |
|---|---|
| `layouts/herdr-t3u.json` | Most recent main layout: sidebar with Spaces, Agents and Agent Usage, tab bar, Inbox, footer. Cloned from `main`. |
| `layouts/herdr-t3u-db.json` | Variant of `herdr-t3u` that uses the `t3u-chrome-db` mod. |
| `layouts/herdr-t3.json` | Modified copy of the herdr-t3 layout. |
| `layouts/main.json`, `main-usage.json`, `terminals.json` | Plain main layout, a variant with usage, and a terminals-only layout. |
| `layouts/agent-usage.json` | Layout that shows the Agent Usage panel. |
| `layouts/win98.json` | Windows 98 style layout (with the `win98` mod and `themes/win98.json`). |
| `mods/t3u-*` | My `t3u` mods: spaces, agents, tabs, chrome/status bar, files, inbox, menus, pane, picker, actions, home. Modified copies of the `t3-*` mods from herdr-t3. |
| `mods/t3-*` | Upstream herdr-t3 mods, as I use them. |
| `mods/agent-usage`, `agent-usage-tabs`, `claude-usage` | Agent Usage panel (Claude and Codex plan usage bars) and its tabs. |
| `mods/git-diff`, `git-panel`, `file-editor`, `files`, `changes`, `commit-panel`, `commit-menu`, `review`, `pulls-review`, `worktree` | Git, review and file panels. |
| `mods/run-panel`, `terminals-bar`, `terminals-pane`, `pane`, `peek` | Run configs panel, terminal bar and pane helpers. |
| `mods/win98` | The Windows 98 desktop/taskbar/window mod, with its bundled fonts (see `mods/win98/fonts/LICENSE-*`). |
| `mods/database`, `machine-add`, `spaces`, `tabs`, `menu`, `new-menu`, `picker`, `prompt`, `confirm`, `toast`, `help`, `agents`, `side-nav`, `workspace-*`, `editor-links` | Smaller panels and dialogs that the layouts use. |
| `themes/` | Themes (`atom-one-dark.json`, `win98.json`). |
| `config/keys.json` | My key bindings. |
| `config/settings.json` | App settings (font size, appearance, sounds). |
| `config/agent-usage.config.toml` | Agent Usage config (`~/.config/agent-usage/config.toml`). Add your Claude/Codex profiles here. |
| `config/agent-usage.local.example.json` | Machine-specific paths for the Agent Usage mod. The installer fills in your home folder. |
| `config/run-configs.example.json` | Example Run panel configs. The installer copies it to `run-configs.json` if you have none. |

Upstream plugins I built on, and what I changed, are listed in [THIRD_PARTY.md](THIRD_PARTY.md).

## Install

```sh
git clone https://github.com/Jung-HyeonSu/herdr-customizations.git
cd herdr-customizations
node install.mjs
```

The installer copies `layouts/`, `mods/`, `themes/`, `keys.json` and `settings.json` into `~/.config/herdr-app`.
Before it replaces anything, it moves the old files to `~/.config/herdr-app/backups/<timestamp>/`, so nothing is lost.
Herdr reloads mods in place.

Files that are specific to one machine (`mods/agent-usage/local.json`, `run-configs.json`, `~/.config/agent-usage/config.toml`)
are created only when they are missing. A second run never overwrites them.

### Requirements

- Herdr (the app and the `herdr-app` CLI).
- For the Agent Usage panel: the `usagebar` CLI from [senna-lang/herdr-agent-usage](https://github.com/senna-lang/herdr-agent-usage).
  The installer expects it at `~/.local/bin/usagebar`. Edit `mods/agent-usage/local.json` if it lives elsewhere.
- Claude Code and/or Codex, if you want their usage bars.
- The upstream plugins in [THIRD_PARTY.md](THIRD_PARTY.md), if a layout you pick uses them.

## Notes

- Layouts and mods are plain JSON and JavaScript. Read them before you install.
- The `t3u` mods rely on the `t3` mods they were copied from. Keep both if you use the `t3u` layouts.
