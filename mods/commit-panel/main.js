// The Commit tool window (IntelliJ's Commit panel) in Herdr's right panel: a Changes tree with a
// checkbox per file or folder (checked = staged, so it's what the next commit takes), a click that
// shows the file's diff, and a button that opens it in the editor. Shelve (stash with a name),
// Stash, Amend, recent messages, Commit and Commit and Push. Git runs in the repository the
// focused terminal is in; the panel keeps that repository while its own pane has the keyboard.
//
// Reads never write under .git (--no-optional-locks), so the folder watch doesn't re-trigger.
// Writes only happen from a button press, and rollback needs a second press to confirm.
// Right-click a file or a folder: Rollback or Delete (the commit-menu mod).

import { View, div } from "gpui-kit";
import { v_flex, h_flex, TextareaState, Textarea } from "gpui-base";
import { exec, focused, panes, spaces, theme, watchFolder, setShared, run, notify, layout, props, openOverlay } from "herdr";

// The right-click menu on a file or a folder (commit-menu mod): Rollback and Delete.
const MENU = "commit-menu";

const READ = ["--no-optional-locks", "-c", "core.fsmonitor=false"];
const DIFF = "git-diff", EDITOR = "file-editor";
// The companion mods that show as a page of the side panel, by the layout child that holds them.
const SIDE_PAGES = { [DIFF]: "diff", [EDITOR]: "editor" };
const SIDE_STACK = "changes-stack";
const SHELF_PREFIX = "shelf: ";
const RECENT = 12;

// `git status --porcelain=v1 -z --no-renames`: records "XY path", NUL-separated. X is the index
// (staged) column, Y the worktree column; "??" is untracked.
export function parseStatus(text) {
  return text.split("\0").filter((r) => r.length > 3).map((r) => {
    const x = r[0], y = r[1], path = r.slice(3);
    const untracked = x === "?" && y === "?";
    return { path, x, y, untracked, staged: !untracked && x !== " ", conflict: x === "U" || y === "U" };
  });
}

// `git stash list`: [{ ref, time, subject }], newest first.
export function parseStashes(text) {
  return text.split("\x1e").map((r) => r.replace(/^\n/, "")).filter(Boolean).map((r) => {
    const [ref, time, subject] = r.split("\x1f");
    return { ref, time: Number(time) || 0, subject: subject ?? "" };
  });
}

// The letter a file shows: its worktree change, else its staged one.
const letter = (f) => f.untracked ? "U" : f.y !== " " ? f.y : f.x;

// A folder tree of the changed files, flattened into the rows the list draws. A collapsed folder
// keeps its row and drops its children.
function treeRows(files, collapsed) {
  const root = { dirs: new Map(), files: [] };
  for (const f of files) {
    const parts = f.path.split("/");
    let node = root, dir = "";
    for (const part of parts.slice(0, -1)) {
      dir = dir ? `${dir}/${part}` : part;
      if (!node.dirs.has(part)) node.dirs.set(part, { name: part, path: dir, dirs: new Map(), files: [] });
      node = node.dirs.get(part);
    }
    node.files.push({ ...f, name: parts.at(-1) });
  }
  const rows = [];
  const walk = (node, depth) => {
    for (const d of [...node.dirs.values()].sort(byName)) {
      rows.push({ kind: "dir", depth, dir: d, files: allFiles(d) });
      if (!collapsed.has(d.path)) walk(d, depth + 1);
    }
    for (const f of [...node.files].sort(byName)) rows.push({ kind: "file", depth, file: f });
  };
  walk(root, 0);
  return rows;
}
const byName = (a, b) => a.name.localeCompare(b.name);
function allFiles(node) {
  return [...node.files, ...[...node.dirs.values()].flatMap(allFiles)];
}

// The check state of a set of files: all staged, some, or none.
const checkState = (files) => {
  const staged = files.filter((f) => f.staged).length;
  return staged === 0 ? "off" : staged === files.length ? "on" : "partial";
};

