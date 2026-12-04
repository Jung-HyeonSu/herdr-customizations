import { View, div, svg } from "gpui-kit";
import { h_flex, v_flex, InputState, Input } from "gpui-base";
import { exec, notify, props, closeOverlay, theme } from "herdr";

// Branch switcher for a space, like IntelliJ's branch popup: local branches, then remote branches
// that have no local copy yet. Type to filter. Collapsed: the 5 most recent local branches (by
// checkout) and the 5 most recent remote branches (by last commit). Opened from the Spaces sidebar;
// props: { dir, machine, name, overlay }.

const icon = (name) => `mods/workspace-chrome/${name}.svg`;
const RECENT = 5;

function keycap(t, text) {
  return div().flex_none().px(5).h(16).flex().items_center().rounded(4).border_1().border_color(t.border).text_size(10).text_color(t.muted).child(text);
}

async function git(p, args) {
  return exec("git", args, { cwd: p.dir, on: p.machine ?? null, timeout: 15000 })
    .catch((e) => ({ code: 1, stdout: "", stderr: e?.message ?? String(e) }));
}

async function load(p) {
  const [local, remote, reflog] = await Promise.all([
    git(p, ["for-each-ref", "--format=%(HEAD)%09%(refname:short)", "refs/heads"]),
    // Newest commit first, so the first remote rows are the most recently active.
    git(p, ["for-each-ref", "--sort=-committerdate", "--format=%(refname:short)", "refs/remotes"]),
    git(p, ["reflog", "--format=%gs", "-n", "400"]),
  ]);
  if (local.code !== 0) throw new Error(local.stderr.trim() || "git could not list the branches");

  const localRows = local.stdout.split("\n").filter(Boolean).map((line) => {
    const [head, name] = line.split("\t");
    return { name, local: name, current: head === "*", remote: false };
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

  // Remote rows without a local copy; the first five (by last commit) are the recent ones.
  const remoteRows = (remote.stdout || "").split("\n").filter(Boolean)
    .filter((ref) => !ref.endsWith("/HEAD") && ref.includes("/"))
    .map((ref) => ({ name: ref, local: ref.slice(ref.indexOf("/") + 1), current: false, remote: true }))
    .filter((b) => !localNames.has(b.local));

  return { local: localRows, remote: remoteRows, recentLocal };
}

async function checkout(p, b) {
  const args = b.remote ? ["switch", "--create", b.local, "--track", b.name] : ["switch", b.name];
  const r = await git(p, args);
  if (r.code !== 0) throw new Error(r.stderr.trim() || r.stdout.trim() || `git switch exited with ${r.code}`);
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
    this.input.on("change", (_e, cx) => { this.query = this.input.value(); this.at = 0; cx.notify(); });
    this.input.on("submit", () => this.pick(this.filtered()[this.at]));
    this.handle = cx.focus_handle();
    this.input.focus();
    cx.timer.after(100, () => this.input.focus());
    cx.spawn(async (cx) => {
      try {
        if (!this.p.dir) throw new Error("Open this from a space's branch name in the Spaces list");
        this.data = await load(this.p);
      } catch (e) {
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

  pick(item) {
    if (this.busy || !item || item.current) return;
    this.busy = true;
    closeOverlay(this.p.overlay);
    checkout(this.p, item)
      .then(() => notify({ title: `Switched to ${item.local}`, body: this.p.name ?? "", level: "info" }))
      .catch((e) => notify({ title: "Branch didn't switch", body: e?.message ?? String(e), level: "error" }))
      .finally(() => { this.busy = false; });
  }

  renderRow(t, item, idx) {
    return h_flex().id(`branch-${idx}`).h(28).px(10).gap(8).items_center().rounded(6).cursor_pointer()
      .when(idx === this.at, (e) => e.bg(t.selected))
      .hover((s) => s.bg(t.hover))
      .on_click(() => this.pick(item))
      .child(svg(icon("branch")).size(12).flex_none().text_color(item.current ? t.done : t.dim))
      .child(div().flex_1().min_w(0).truncate().text_size(13)
        .text_color(item.current ? t.foreground : t.muted)
        .child(item.remote ? item.name : item.local))
      .when(item.current, (e) => e.child(div().flex_none().text_size(10).text_color(t.done).child("current")));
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
      .child(Input.new(this.input).h(30).px(10).rounded(8).border_1().border_color(t.input).bg(t.background).text_size(12.8).text_color(t.foreground))
      .child(v_flex().id("branch-list").flex_1().min_h(0).overflow_y_scroll().gap(2).children([].concat(body).filter(Boolean)))
      .child(h_flex().px(10).pt(6).gap(14).border_t(1).border_color(t.border).text_size(11).text_color(t.dim)
        .children([["↑↓", "move"], ["↵", "switch"], ["esc", "close"]].map(([k, what]) => h_flex().gap(6).items_center().child(keycap(t, k)).child(what))));
  }
}
