// Git as a panel page: the focused pane's repository (or the space's folder) shown as its branch, working-tree
// changes, recent commits, branches and stashes. Read-only; refreshes every few seconds and on Refresh.
// For operations (stage, commit, rebase...) use the lazygit popup (cmd-g).
import { View, div } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { exec, focused, panes, spaces, theme } from "herdr";

const gitOut = (cwd, args) => exec("git", args, { cwd }).then((r) => (r?.code === 0 ? r.stdout : null)).catch(() => null);

async function repoRoot(dir) {
  if (!dir) return null;
  const out = await gitOut(dir, ["rev-parse", "--show-toplevel"]);
  return out ? out.trim() : null;
}

// The focused pane's repository first, else the space's folder.
async function target() {
  const f = focused(), space = spaces().find((s) => s.active);
  const cwd = panes().find((p) => p.pane === f?.pane)?.cwd ?? f?.cwd;
  return (await repoRoot(cwd)) ?? (await repoRoot(space?.folder));
}

const lines = (out) => (out ?? "").split("\n").filter((l) => l.length);

export default class GitPanel extends View {
  init(_args, cx) {
    this.data = null;
    this.error = null;
    this.signature = "";
    cx.spawn(async (cx) => { await this.refresh(cx); });
    cx.timer.every(4000, async (cx) => { await this.refresh(cx); });
  }

  async refresh(cx) {
    const root = await target();
    if (!root) {
      this.data = null;
      this.error = "No repository in the focused pane's folder.";
    } else {
      const [branch, status, log, branches, stash] = await Promise.all([
        gitOut(root, ["branch", "--show-current"]),
        gitOut(root, ["status", "--porcelain=v1"]),
        gitOut(root, ["log", "-n", "30", "--pretty=format:%h%x09%s%x09%cr"]),
        gitOut(root, ["branch", "--format=%(HEAD)%09%(refname:short)"]),
        gitOut(root, ["stash", "list"]),
      ]);
      this.error = null;
      this.data = {
        root,
        branch: (branch ?? "").trim(),
        status: lines(status).map((l) => ({ code: l.slice(0, 2).trim() || "?", path: l.slice(3) })),
        log: lines(log).map((l) => { const [hash, subject, when] = l.split("\t"); return { hash, subject, when }; }),
        branches: lines(branches).map((l) => { const [head, name] = l.split("\t"); return { name, current: head === "*" }; }),
        stash: lines(stash).length,
      };
    }
    const sig = JSON.stringify([this.data, this.error]);
    if (sig !== this.signature) { this.signature = sig; cx.notify(); }
  }

  render(cx) {
    const t = theme();
    const d = this.data;
    const section = (title, rows) => v_flex().px(10).pt(8).gap(3).flex_none().children([
      div().text_size(10.5).text_color(t.dim).child(title),
      ...rows,
    ]);
    const empty = (text) => div().text_size(11.5).text_color(t.dim).child(text);
    return v_flex().size_full().bg(t.background).text_color(t.foreground).text_size(12.5).children([
      h_flex().h(30).px(10).gap(8).items_center().border_b_1().border_color(t.border).children([
        div().flex_1().min_w(0).truncate().child(d ? `${d.branch || "detached HEAD"} · ${d.root.split("/").pop()}` : "Git"),
        div().id("git-refresh").px(6).py(2).rounded(4).text_color(t.accent).hover((s) => s.bg(t.hover))
          .on_click((_e, cx) => this.refresh(cx)).child("Refresh"),
      ]),
      this.error || !d
        ? div().px(10).py(8).text_color(t.dim).child(this.error ?? "Loading…")
        : v_flex().flex_1().min_h(0).overflow_y_scrollbar().children([
            section(`Changes (${d.status.length})`, d.status.length
              ? d.status.map((s, i) => h_flex().id(`git-file-${i}`).gap(8).items_center().children([
                  div().w(18).text_color(t.accent).child(s.code),
                  div().flex_1().min_w(0).truncate().child(s.path),
                ]))
              : [empty("Working tree clean")]),
            section("Recent commits", d.log.length
              ? d.log.map((c, i) => h_flex().id(`git-commit-${i}`).gap(8).items_center().children([
                  div().text_size(11).text_color(t.accent).child(c.hash),
                  div().flex_1().min_w(0).truncate().child(c.subject),
                  div().text_size(11).text_color(t.dim).child(c.when),
                ]))
              : [empty("No commits")]),
            section("Branches", d.branches.map((b, i) => div().id(`git-branch-${i}`)
              .text_color(b.current ? t.accent : t.foreground).truncate().child(`${b.current ? "● " : "   "}${b.name}`))),
            section("Stash", [empty(d.stash ? `${d.stash} ${d.stash === 1 ? "entry" : "entries"}` : "Empty")]),
          ]),
    ].filter(Boolean));
  }
}