const git = (cwd, args) => exec("git", [...READ, ...args], { cwd });
const failure = (r) => (r?.stderr || r?.stdout || "git failed").trim().split("\n").slice(-3).join(" ");

export default class CommitPanel extends View {
  init(_args, cx) {
    // part: "list" (tabs, toolbar, changes), "box" (the commit message, always under the page) or whole.
    this.part = props()?.part ?? "whole";
    this.root = null;
    this.files = [];
    this.stashes = [];
    this.selected = new Set();
    this.collapsed = new Set();
    this.view = "commit"; // "commit", "shelf" or "stash"
    this.preview = true;  // a click shows the file's diff; off, it only selects
    this.amend = false;
    this.showRecent = false;
    this.recent = [];
    this.armed = null;    // a confirmation waiting for its second press
    this.error = null;
    this.busy = false;

    this.input = TextareaState.new({ placeholder: "Commit message" });
    this.input.set_auto_grow(1, 9);
    this.input.on("change", (_e, cx) => { this.armed = null; cx.notify(); });
    this.input.on("submit", (e, cx) => { if (e?.secondary) this.commit(cx, false); });

    cx.spawn(async (cx) => {
      await this.resolveRoot();
      await this.refresh();
      cx.notify();
      this.watch(cx);
    });
    cx.timer.every(4000, (cx) => this.resolveAndRefresh(cx));
  }

  // The folders of the terminals in the named space, from herdr-core's list ("where" is "<space> / <tab>").
  // Herdr's own space folder can be wrong, the terminals' folders are where the work really runs.
  async spaceTerminalFolders(spaceName) {
    if (!spaceName) return [];
    const r = await exec("sh", ["-lc", "hc ls --json"]).catch(() => null);
    if (r?.code !== 0) return [];
    try {
      return JSON.parse(r.stdout).terminals
        .filter((t) => t.where?.startsWith(`${spaceName} /`) && t.cwd)
        .map((t) => t.cwd);
    } catch {
      return [];
    }
  }

  // The changes shown are always the active space's: only its tabs' terminals are candidates, so a
  // terminal focused in another space (or a tab followed before a space switch) never picks the repository.
  async resolveRoot() {
    const space = spaces().find((s) => s.active) ?? null;
    const spaceTabs = new Set((space?.tabs ?? []).map((t) => t.id));
    const inSpace = (tab) => !!tab && spaceTabs.has(tab);
    const f = focused();
    const focusedPane = f?.pane ? panes().find((p) => p.pane === f.pane && inSpace(p.tab)) : null;
    // The tab the panel follows: the focused terminal's when it is in this space, else the space's shown tab,
    // else the last one it followed in this space (the panel's own focus has no tab of its own).
    const tab = focusedPane?.tab ?? (inSpace(f?.tab) ? f.tab : null) ?? space?.tabs?.find((t) => t.active)?.id
      ?? (inSpace(this.tab) ? this.tab : null);
    this.tab = tab ?? null;
    // Candidates, all in this space: the focused terminal, the tab's other terminals, the space's other tabs'
    // terminals, the terminals herdr-core lists under the space's name, then the space's folder (last: herdr
    // can list another space's folder for it). A terminal that isn't in a repository (a shell in ~) is skipped.
    const terminalsIn = (pred) => panes().filter((p) => pred(p.tab) && p.cwd && !p.mod).map((p) => p.cwd);
    const tabFolders = terminalsIn((t) => t === tab);
    const otherTabFolders = terminalsIn((t) => t !== tab && inSpace(t));
    const spaceFolders = await this.spaceTerminalFolders(space?.name);
    const folders = [...new Set([focusedPane?.cwd, ...tabFolders, ...otherTabFolders, ...spaceFolders, space?.folder].filter(Boolean))];
    for (const cwd of folders) {
      const top = await exec("git", [...READ, "rev-parse", "--show-toplevel"], { cwd }).catch(() => null);
      if (top?.code === 0) { this.root = top.stdout.trim(); this.error = null; return; }
    }
    // No repository in this space: show none, never the previous space's.
    this.root = null;
    this.error = "Open a terminal in a Git repository";
  }

