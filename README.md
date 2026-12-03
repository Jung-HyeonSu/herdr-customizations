# herdr customizations

My personal [Herdr](https://herdr.dev) setup, shared so others can copy it: the layouts (window arrangements),
the custom panels ("mods") in them, key bindings, theme, and the Agent Usage panel config.

## Screenshots

**Whole window** (the layout: sidebar with spaces and Agent Usage, terminal in the middle, Changes panel on the right with Changes, Run, Files and Databases in the top bar; made-up demo data)

![Whole window](docs/screenshots/overview-v2.png)

**Agent Usage** (my own Herdr: Claude and Codex plan usage bars, compact view with refresh in the header; hover a bar for its reset time)

![Agent Usage](docs/screenshots/agent-usage-v2.png)

The Changes, Run and Databases screenshots use made-up data: a demo repo (`shop-web`), demo run configs, and a local demo MySQL database.

**Changes** (commit, shelf and stash for the changed files)

![Changes](docs/screenshots/changes-v2.png)

**Run** (run configs with Run and Debug, and the + Add button)

![Run](docs/screenshots/run-v2.png)

**Databases** (connection list)

![Databases](docs/screenshots/databases-v2.png)

## What is in here

| Path | What it is |
|---|---|
| `layouts/jhs-panels.json` | The layout I use: Tokyo Night Glass sidebar and tab bar, with the Changes, Git, Run, Files and Databases panel on the right and the Agent Usage panel in the sidebar. |
| `layouts/tokyo-glass.*` | Upstream Tokyo Night Glass layout (from herdr-tokyo-flow), unmodified. |
| `mods/jhs-sidebar`, `jhs-queue`, `jhs-next-step` | Tokyo Night Glass sidebar, agent queue and next-step status. |
| `mods/jhs-repo-popup` | Git and review popups (lazygit, `cmd-g`). |
| `mods/jhs-git` | The Git panel page: branch, changed files, recent commits, branches and stash. |
| `mods/jhs-tabs` | Copy of Herdr's tab bar, with the new-tab `+` moved to the right panel. |
| `mods/jhs-tabs` | Copy of Herdr's built-in tab bar mod, with the new-tab `+` moved and removed from the left. |
| `mods/t3u-chrome-db`, `t3u-files`, `t3u-chrome`, `t3u-picker`, `t3-picker` | Panel head (page tabs, `+` menu), the Files page, the chrome and pickers. Modified copies of the herdr-t3 mods. |
| `mods/agent-usage` | Agent Usage panel (Claude and Codex plan usage bars). Compact view only, Korean text, refresh icon in the header, and a hover tooltip with each bar's reset time. |
| `mods/git-diff`, `file-editor`, `commit-panel`, `side-nav` | Changes page: diff, file editor, commit box and side navigation. |
| `mods/run-panel`, `pane` | Run configs panel and pane helpers. |
| `mods/database`, `workspace-chrome`, `picker` | Databases panel, workspace chrome, and the picker bound to `cmd-p`. |
| `themes/` | Themes (`atom-one-dark.json`). |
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
- The `t3u-*` mods are standalone: they only import their own files and don't call any `t3-*` mod. `cloned_from` in each `mod.json` only records where a mod was copied from.
