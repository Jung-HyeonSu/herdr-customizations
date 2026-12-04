import { View, div, svg, image } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { spaces, agents, panes, run, exec, shared, setShared, openOverlay, setAgentOrder, theme } from "herdr";
import { agentName, shortDuration, worktreeParents, arrange, moves, children } from "./logic.js";

const AVATAR = { ansi6: "#4fd6be", ansi3: "#ff966c", ansi4: "#82aaff", ansi5: "#c099ff", ansi2: "#c3e88d", ansi1: "#ff757f" };
const ROW = 30;
const icon = (name) => `mods/workspace-chrome/${name}.svg`;
const pinsOf = () => shared("tokyo.pinned") ?? [];

function programIcon(p, size, t) {
  if (!p?.icon) return div().w(size).flex_none();
  return p.tint ? svg(p.icon).size(size).flex_none().text_color(t.muted) : image(p.icon).w(size).h(size).flex_none();
}

function keycap(t, text) {
  return div().flex_none().px(5).h(16).flex().items_center().rounded(4).border_1().border_color(t.border).text_size(10).text_color(t.dim).child(text);
}

// Tree connector in front of a nested row: "mid" ├, "last" └, "pass" │. Its line runs under
// the parent row's avatar (row padding 8 + half of the 18 px avatar).
const RAIL = 24;
const RAIL_X = 16;
function rail(t, kind) {
  const line = (el) => el.absolute().bg(t.border);
  return div().relative().w(RAIL).h(ROW).flex_none()
    .when(kind !== "none", (e) => e.child(line(div()).left(RAIL_X).top(0).w(1).h(kind === "last" ? ROW / 2 : ROW)))
    .when(kind === "mid" || kind === "last", (e) => e.child(line(div()).left(RAIL_X).top(ROW / 2).w(RAIL - RAIL_X).h(1)));
}

function statusMark(t, status) {
  if (status === "blocked") {
    return div().flex_none().px(6).h(18).flex().items_center().rounded(6).bg(t.blocked + "26").text_size(10.5).font_semibold().text_color(t.blocked).child("Needs you");
  }
  if (status === "working") return svg(icon("spinner")).size(12).flex_none().text_color(t.working).spin(900);
  if (status === "done") return div().size(7).mx(2).flex_none().rounded(4).bg(t.done);
  return div().size(7).mx(2).flex_none().rounded(4).border_1().border_color(t.dim);
}

function prBadge(t, pr) {
  const color = pr.state === "MERGED" ? t.ansi5 : pr.state === "CLOSED" || pr.ci === "failed" ? t.blocked : pr.isDraft ? t.dim : t.done;
  return h_flex().flex_none().gap(3).items_center().text_size(11).text_color(color)
    .child(svg(icon("git-branch")).size(12)).child(`#${pr.number}`);
}

// Spaces as a tree: each space with its agents and tabs beneath, worktrees under their repo's
// space, pinned spaces on top. Herdr's own space order follows the list, so ctrl-1… match it.
export default class TokyoSidebar extends View {
  init(_props, cx) {
    this.repos = new Map();
    this.asked = "";
    this.ordered = "";
    this.hover = null;
    cx.timer.every(30000, (cx) => cx.notify());
    cx.timer.every(5 * 60000, (cx) => this.refreshRepos(cx));
  }

  // Git checkout of each space (its shown terminal's folder, else its own folder), for worktree nesting.
  refreshRepos(cx) {
    const list = spaces(), ps = panes();
    cx.spawn(async (cx) => {
      const next = new Map();
      for (const s of list) {
        const tabs = new Set(s.tabs.map((tab) => tab.id));
        const dir = ps.find((p) => tabs.has(p.tab) && p.cwd && p.branch === s.branch)?.cwd || s.folder;
        if (!dir) continue;
        const r = await exec("git", ["rev-parse", "--path-format=absolute", "--show-toplevel", "--git-common-dir"], { cwd: dir, on: s.machine }).catch(() => null);
        if (r?.code !== 0) continue;
        const [top, common] = r.stdout.trim().split("\n");
        if (top && common) next.set(s.id, { top, common });
      }
      if (JSON.stringify([...next]) !== JSON.stringify([...this.repos])) {
        this.repos = next;
        cx.notify();
      }
    });
  }