  async resolveAndRefresh(cx) {
    await this.resolveRoot();
    await this.refresh();
    cx.notify();
  }

  // Redraws when the repository's files change.
  watch(cx) {
    cx.spawn(async (cx) => {
      for (;;) {
        if (!this.root) { await cx.sleep(2000); continue; }
        await watchFolder(this.root).catch(() => cx.sleep(2000));
        await this.refresh();
        cx.notify();
      }
    });
  }

  async refresh() {
    if (!this.root) { this.files = []; this.stashes = []; return; }
    const st = await git(this.root, ["status", "--porcelain=v1", "-z", "--no-renames", "--untracked-files=all"]).catch(() => null);
    if (!st || st.code !== 0) { this.error = failure(st); this.files = []; return; }
    this.error = null;
    this.files = parseStatus(st.stdout);
    const live = new Set(this.files.map((f) => f.path));
    for (const p of [...this.selected]) if (!live.has(p)) this.selected.delete(p);
    const stashes = await git(this.root, ["stash", "list", "--format=%gd%x1f%ct%x1f%gs%x1e"]).catch(() => null);
    this.stashes = stashes?.code === 0 ? parseStashes(stashes.stdout) : [];
  }

  // Runs one write, reports a failure, then reads the repository again.
  act(cx, work) {
    if (this.busy || !this.root) return;
    this.busy = true;
    cx.spawn(async (cx) => {
      try {
        const r = await work();
        if (r && r.code !== 0) notify({ title: "Git", body: failure(r), level: "error" });
      } catch (e) {
        notify({ title: "Git", body: String(e), level: "error" });
      } finally {
        this.busy = false;
        await this.refresh();
        cx.notify();
      }
    });
  }

  // git fetch --all / git pull on the repository shown; never waits for credentials, reports the outcome.
  sync(cx, kind, args) {
    if (this.syncing || this.busy || !this.root) return;
    const root = this.root, name = root.split("/").pop(), label = kind === "fetch" ? "git fetch --all" : "git pull";
    this.syncing = kind;
    cx.spawn(async (cx) => {
      try {
        const r = await exec("env", ["GIT_TERMINAL_PROMPT=0", "git", ...args], { cwd: root });
        const out = ((r.stderr || "") + (r.stdout || "")).trim().split("\n").slice(-6).join("\n");
        if (r.code === 0) notify({ title: `${label} 완료 · ${name}`, body: out || undefined, level: "info" });
        else notify({ title: `${label} 실패 · ${name}`, body: out || `exit ${r.code}`, level: "error" });
      } catch (e) {
        notify({ title: `${label} 실패 · ${name}`, body: String(e?.message ?? e), level: "error" });
      } finally {
        this.syncing = null;
        await this.refresh();
        cx.notify();
      }
    });
    cx.notify();
  }

  // Include a file in the next commit (git add), or take it out (git reset keeps its worktree changes).
  setStaged(paths, on, cx) {
    this.act(cx, () => on ? git(this.root, ["add", "--", ...paths]) : git(this.root, ["reset", "-q", "--", ...paths]));
  }

  // The checked state of a folder: every file under it, staged or not.
  toggleFolder(files, cx) {
    const on = checkState(files) !== "on";
    this.setStaged(files.map((f) => f.path), on, cx);
    cx.notify();
  }

