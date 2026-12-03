# Upstream sources

Some mods here started as copies of plugins from other authors. I changed them. The upstream repos and licenses:

| Mods here | Upstream | License | Notes |
|---|---|---|---|
| `t3-*` | [JinJieBeWater/herdr-t3](https://github.com/JinJieBeWater/herdr-t3) | Apache-2.0 | Mostly unchanged. Layout `herdr-t3.json` is modified. |
| `t3u-*` | Derived from `t3-*` above | Apache-2.0 (inherited) | My modified variant, used in `herdr-t3u.json`. |
| `agent-usage`, `agent-usage-tabs` | [senna-lang/herdr-agent-usage](https://github.com/senna-lang/herdr-agent-usage) (`app/mods`), and [stefanoginella/herdr-powertools](https://github.com/stefanoginella/herdr-powertools) (`packages/agent-usage`) | see upstream | Modified. The `usagebar` CLI comes from senna-lang. |
| `git-diff`, `git-panel`, `file-editor` | [stefanoginella/herdr-powertools](https://github.com/stefanoginella/herdr-powertools) (`packages/`) | see upstream | Modified. |

The other mods (for example `review`, `pulls-review`, `claude-usage`, `win98`, `database`, `worktree`) did not match any of the repos above.
Each upstream license applies to the files derived from it. Check the upstream repo before you reuse them.

Fonts in `mods/win98/fonts/` carry their own licenses (`LICENSE-MSSansSerif.txt`, `LICENSE-PxPlus.txt`).