  // Keeps shared state tidy and Herdr's order in step with the list; runs outside drawing.
  upkeep(cx, list, groups) {
    const key = list.map((s) => `${s.id}:${s.folder}:${s.branch}`).join("|");
    if (key !== this.asked) {
      this.asked = key;
      this.refreshRepos(cx);
    }

    const ids = new Set(list.map((s) => s.id));
    const pins = pinsOf();
    const colors = shared("space.colors") ?? {};
    const missing = list.filter((s) => !colors[s.id]);
    const stalePins = pins.some((id) => !ids.has(id));

    const local = list.every((s) => !s.machine);
    const target = groups.flatMap((g) => [g.space.id, ...g.worktrees.map((w) => w.id)]);
    const steps = local ? moves(list.map((s) => s.id), target) : [];
    const orderKey = `${list.map((s) => s.id).join()}>${target.join()}`;
    const reorder = steps.length > 0 && orderKey !== this.ordered;
    if (reorder) this.ordered = orderKey;

    if (!missing.length && !stalePins && !reorder) return;
    cx.spawn(async () => {
      if (stalePins) setShared("tokyo.pinned", pins.filter((id) => ids.has(id)));
      if (missing.length) {
        const next = { ...colors };
        for (const s of missing) {
          const uses = (c) => Object.values(next).filter((v) => v === c).length;
          next[s.id] = Object.keys(AVATAR).reduce((best, c) => (uses(c) < uses(best) ? c : best));
        }
        setShared("space.colors", next);
      }
      for (const step of reorder ? steps : []) run("space.move", step);
    });
  }

  // Branch switcher for a space: opens at the pointer, in the folder its shown terminal works in.
  switchBranch(s) {
    const ps = panes(), tabs = new Set(s.tabs.map((tab) => tab.id));
    const dir = ps.find((p) => tabs.has(p.tab) && p.cwd && p.branch === s.branch)?.cwd || s.folder;
    if (!dir) return;
    openOverlay({ mod: "jhs-branch", kind: "popup", width: 300, height: 380, props: { dir, machine: s.machine ?? null, name: s.name } });
  }

  togglePin(id) {
    const pins = pinsOf();
    setShared("tokyo.pinned", pins.includes(id) ? pins.filter((p) => p !== id) : [...pins, id]);
  }

  hoverable(el, key, cx) {
    return el.on_hover((on, cx) => {
      if (on) this.hover = key;
      else if (this.hover === key) this.hover = null;
      cx.notify();
    });
  }

  spaceRow(t, s, { pinned, worktree, lit, position }) {
    const pr = shared("tokyo.pr")?.[s.id];
    const hovered = this.hover === s.id;
    const color = (shared("space.colors") ?? {})[s.id] ?? "ansi6";
    const avatar = h_flex().size(18).flex_none().rounded(6).items_center().justify_center()
      .bg(color.startsWith("#") ? color : (AVATAR[color] ?? t[color]))
      .text_size(10).font_bold().text_color("#1b1d2b").child(([...s.name][0] ?? "?").toUpperCase());
    const pin = div().id(`pin-${s.id}`).flex_none().p(2).rounded(4).cursor_pointer()
      .text_color(pinned && !hovered ? t.muted : t.dim)
      .hover((e) => e.bg(t.hover).text_color(t.foreground))
      .tooltip(pinned ? "Unpin" : "Pin to the top")
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => { cx.stop_propagation(); this.togglePin(s.id); })
      .child(svg(icon(pinned && hovered ? "pin-off" : "pin")).size(12));