  // Rollback: throw away the selected files' changes. A second press confirms it.
  rollback(cx) {
    const sel = this.files.filter((f) => this.selected.has(f.path));
    if (!sel.length) return;
    if (this.armed !== "rollback") { this.armed = "rollback"; cx.notify(); return; }
    this.armed = null;
    const untracked = sel.filter((f) => f.untracked).map((f) => f.path);
    const added = sel.filter((f) => !f.untracked && f.x === "A").map((f) => f.path);
    const tracked = sel.filter((f) => !f.untracked && f.x !== "A").map((f) => f.path);
    this.act(cx, async () => {
      if (tracked.length) { const r = await git(this.root, ["restore", "--source=HEAD", "--staged", "--worktree", "--", ...tracked]); if (r.code !== 0) return r; }
      if (added.length) { const r = await git(this.root, ["rm", "-q", "-f", "--", ...added]); if (r.code !== 0) return r; }
      if (untracked.length) return git(this.root, ["clean", "-f", "--", ...untracked]);
      return { code: 0 };
    });
    cx.notify();
  }

  // Right-click on a file or a folder: the menu acts on what the row holds (a folder's files), not on the selection.
  contextMenu(files, label) {
    if (!this.root || !files.length) return;
    const menu = {
      root: this.root,
      label,
      files: files.map((f) => ({ path: f.path, untracked: f.untracked, added: !f.untracked && f.x === "A" })),
    };
    openOverlay({ mod: MENU, kind: "popup", width: 230, height: 104, props: { menu } });
  }

  // Shelve: save the selected changes in a named stash and take them out of the worktree.
  shelve(cx) {
    const paths = [...this.selected];
    if (!paths.length) return;
    const name = `${SHELF_PREFIX}${new Date().toLocaleString()}`;
    this.act(cx, () => git(this.root, ["stash", "push", "-u", "-m", name, "--", ...paths]));
    cx.notify();
  }

  // Shows a file's diff in the git-diff pane beside the terminals, or only selects it when the preview is off.
  select(file, cx) {
    this.selected = new Set([file.path]);
    if (this.preview) this.pane(DIFF, { root: this.root, source: { kind: "work" }, path: file.path, group: file.staged ? "staged" : "unstaged" });
    cx.notify();
  }

  // Opens a file in the editor, where it can be changed.
  edit(file) {
    this.pane(EDITOR, { path: `${this.root}/${file.path}` });
  }

  // A pane for `mod` beside the terminals of the focused tab, asked for through its shared request.
  // Opens a companion mod (the diff or the editor) for a file. An open one is focused; otherwise a new one
  // is split beside this panel, never beside a terminal, so the request never starts a shell.
  pane(mod, ask) {
    const tab = this.tab ?? focused()?.tab;
    if (!tab || !this.root) return;
    const here = panes().filter((p) => p.tab === tab);
    const there = here.find((p) => p.mod === mod);
    const me = here.find((p) => p.mod === "commit-panel");
    setShared(`${mod}.open`, { tab, on: null, at: Date.now(), ...ask });
    // The diff and the editor are pages of this side panel (the layout's "diff" and "editor" children), not split panes.
    if (mod in SIDE_PAGES) { run("layout.select", { stack: SIDE_STACK, child: SIDE_PAGES[mod] }); return; }
    if (there) run("pane.focus", { pane: there.pane });
    else if (me) run("pane.split", { pane: me.pane, direction: "left", mod, props: { tab } });
    else this.error = `Cannot find this panel's pane to open ${mod} beside`;
  }

  // Amend: the message box starts from the last commit's message.
  toggleAmend(cx) {
    this.amend = !this.amend;
    if (this.amend && !this.input.value().trim()) {
      git(this.root, ["log", "-1", "--format=%B"]).then((r) => {
        if (r.code === 0 && this.amend) this.input.set_value(r.stdout.trimEnd());
      });
    }
    cx.notify();
  }

  toggleRecent(cx) {
    this.showRecent = !this.showRecent;
    if (this.showRecent) {
      git(this.root, ["log", `-n${RECENT}`, "--format=%s"]).then((r) => {
        this.recent = r.code === 0 ? r.stdout.split("\n").filter(Boolean) : [];
        cx.notify();
      });
    }
    cx.notify();
  }

