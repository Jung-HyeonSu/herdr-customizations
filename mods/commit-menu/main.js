// The Commit panel's right-click menu on a file or a folder: Rollback (throw its changes away) and
// Delete (remove the files from disk). Opened as a popup by commit-panel with props
// { menu: { root, label, files: [{ path, untracked, added }] } }; `added` is a file staged as new
// (not in HEAD yet). A choice takes a second press to confirm, as the panel's toolbar Rollback does.
// Esc closes. The git and rm commands run here, in the repository; the panel refreshes on its own.

import { View, div } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { closeOverlay, exec, notify, props, theme } from "herdr";

const ROW = 30;

const git = (root, args) => exec("git", args, { cwd: root });
const failure = (r) => (r?.stderr || r?.stdout || "git failed").trim().split("\n").slice(-3).join(" ");

// Same as the panel's toolbar Rollback: tracked files back to HEAD (index and worktree), files
// added to the index are removed from it, untracked files are cleaned.
async function rollback(root, files) {
  const pick = (test) => files.filter(test).map((f) => f.path);
  const tracked = pick((f) => !f.untracked && !f.added);
  const added = pick((f) => f.added);
  const untracked = pick((f) => f.untracked);
  if (tracked.length) {
    const r = await git(root, ["restore", "--source=HEAD", "--staged", "--worktree", "--", ...tracked]);
    if (r.code !== 0) return r;
  }
  if (added.length) {
    const r = await git(root, ["rm", "-q", "-f", "--", ...added]);
    if (r.code !== 0) return r;
  }
  if (untracked.length) return git(root, ["clean", "-f", "--", ...untracked]);
  return { code: 0 };
}

// Deletes the files from the worktree. A tracked file then shows as an unstaged deletion (nothing is
// staged for you); a file added to the index is removed from it too.
async function remove(root, files) {
  const added = files.filter((f) => f.added).map((f) => f.path);
  const others = files.filter((f) => !f.added).map((f) => f.path);
  if (others.length) {
    const r = await exec("rm", ["-f", "--", ...others], { cwd: root });
    if (r.code !== 0) return r;
  }
  if (added.length) return git(root, ["rm", "-q", "-f", "--ignore-unmatch", "--", ...added]);
  return { code: 0 };
}

const WORK = { rollback, delete: remove };
const plural = (n, one, many) => (n === 1 ? one : `${n} ${many}`);

export default class CommitMenu extends View {
  init(_args, cx) {
    this.given = props() ?? {}; // read here only: later it can be another turn's
    this.armed = null;
    this.busy = false;
  }

  choose(action, cx) {
    if (this.busy) return;
    if (this.armed !== action) {
      this.armed = action;
      cx.notify();
      return;
    }
    this.busy = true;
    const { root, files = [] } = this.given.menu ?? {};
    cx.spawn(async (cx) => {
      try {
        const r = await WORK[action](root, files);
        if (r.code !== 0) notify({ title: "Commit", body: failure(r), level: "error" });
      } catch (e) {
        notify({ title: "Commit", body: String(e?.message ?? e), level: "error" });
      } finally {
        // Closed only once the command has run: an exec left behind when a popup closes can be dropped.
        closeOverlay(this.given.overlay);
      }
    });
    cx.notify();
  }

  render(cx) {
    const t = theme();
    const m = this.given.menu ?? {};
    const n = (m.files ?? []).length;
    const items = [
      { id: "rollback", label: `Rollback ${n === 1 ? "changes" : `${n} files`}` },
      { id: "delete", label: `Delete ${plural(n, "file", "files")}` },
    ];
    const row = (item) => {
      const armed = this.armed === item.id;
      return h_flex()
        .id(`cm-${item.id}`)
        .h(ROW)
        .px(8)
        .rounded(7)
        .items_center()
        .cursor_pointer()
        .hover((s) => s.bg(t.hover))
        .on_click((_e, cx) => this.choose(item.id, cx))
        .child(div().flex_1().min_w(0).truncate()
          .text_color(item.id === "delete" || armed ? t.ansi1 : t.foreground)
          .child(armed ? `Confirm ${item.id === "delete" ? "delete" : "rollback"}` : item.label));
    };
    return v_flex()
      .id("commit-menu")
      .w_full()
      .p(5)
      .bg(t.popover)
      .text_size(12.8)
      .text_color(t.foreground)
      .child(div().px(8).pt(3).pb(4).text_size(11).text_color(t.dim).truncate().child(m.label ?? ""))
      .child(div().mx(7).my(4).h(1).bg(t.border))
      .children(items.map(row));
  }
}
