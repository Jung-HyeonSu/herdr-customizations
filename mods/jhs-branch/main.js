import { View, div, svg } from "gpui-kit";
import { h_flex, v_flex, InputState, Input } from "gpui-base";
import { exec, notify, props, closeOverlay, theme, panes, run, setShared } from "herdr";

// Branch popup of a pane header, working the way Claude's desktop app does:
// - ↵ switches the branch of this pane's folder. When other agents share the folder it warns first and
//   switches on the second ↵. Refused while this pane's agent is working.
// - ⌘↵ or "+새 세션" starts a new session in a new worktree (<repo>/.claude/worktrees), in a pane
//   beside this one, copying the ignored files listed in .worktreeinclude.
// A running session is never moved, and nothing is ever typed into a terminal.
// props: { dir, machine, name, pane, app, overlay }.

const icon = (name) => `mods/workspace-chrome/${name}.svg`;
const RECENT = 5;

function keycap(t, text) {
  return div().flex_none().px(5).h(16).flex().items_center().rounded(4).border_1().border_color(t.border).text_size(10).text_color(t.muted).child(text);
}

async function git(p, args, timeout = 15000) {
  return exec("git", args, { cwd: p.dir, on: p.machine ?? null, timeout })
    .catch((e) => ({ code: 1, stdout: "", stderr: e?.message ?? String(e) }));
}