  // Commit what's staged (or, amending, the last commit with a new message), then push when asked.
  commit(cx, andPush) {
    const message = this.input.value().trim();
    const staged = this.files.some((f) => f.staged);
    if (!this.amend && (!staged || !message)) return;
    this.act(cx, async () => {
      const args = this.amend
        ? ["commit", "--amend", ...(message ? ["-m", message] : ["--no-edit"])]
        : ["commit", "-m", message];
      const r = await git(this.root, args);
      if (r.code !== 0) return r;
      this.input.set_value("");
      this.amend = false;
      this.showRecent = false;
      if (!andPush) return r;
      let p = await git(this.root, ["push"]);
      if (p.code !== 0 && /upstream|set-upstream/.test(p.stderr)) p = await git(this.root, ["push", "-u", "origin", "HEAD"]);
      if (p.code === 0) notify({ title: "Git", body: "Committed and pushed", level: "info" });
      return p;
    });
    cx.notify();
  }

  // Stash and shelf entries: apply, pop or drop one.
  stashAction(entry, verb, cx) {
    this.act(cx, () => git(this.root, ["stash", verb, entry.ref]));
    cx.notify();
  }

  render(cx) {
    const t = theme();
    const staged = this.files.filter((f) => f.staged).length;
    const error = this.error ? div().px(10).py(4).text_color(t.blocked).child(this.error) : null;
    // The message box alone, under the side panel's page.
    if (this.part === "box") {
      return v_flex().size_full().bg(t.background).text_color(t.foreground).text_size(12.5).children([error, this.commitBox(t, staged, cx)].filter(Boolean));
    }
    const list = [this.tabs(t, cx), this.toolbar(t, cx), error, this.view === "commit" ? this.changes(t, cx) : this.stashList(t, cx)];
    if (this.part === "list") return v_flex().size_full().bg(t.background).text_color(t.foreground).text_size(12.5).children(list.filter(Boolean));
    return v_flex().size_full().bg(t.background).text_color(t.foreground).text_size(12.5).children([
      ...list,
      this.view === "commit" ? this.commitBox(t, staged, cx) : null,
    ].filter(Boolean));
  }

  tabs(t, cx) {
    const tab = (id, label) => div().id(`tab-${id}`).px(10).py(6).rounded(6)
      .text_color(this.view === id ? t.foreground : t.muted)
      .bg(this.view === id ? t.selected : t.background)
      .hover((s) => s.bg(t.hover))
      .on_click((_e, cx) => { this.view = id; cx.notify(); })
      .child(label);
    return h_flex().h(34).px(6).gap(4).items_center().border_1().border_color(t.border).children([
      tab("commit", "Commit"), tab("shelf", "Shelf"), tab("stash", "Stash"),
    ]);
  }

  // The toolbar's buttons: refresh, rollback, shelve, the diff preview, expand and collapse.
  toolbar(t, cx) {
    const sel = this.files.some((f) => this.selected.has(f.path));
    const button = (id, glyph, title, on, enabled = true, width = 26) => div().id(`tb-${id}`).w(width).h(24).rounded(5)
      .flex().items_center().justify_center()
      .text_color(enabled ? (on ? t.accent : t.foreground) : t.dim)
      .bg(on ? t.selected : t.background)
      .when(enabled, (el) => el.hover((s) => s.bg(t.hover)).on_click((_e, cx) => this.toolbarAction(id, cx)))
      .child(title ? div().text_size(11).child(title) : glyph);
    return h_flex().h(30).px(8).gap(4).items_center().border_1().border_color(t.border).children([
      button("refresh", "↻", null, false),
      button("rollback", "↶", this.armed === "rollback" ? "Confirm" : null, false, sel),
      button("shelve", "⤓", null, false, sel),
      button("preview", "◉", null, this.preview),
      button("expand", "⌄", null, false),
      button("collapse", "⌃", null, false),
      div().flex_1(),
      button("fetch", null, this.syncing === "fetch" ? "Fetch…" : "Fetch", false, !this.syncing && Boolean(this.root), 52),
      button("pull", null, this.syncing === "pull" ? "Pull…" : "Pull", false, !this.syncing && Boolean(this.root), 44),
    ]);
  }