    return h_flex().id(`space-${s.id}`).flex_1().min_w(0).h(ROW).px(8).gap(8).items_center().rounded(8).cursor_pointer()
      .when(lit, (e) => e.bg(t.selected))
      .when(!lit, (e) => e.hover((h) => h.bg(t.hover)))
      .on_click(() => run("space.select", { id: s.id }))
      .on_mouse_down("right", () => openOverlay({ mod: "menu", kind: "popup", width: 200, height: 260, props: { tab: "space", target: { id: s.id } } }))
      .child(worktree ? svg(icon("branch")).size(13).flex_none().text_color(t.dim) : avatar)
      .child(div().flex_none().max_w(140).truncate().text_size(13).text_color(t.foreground).tooltip(s.name).child(worktree ? (s.branch ?? s.name) : s.name))
      .child(div().flex_1().min_w(0).truncate().text_size(11).text_color(t.dim)
        .when(Boolean(s.branch) && !worktree, (e) => e.id(`branch-of-${s.id}`).cursor_pointer().hover((h) => h.text_color(t.foreground))
          .tooltip("Switch branch")
          .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
          .on_click((_e, cx) => { cx.stop_propagation(); this.switchBranch(s); }))
        .child(worktree ? "" : (s.branch ?? "")))
      .when(Boolean(s.machine), (e) => e.child(div().flex_none().text_size(10).text_color(t.dim).child(s.machine)))
      .when(Boolean(pr && pr.branch === s.branch), (e) => e.child(prBadge(t, pr)))
      .when(pinned && position > 0 && position < 10, (e) => e.child(keycap(t, `ctrl ${position}`).tooltip(`Press ctrl-${position} to show this space`)))
      .when(pinned || hovered, (e) => e.child(pin));
  }

  childRow(t, s, row, now) {
    const { tab } = row;
    if (row.kind === "agent") {
      const a = row.agent;
      const since = a.status === "working" ? tab.working_since : tab.changed_at;
      const lit = a.focused && s.active;
      return h_flex().id(`agent-${a.address}`).flex_1().min_w(0).h(ROW).px(8).gap(9).items_center().rounded(8).cursor_pointer()
        .when(lit, (e) => e.bg(t.selected))
        .when(!lit, (e) => e.hover((h) => h.bg(t.hover)))
        .on_click(() => run("pane.focus", { pane: a.pane }))
        .child(programIcon(a.program, 16, t))
        .child(div().flex_1().min_w(0).truncate().text_size(13).text_color(a.status === "idle" && !lit ? t.muted : t.foreground).tooltip(agentName(a)).child(agentName(a)))
        .when(Boolean(since), (e) => e.child(div().flex_none().text_size(11).text_color(t.dim).child(shortDuration(now - since))))
        .child(statusMark(t, a.status));
    }
    const lit = tab.active && s.active;
    const first = panes().find((p) => p.tab === tab.id);
    // A shell's title is often just its terminal address ("t1"); the program name says more.
    const title = first?.title && first.title !== first.terminal ? first.title : null;
    const name = tab.named ? tab.name : first?.name || title || first?.program?.name || tab.name;
    return h_flex().id(`tab-${tab.id}`).flex_1().min_w(0).h(ROW).px(8).gap(9).items_center().rounded(8).cursor_pointer()
      .when(lit, (e) => e.bg(t.selected))
      .when(!lit, (e) => e.hover((h) => h.bg(t.hover)))
      .on_click(() => run("tab.select", { id: tab.id }))
      .child(programIcon(first?.program, 16, t))
      .child(div().flex_1().min_w(0).truncate().text_size(13).text_color(lit ? t.foreground : t.muted).child(name));
  }

  // A space's row and everything under it. `lead` are the connectors in front of the space's
  // own row; rows below continue the space's line (│) unless the space was the last (└).
  branch(t, s, worktrees, ctx, lead = []) {
    const rows = children(s, ctx.allAgents);
    for (const r of rows) if (r.agent) ctx.order.push(r.agent.address);
    const childLit = s.active && rows.some((r) => (r.agent ? r.agent.focused : r.tab.active));
    const carry = lead.map((k) => (k === "mid" ? "pass" : k === "last" ? "none" : k));
    const line = (rails, el) => h_flex().children(rails.map((k) => rail(t, k))).child(el);
    const below = rows.length + worktrees.length;
    const out = [line(lead, this.spaceRow(t, s, { pinned: ctx.pinned, worktree: lead.length > 0, lit: s.active && !childLit, position: ctx.position }))];
    rows.forEach((r, i) => out.push(line([...carry, i === below - 1 ? "last" : "mid"], this.childRow(t, s, r, ctx.now))));
    worktrees.forEach((w, i) => {
      const kind = rows.length + i === below - 1 ? "last" : "mid";
      out.push(...this.branch(t, w, [], { ...ctx, pinned: false, position: 0 }, [...carry, kind]));
    });
    return out;
  }

  render(cx) {
    const t = theme(), list = spaces(), allAgents = agents(), now = Date.now();
    const parent = worktreeParents(list, this.repos);
    const groups = arrange(list, parent, pinsOf());
    this.upkeep(cx, list, groups);

    const position = new Map(list.map((s, i) => [s.id, i + 1]));
    const order = [];
    const rows = [];
    groups.forEach((g, i) => {
      if (i > 0 && groups[i - 1].pinned && !g.pinned) rows.push(div().flex_none().my(6).h(1).bg(t.border));
      const group = this.branch(t, g.space, g.worktrees, { pinned: g.pinned, position: position.get(g.space.id), now, allAgents, order });
      rows.push(v_flex().flex_none().children(group.map((el, n) => (n === 0 ? this.hoverable(el.id(`group-${g.space.id}`), g.space.id, cx) : el))));
    });
    setAgentOrder(order);

    const header = h_flex().h(31).pl(16).pr(10).flex_none().items_center().justify_between().text_size(11.5).text_color(t.dim)
      .child("Spaces")
      .child(div().id("new-space").p(3).rounded(4).cursor_pointer().hover((e) => e.bg(t.hover).text_color(t.foreground))
        .tooltip("New space").on_click(() => run("space.new")).child(svg(icon("plus")).size(14)));
    const body = rows.length ? rows : [div().px(8).py(10).text_size(12).text_color(t.dim).child("No spaces yet")];
    return v_flex().size_full().min_h(0)
      .child(header)
      .child(v_flex().id("tokyo-spaces").flex_1().min_h(0).px(8).pb(10).overflow_y_scroll().children(body));
  }
}