async function load(p) {
  const [local, remote, reflog, trees, top] = await Promise.all([
    git(p, ["for-each-ref", "--format=%(HEAD)%09%(refname:short)%09%(upstream:track,nobracket)", "refs/heads"]),
    // Newest commit first, so the first remote rows are the most recently active.
    git(p, ["for-each-ref", "--sort=-committerdate", "--format=%(refname:short)", "refs/remotes"]),
    git(p, ["reflog", "--format=%gs", "-n", "400"]),
    git(p, ["worktree", "list", "--porcelain"]),
    git(p, ["rev-parse", "--show-toplevel"]),
  ]);
  if (local.code !== 0) throw new Error(local.stderr.trim() || "git could not list the branches");

  const localRows = local.stdout.split("\n").filter(Boolean).map((line) => {
    const [head, name, track] = line.split("\t");
    const behind = Number(track?.match(/behind (\d+)/)?.[1] ?? 0);
    return { name, local: name, current: head === "*", remote: false, behind };
  });
  const localNames = new Set(localRows.map((b) => b.name));

  // Local recent: branches this space checked out, newest first, the current one left out.
  const checkedOut = [];
  for (const line of (reflog.stdout || "").split("\n")) {
    const m = line.match(/^checkout: moving from .* to (.+)$/);
    if (m && !checkedOut.includes(m[1])) checkedOut.push(m[1]);
  }
  const current = localRows.find((b) => b.current)?.name;
  const recentLocal = checkedOut.filter((n) => localNames.has(n) && n !== current).slice(0, RECENT);

  // Every remote branch, as IntelliJ lists them; the first five (by last commit) are the recent ones.
  const remoteRows = (remote.stdout || "").split("\n").filter(Boolean)
    .filter((ref) => !ref.endsWith("/HEAD") && ref.includes("/"))
    .map((ref) => ({ name: ref, local: ref.slice(ref.indexOf("/") + 1), current: false, remote: true, tracked: localNames.has(ref.slice(ref.indexOf("/") + 1)) }));

  // Checkouts of this repo, the main one first: a branch can be checked out in only one of them.
  const worktrees = (trees.stdout || "").split(/\n\n+/).map((block) => {
    const lines = block.split("\n");
    if (lines.some((l) => l.startsWith("prunable"))) return null;
    const path = lines.find((l) => l.startsWith("worktree "))?.slice(9);
    const branch = lines.find((l) => l.startsWith("branch "))?.slice(7).replace(/^refs\/heads\//, "") ?? null;
    return path ? { path, branch } : null;
  }).filter(Boolean);
  const here = (top.stdout || "").trim();
  for (const b of localRows) b.elsewhere = worktrees.find((w) => w.branch === b.name && w.path !== here)?.path ?? null;
  // A remote branch with a local copy shares its state.
  for (const b of remoteRows) {
    const local = localRows.find((l) => l.name === b.local);
    b.behind = local?.behind ?? 0;
    b.elsewhere = local?.elsewhere ?? null;
  }

  // Other agents in this same checkout. Shells and servers don't count: they just follow a switch.
  const busy = panes().filter((x) => x.pane !== p.pane && x.terminal && x.cwd && x.program?.agent);
  const others = await Promise.all(busy.map((x) => git({ ...p, dir: x.cwd }, ["rev-parse", "--show-toplevel"])));
  const sharing = p.pane ? others.filter((r) => r.code === 0 && r.stdout.trim() === here).length : 0;

  const sharingWorking = busy.filter((x, i) => x.status === "working" && others[i].code === 0 && others[i].stdout.trim() === here).length;

  return { local: localRows, remote: remoteRows, recentLocal, worktrees, sharing, sharingWorking };
}

async function checkout(p, b) {
  const args = b.remote ? ["switch", "--create", b.local, "--track", b.name] : ["switch", b.name];
  const r = await git(p, args);
  if (r.code !== 0) throw new Error(r.stderr.trim() || r.stdout.trim() || `git switch exited with ${r.code}`);
}

function slug(branch) {
  return branch.replace(/[^\p{L}\p{M}\p{N}._-]+/gu, "-").replace(/^-+|-+$/g, "") || `branch-${Date.now()}`;
}

// Picking origin/x when x exists locally means "x at its latest": bring the local branch forward
// first. Only when nothing is lost and no folder changes under anyone (not checked out anywhere).
async function latest(p, data, b) {
  if (!b.remote || !b.tracked) return b;
  const local = data.local.find((l) => l.name === b.local);
  if (!local.behind) return local;
  const keep = (why) => notify({ title: `${b.local}은 원격보다 ${local.behind}커밋 뒤입니다`, body: `${why} 최신이 필요하면 +새 세션에서 새 브랜치 이름을 넣으세요.`, level: "info" });
  if (local.current || local.elsewhere) {
    keep("체크아웃돼 있어 그대로 둡니다.");
    return local;
  }
  const r = await git(p, ["fetch", ".", `refs/remotes/${b.name}:refs/heads/${b.local}`]);
  if (r.code !== 0) keep("로컬 커밋이 따로 있어 그대로 둡니다.");
  return local;
}

// A new session in `path`, running the same agent (a shell beside a shell), right of this pane.
function openPane(p, path) {
  const argv = p.app === "claude-code" ? ["claude"] : p.app === "codex" ? ["codex"] : undefined;
  if (p.machine) return run("space.new", { folder: path, machine: p.machine, argv });
  if (p.pane) run("pane.focus", { pane: p.pane });
  run("terminal.open", { folder: path, place: p.pane ? "right" : "tab", argv });
}

// A new worktree doesn't have ignored files such as .env: copy the ones .worktreeinclude names,
// as Claude does. Only files that are also ignored by git are copied.
async function copyIncluded(p, main, path) {
  const sh = 'cd "$1" && [ -f .worktreeinclude ] || exit 0; ' +
    'git ls-files -z --others --ignored --exclude-from=.worktreeinclude | while IFS= read -r -d "" f; do ' +
    'git check-ignore -q -- "$f" || continue; mkdir -p "$2/$(dirname "$f")" && cp -p "$f" "$2/$f" || exit 1; done';
  const r = await exec("bash", ["-c", sh, "bash", main, path], { on: p.machine ?? null, timeout: 60000 });
  if (r.code !== 0) notify({ title: ".worktreeinclude 파일을 복사하지 못했습니다", body: r.stderr.trim(), level: "error" });
}

// A worktree from branch `b`: on a new branch `name` starting there, or on `b` itself.
async function addWorktree(p, data, b, name) {
  const target = name || b.local;
  const existing = data.worktrees.find((w) => w.branch === target);
  if (!name && existing) return existing.path;
  const main = data.worktrees[0].path;
  const path = `${main}/.claude/worktrees/${slug(target)}`;
  const args = name ? ["worktree", "add", "--no-track", "-b", name, path, b.name]
    : b.remote ? ["worktree", "add", "--track", "-b", b.local, path, b.name]
    : ["worktree", "add", path, b.name];
  const r = await exec("git", args, { cwd: p.dir, on: p.machine ?? null, timeout: 600000 });
  if (r.code !== 0) throw new Error(r.stderr.trim() || r.stdout.trim() || `git worktree add exited with ${r.code}`);
  await copyIncluded(p, main, path);
  return path;
}

// Switching the folder under a working agent would change its files mid-task.
function assertFree(p) {
  if (!p.app) return;
  const status = panes().find((x) => x.pane === p.pane)?.status;
  if (status === "working" || status === "blocked") throw new Error("이 pane의 에이전트가 작업 중입니다. 끝난 뒤 전환하거나 +새 세션을 쓰세요.");
}

export default class BranchPopup extends View {
  init(_initial, cx) {
    this.p = props() ?? {};
    this.data = null;
    this.error = null;
    this.query = "";
    this.at = 0;
    this.busy = false;
    this.open = { local: false, remote: false };
    this.input = InputState.new({ value: "" });
    this.input.on("change", (_e, cx) => { this.query = this.input.value(); this.at = 0; this.confirm = null; cx.notify(); });
    this.input.on("submit", (e, cx) => {
      const item = this.filtered()[this.at];
      if (e?.secondary) this.askWorktree(item, cx);
      else this.pick(item, cx);
    });
    this.from = null; // the branch a worktree is being made from
    this.name = InputState.new({ value: "", placeholder: "새 브랜치 이름 (비우면 이 브랜치 그대로)" });
    this.name.on("submit", (_e, cx) => this.makeWorktree(cx));
    this.handle = cx.focus_handle();
    this.input.focus();
    cx.timer.after(100, () => this.input.focus());
    cx.spawn(async (cx) => {
      try {
        if (!this.p.dir) throw new Error("pane의 브랜치 이름을 눌러서 열어 주세요");
        this.data = await load(this.p);
        // Show what is here at once, then fetch so the remote branches and "behind" counts are current.
        this.remoteNote = "원격에서 최신 정보를 가져오는 중…";
        cx.notify();
        const r = await git(this.p, ["-c", "credential.interactive=false", "fetch", "--all", "--prune", "--quiet"], 30000);
        const picked = this.filtered()[this.at]?.name;
        this.data = await load(this.p);
        this.at = Math.max(0, this.filtered().findIndex((b) => b.name === picked));
        this.remoteNote = r.code === 0 ? null : "원격을 가져오지 못했습니다. 마지막 fetch 기준입니다.";
      } catch (e) {
        this.remoteNote = null;
        this.error = e?.message ?? String(e);
      }
      cx.notify();
    });
  }

  // What the list shows, in sections. A search shows every match. Otherwise each side shows its
  // recent five, or all of its branches once that side is expanded.
  visible() {
    const empty = { recentLocal: [], recentRemote: [], local: [], remote: [] };
    if (!this.data) return empty;
    const q = this.query.trim().toLowerCase();
    const hit = (b) => !q || b.name.toLowerCase().includes(q);
    if (q) return { ...empty, local: this.data.local.filter(hit), remote: this.data.remote.filter(hit) };
    const localRecent = this.data.recentLocal.map((n) => this.data.local.find((b) => b.name === n)).filter(Boolean);
    const remoteRecent = this.data.remote.slice(0, RECENT);
    return {
      recentLocal: this.open.local ? [] : localRecent,
      recentRemote: this.open.remote ? [] : remoteRecent,
      local: this.open.local ? this.data.local : [],
      remote: this.open.remote ? this.data.remote : [],
    };
  }

  // The rows in on-screen order, which is what ↑↓ and Enter move through.
  filtered() {
    const v = this.visible();
    return [...v.recentLocal, ...v.local, ...v.recentRemote, ...v.remote];
  }

  askWorktree(item, cx) {
    if (this.busy || !item || !this.data) return;
    this.from = item;
    this.failed = null;
    this.name.focus();
    cx.timer.after(50, () => this.name.focus());
    cx.notify();
  }

  // Closing the popup drops its pending work, so do everything first and close last.
  // `work` returns what to do once the popup is gone; a failure stays on screen.
  start(cx, label, title, work) {
    this.busy = true;
    this.status = label;
    this.failed = null;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const after = await work();
        closeOverlay(this.p.overlay);
        after();
      } catch (e) {
        this.failed = `${title}: ${e?.message ?? String(e)}`;
        notify({ title, body: e?.message ?? String(e), level: "error" });
      }
      this.busy = false;
      this.status = null;
      cx.notify();
    });
  }

  makeWorktree(cx) {
    if (this.busy || !this.from) return;
    const from = this.from, name = this.name.value().trim();
    this.start(cx, "워크트리를 만드는 중…", "워크트리를 만들지 못했습니다", async () => {
      // A new name starts at the picked ref itself; without one, the branch is checked out.
      const path = await addWorktree(this.p, this.data, name ? from : await latest(this.p, this.data, from), name);
      return () => openPane(this.p, path);
    });
  }

  pick(item, cx) {
    if (this.busy || !item || item.current) return;
    // Checked out in another worktree: git can't switch to it here, so start a session there.
    if (item.elsewhere) {
      closeOverlay(this.p.overlay);
      openPane(this.p, item.elsewhere);
      return;
    }
    // Other sessions in this folder change with it: say so, and switch on the second press.
    if (this.data.sharing > 0 && this.confirm !== item.name) {
      this.confirm = item.name;
      this.failed = null;
      cx.notify();
      return;
    }
    this.start(cx, "브랜치를 바꾸는 중…", "브랜치를 바꾸지 못했습니다", async () => {
      assertFree(this.p);
      const target = await latest(this.p, this.data, item);
      if (!target.current) await checkout(this.p, target);
      return () => {
        setShared("jhs.branch.rev", Date.now());
        notify({ title: `Switched to ${item.local}`, body: this.p.name ?? "", level: "info" });
      };
    });
  }

  renderRow(t, item, idx) {
    return h_flex().id(`branch-${idx}`).h(28).px(10).gap(8).items_center().rounded(6).cursor_pointer()
      .when(idx === this.at, (e) => e.bg(t.selected))
      .hover((s) => s.bg(t.hover))
      .on_click((_e, cx) => this.pick(item, cx))
      .child(svg(icon("branch")).size(12).flex_none().text_color(item.current ? t.done : t.dim))
      .child(div().flex_1().min_w(0).truncate().text_size(13)
        .text_color(item.current ? t.foreground : t.muted)
        .child(item.remote ? item.name : item.local))
      .when(item.current, (e) => e.child(div().flex_none().text_size(10).text_color(t.done).child("current")))
      .when(item.behind > 0, (e) => e.child(div().flex_none().text_size(10).text_color(t.blocked).child(`원격보다 ${item.behind} 뒤`)))
      .when(Boolean(item.elsewhere), (e) => e.child(div().flex_none().text_size(10).text_color(t.accent).child("새 세션으로 열기")))
      .child(div().id(`branch-wt-${idx}`).flex_none().px(5).h(18).flex().items_center().rounded(4).border_1().border_color(t.border)
        .text_size(10).text_color(t.dim).hover((s) => s.text_color(t.foreground))
        .tooltip("이 브랜치의 워크트리에서 새 세션")
        .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
        .on_click((_e, cx) => { cx.stop_propagation(); this.askWorktree(item, cx); })
        .child("+새 세션"));
  }

  render() {
    const t = theme();
    const shown = this.filtered();
    const v = this.visible();
    const total = (this.data?.local.length ?? 0) + (this.data?.remote.length ?? 0);
    const searching = this.query.trim() !== "";
    let offset = 0;
    const section = (title, list) => {
      if (!list.length) return null;
      const start = offset;
      offset += list.length;
      return v_flex().gap(2)
        .child(div().px(10).pt(6).pb(2).text_size(11).text_color(t.dim).child(`${title} · ${list.length}`))
        .children(list.map((item, i) => this.renderRow(t, item, start + i)));
    };
    // One toggle per side, under its own list: expands that side to every branch, or back to recent five.
    const toggle = (side, total, label) => {
      if (searching || !this.data || total <= RECENT) return null;
      const open = this.open[side];
      return h_flex().id(`branch-toggle-${side}`).h(26).px(10).items_center().rounded(6).cursor_pointer()
        .text_size(11.5).text_color(t.muted).hover((s) => s.bg(t.hover).text_color(t.foreground))
        .on_click((_e, cx) => { this.open[side] = !open; this.at = 0; cx.notify(); })
        .child(open ? `Show recent ${RECENT} ${label}` : `Show all ${label} (${total})`);
    };
    const localTotal = this.data?.local.length ?? 0;
    const remoteTotal = this.data?.remote.length ?? 0;

    let body;
    if (this.error) body = div().px(10).py(10).text_size(12).text_color(t.blocked).child(this.error);
    else if (!this.data) body = div().px(10).py(10).text_size(12).text_color(t.dim).child("Loading branches…");
    else if (!shown.length) body = div().px(10).py(10).text_size(12).text_color(t.dim).child(total ? `No branch matches "${this.query}"` : "No branches");
    else if (searching) body = [section("Matches", [...v.local, ...v.remote])];
    else body = [
      section(this.open.local || searching ? "Local" : "Local · recent", v.recentLocal.length || v.local.length ? [...v.recentLocal, ...v.local] : []),
      toggle("local", localTotal, "local"),
      section(this.open.remote || searching ? "Remote" : "Remote · recent", [...v.recentRemote, ...v.remote]),
      toggle("remote", remoteTotal, "remote"),
    ];

    if (this.from) {
      return v_flex().id("branch-popup").track_focus(this.handle).size_full().p(16).gap(10)
        .bg(t.popover).rounded(12).border_1().border_color(t.border).shadow_lg().text_color(t.foreground)
        .on_key_down((e, cx) => {
          if (e.key !== "escape") return;
          this.from = null;
          this.input.focus();
          cx.stop_propagation();
          cx.notify();
        })
        .child(div().text_size(13).font_semibold().child(`새 워크트리 세션 · ${this.from.name}`))
        .child(div().text_size(12).text_color(t.muted).child("이름을 넣으면 이 브랜치에서 새 브랜치를 만듭니다. 비우면 이 브랜치를 그대로 체크아웃합니다. 지금 세션은 그대로 두고, 새 세션이 오른쪽 pane에 열립니다."))
        .child(Input.new(this.name).h(30).px(10).rounded(8).border_1().border_color(t.input).bg(t.background).text_size(12.8).text_color(t.foreground))
        .when(Boolean(this.failed), (e) => e.child(div().text_size(11).text_color(t.blocked).child(this.failed ?? "")))
        .child(div().flex_1())
        .child(div().text_size(11).text_color(t.dim).child(this.status ?? "↵ 만들기 · esc 뒤로"));
    }

    return v_flex().id("branch-popup").track_focus(this.handle).size_full().p(8).gap(4)
      .bg(t.popover).rounded(12).border_1().border_color(t.border).shadow_lg().text_color(t.foreground)
      .on_key_down((e, cx) => {
        const n = shown.length;
        if (e.key === "escape") closeOverlay(this.p.overlay);
        else if (e.key === "down" && n) this.at = (this.at + 1) % n;
        else if (e.key === "up" && n) this.at = (this.at + n - 1) % n;
        else return;
        cx.stop_propagation();
        cx.notify();
      })
      .child(h_flex().px(10).h(24).gap(6).items_center().text_size(12).text_color(t.muted)
        .child(svg(icon("git-branch")).size(13))
        .child(div().flex_1().min_w(0).truncate().child(`Switch branch · ${this.p.name ?? ""}`)))
      .when((this.data?.sharing ?? 0) > 0, (e) => e.child(div().px(10).text_size(11).text_color(t.blocked)
        .child(`전환하면 이 폴더를 쓰는 다른 세션 ${this.data.sharing}개도 함께 바뀝니다.`
          + (this.data.sharingWorking ? ` (${this.data.sharingWorking}개는 작업 중)` : "")
          + (this.confirm ? ` ${this.confirm}(으)로 전환하려면 한 번 더 누르세요.` : ""))))
      .when(Boolean(this.remoteNote), (e) => e.child(div().px(10).text_size(11).text_color(t.dim).child(this.remoteNote ?? "")))
      .when(Boolean(this.status), (e) => e.child(div().px(10).text_size(11).text_color(t.accent).child(this.status ?? "")))
      .when(Boolean(this.failed), (e) => e.child(div().px(10).text_size(11).text_color(t.blocked).child(this.failed ?? "")))
      .child(Input.new(this.input).h(30).px(10).rounded(8).border_1().border_color(t.input).bg(t.background).text_size(12.8).text_color(t.foreground))
      .child(v_flex().id("branch-list").flex_1().min_h(0).overflow_y_scroll().gap(2).children([].concat(body).filter(Boolean)))
      .child(h_flex().px(10).pt(6).gap(14).border_t(1).border_color(t.border).text_size(11).text_color(t.dim)
        .children([["↑↓", "move"], ["↵", "switch"], ["⌘↵", "새 세션"], ["esc", "close"]].map(([k, what]) => h_flex().gap(6).items_center().child(keycap(t, k)).child(what))));
  }
}