  toolbarAction(id, cx) {
    if (id === "refresh") this.act(cx, async () => ({ code: 0 }));
    else if (id === "fetch") this.sync(cx, "fetch", ["fetch", "--all", "--prune"]);
    else if (id === "pull") this.sync(cx, "pull", ["pull"]);
    else if (id === "rollback") this.rollback(cx);
    else if (id === "shelve") this.shelve(cx);
    else if (id === "preview") this.preview = !this.preview;
    else if (id === "expand") this.collapsed.clear();
    else if (id === "collapse") for (const row of treeRows(this.files, new Set())) if (row.kind === "dir") this.collapsed.add(row.dir.path);
    cx.notify();
  }

  // The Changes list: a folder tree with a checkbox per file and folder.
  changes(t, cx) {
    if (!this.files.length) return div().flex_1().p(12).text_color(t.dim).child(this.root ? "No changes" : "Open a terminal in a Git repository");
    const rows = treeRows(this.files, this.collapsed).map((row) => row.kind === "dir" ? this.dirRow(row, t, cx) : this.fileRow(row, t, cx));
    return v_flex().flex_1().min_h(0).overflow_y_scrollbar().children([
      h_flex().h(26).px(10).items_center().text_color(t.dim).child(`Changes  ${this.files.length} files`),
      ...rows,
    ]);
  }

  // The check box: a click changes what the commit takes, not the row's selection.
  checkbox(state, t, onToggle) {
    return div().w(14).h(14).rounded(3).border_1().border_color(state === "off" ? t.input : t.accent)
      .bg(state === "off" ? t.background : t.accent).flex().items_center().justify_center()
      .text_size(10).text_color(t.accent_foreground ?? t.background)
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => onToggle(cx))
      .child(state === "on" ? "✓" : state === "partial" ? "–" : "");
  }

  dirRow(row, t, cx) {
    const collapsed = this.collapsed.has(row.dir.path);
    const state = checkState(row.files);
    return h_flex().id(`d-${row.dir.path}`).h(24).pl(10 + row.depth * 14).pr(10).gap(6).items_center()
      .hover((s) => s.bg(t.hover))
      .on_mouse_down("right", (_e, cx) => this.contextMenu(row.files, row.dir.name))
      .on_click((_e, cx) => { if (collapsed) this.collapsed.delete(row.dir.path); else this.collapsed.add(row.dir.path); cx.notify(); })
      .children([
        div().w(10).text_color(t.dim).child(collapsed ? "▸" : "▾"),
        this.checkbox(state, t, (cx) => this.toggleFolder(row.files, cx)),
        div().text_color(t.muted).child(row.dir.name),
      ]);
  }

  fileRow(row, t, cx) {
    const f = row.file, on = this.selected.has(f.path);
    const color = f.conflict ? t.blocked : f.untracked ? t.ansi2 : letter(f) === "D" ? t.ansi1 : letter(f) === "M" ? t.ansi3 : t.ansi2;
    return h_flex().id(`f-${f.path}`).h(24).pl(10 + row.depth * 14 + 16).pr(10).gap(6).items_center()
      .bg(on ? t.selected : t.background).hover((s) => s.bg(on ? t.selected : t.hover))
      .on_click((_e, cx) => this.select(f, cx))
      .on_mouse_down("right", (_e, cx) => this.contextMenu([f], f.name))
      .children([
        this.checkbox(f.staged ? "on" : "off", t, (cx) => { this.setStaged([f.path], !f.staged, cx); cx.notify(); }),
        div().w(12).text_size(11).text_color(color).child(letter(f)),
        div().flex_1().min_w(0).truncate().child(f.name),
        div().id(`e-${f.path}`).px(4).text_size(11).text_color(t.dim)
          .hover((s) => s.text_color(t.foreground))
          .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
          .on_click((_e, cx) => this.edit(f))
          .child("edit"),
      ]);
  }

  // Shelf and Stash: the stash entries, with apply, pop and drop.
  stashList(t, cx) {
    const shown = this.view === "shelf" ? this.stashes.filter((s) => s.subject.includes(SHELF_PREFIX)) : this.stashes;
    if (!shown.length) return div().flex_1().p(12).text_color(t.dim).child(this.view === "shelf" ? "No shelved changes" : "No stashes");
    const action = (entry, verb, label) => div().id(`s-${verb}-${entry.ref}`).px(6).py(2).rounded(4).text_color(t.muted)
      .hover((s) => s.bg(t.hover).text_color(t.foreground))
      .on_click((_e, cx) => this.stashAction(entry, verb, cx)).child(label);
    return v_flex().flex_1().min_h(0).overflow_y_scrollbar().children(shown.map((s) =>
      v_flex().id(`st-${s.ref}`).px(10).py(6).gap(4).border_1().border_color(t.border).children([
        div().truncate().child(s.subject.replace(SHELF_PREFIX, "")),
        h_flex().gap(4).children([
          action(s, "apply", this.view === "shelf" ? "Unshelve" : "Apply"),
          action(s, "pop", "Pop"),
          action(s, "drop", "Drop"),
        ]),
      ])));
  }

  // The bottom of the Commit tab: Amend, recent messages, the message, and the two commit buttons.
  commitBox(t, staged, cx) {
    const message = this.input.value().trim();
    const can = this.amend || (staged > 0 && message.length > 0);
    const check = (on, label, onClick) => h_flex().id(`chk-${label}`).gap(6).items_center().on_click((_e, cx) => onClick(cx))
      .children([div().w(14).h(14).rounded(3).border_1().border_color(on ? t.accent : t.input).bg(on ? t.accent : t.background)
        .flex().items_center().justify_center().text_size(10).text_color(t.background).child(on ? "✓" : ""),
        div().text_color(t.muted).child(label)]);
    const button = (id, label, primary, enabled, onClick) => div().id(`cb-${id}`).h(28).px(12).rounded(6).flex().items_center().justify_center()
      .border_1().border_color(primary ? t.accent : t.border)
      .bg(primary && enabled ? t.accent : t.background)
      .text_color(enabled ? (primary ? t.accent_foreground ?? t.background : t.foreground) : t.dim)
      .when(enabled, (el) => el.hover((s) => s.bg(t.hover)).on_click((_e, cx) => onClick(cx)))
      .child(label);
    return v_flex().p(8).gap(6).border_1().border_color(t.border).children([
      h_flex().gap(12).items_center().children([
        check(this.amend, "Amend", (cx) => this.toggleAmend(cx)),
        div().id("recent").px(4).text_color(this.showRecent ? t.accent : t.dim).on_click((_e, cx) => this.toggleRecent(cx)).child("◷ recent"),
      ]),
      // The recent messages: a click puts one in the box.
      ...(this.showRecent ? [v_flex().h(120).overflow_y_scrollbar().children(this.recent.map((s, i) =>
        div().id(`rc-${i}`).px(6).py(2).rounded(4).truncate().hover((h) => h.bg(t.hover))
          .on_click((_e, cx) => { this.input.set_value(s); this.showRecent = false; cx.notify(); }).child(s)))] : []),
      div().h(72).rounded(6).border_1().border_color(t.input).bg(t.background).p(6).children([
        Textarea.new(this.input).w_full().h_full().text_size(12).text_color(t.foreground),
      ]),
      h_flex().gap(6).justify_end().children([
        button("commit", this.amend ? "Amend" : `Commit ${staged}`, true, can, (cx) => this.commit(cx, false)),
        button("push", "Commit and Push…", false, can, (cx) => this.commit(cx, true)),
      ]),
    ]);
  }
}
