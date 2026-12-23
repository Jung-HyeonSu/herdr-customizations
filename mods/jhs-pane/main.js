// A pane's header, for layouts that frame their panes:
//   { "tab": "active", "pane": { "header": { "content": { "mod": "pane" } } } }
// Shows the program's icon (the app's program table), the agent's name or
// the terminal's title, the folder, and the agent's status; buttons split, zoom and close
// this pane. Props from the app: { pane, terminal }. Click: focus the pane.

import { View, div, svg, image } from "gpui-kit";
import { h_flex } from "gpui-base";
import { panes, spaces, props, run, theme, home, layout, openOverlay, exec, shared } from "herdr";

// Match the first visible tab frame, including the active child of a stack.
function paneFrame(node) {
  if (!node || node.hidden) return null;
  if (node.content?.tab && node.content.pane) return node.content.pane;
  let children = node.children ?? [];
  if (node.type === "stack") {
    const visible = children.filter(child => !child.hidden);
    children = [visible.find(child => child.id === node.active) ?? visible[0]];
  }
  for (const child of children) {
    const frame = paneFrame(child);
    if (frame) return frame;
  }
  return null;
}

function icon(p, size, color) {
  if (!p?.icon) return null;
  return p.tint ? svg(p.icon).size(size).flex_none().text_color(color) : image(p.icon).w(size).h(size).flex_none();
}

function folder(cwd) {
  if (!cwd) return "";
  const h = home();
  return cwd === h ? "~" : cwd.startsWith(h + "/") ? "~" + cwd.slice(h.length) : cwd;
}

export default class Pane extends View {
  // Herdr's own p.branch can lag behind a switch, so ask git: every 2 s, and at once after a switch.
  init(_props, cx) {
    this.hovered = false;
    this.live = null; // { cwd, branch }
    this.asked = "";
    cx.timer.every(2000, (cx) => this.refresh(cx));
  }

  refresh(cx) {
    const p = this.me();
    if (!p?.cwd) return;
    const cwd = p.cwd, on = spaces().find((s) => s.tabs.some((tab) => tab.id === p.tab))?.machine ?? null;
    cx.spawn(async (cx) => {
      const git = (args) => exec("git", args, { cwd, on, timeout: 5000 }).catch(() => null);
      const r = await git(["branch", "--show-current"]);
      if (!r) return; // no answer: keep what is shown
      let branch = r.code === 0 ? r.stdout.trim() : null;
      if (branch === "") branch = (await git(["rev-parse", "--short", "HEAD"]))?.stdout.trim() || null; // detached
      if (this.live?.cwd === cwd && this.live.branch === branch) return;
      this.live = { cwd, branch };
      cx.notify();
    });
  }

  me() {
    return panes().find((p) => p.pane === props()?.pane);
  }

  // The branch of this pane's folder; opens the switcher for this pane.
  branchChip(t, p, branch) {
    const space = spaces().find((s) => s.tabs.some((tab) => tab.id === p.tab));
    return h_flex().id(`ph-branch-${p.pane}`).flex_none().max_w(220).h(20).px(6).gap(4).items_center().rounded(5)
      .border_1().border_color(t.border).cursor_pointer().text_color(t.muted)
      .hover((s) => s.bg(t.hover).text_color(t.foreground))
      .tooltip(`${branch} · 브랜치 변경 / 워크트리`)
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => {
        cx.stop_propagation();
        run("pane.focus", { pane: p.pane });
        openOverlay({ mod: "jhs-branch", kind: "dialog", modal: true, frame: "none", width: 380, height: 440, props: {
          dir: p.cwd, machine: space?.machine ?? null, name: folder(p.cwd).split("/").pop(), pane: p.pane, app: p.app, terminal: p.terminal, shell: Boolean(p.program?.shell) } });
      })
      .child(svg("mods/workspace-chrome/git-branch.svg").size(12).flex_none().text_color(t.dim))
      .child(div().min_w(0).truncate().child(branch));
  }

  button(t, id, icon, command, args) {
    return div()
      .id(id)
      .p(3)
      .rounded(4)
      .text_color(t.dim)
      .hover((s) => s.bg(t.hover).text_color(t.foreground))
      .on_click((_e, cx) => {
        cx.stop_propagation();
        run(command, args);
      })
      .child(svg(`mods/pane/${icon}.svg`).size(14));
  }

  render(cx) {
    const t = theme();
    const p = this.me();
    if (!p) return div();
    const name = p.name || ((p.program?.agent || p.program?.shell) && p.program.name) || p.title || p.program?.name || "shell";
    const pic = icon(p.program, 14, t.dim);
    const st = p.status;
    const pane = p.pane;
    const asked = `${p.cwd}|${p.branch}|${shared("jhs.branch.rev") ?? 0}`;
    if (asked !== this.asked) { this.asked = asked; this.refresh(cx); }
    const branch = this.live?.cwd === p.cwd ? this.live.branch : p.branch;
    const bottom = paneFrame(layout())?.header?.position === "bottom";
    return h_flex()
      .id(`pane-head-${pane}`)
      .size_full()
      .px(10)
      .gap(8)
      .items_center()
      .bg(t.background)
      .when(bottom, el => el.border_t(1))
      .when(!bottom, el => el.border_b(1))
      .border_color(t.border)
      .text_size(12)
      .on_hover((hovered, cx) => { this.hovered = hovered; cx.notify(); })
      .on_click(() => run("pane.focus", { pane }))
      .when(Boolean(pic), (el) => el.child(pic))
      .child(div().flex_none().truncate().max_w(260).font_medium().text_color(t.foreground).child(name))
      .when(Boolean(branch && p.cwd), (el) => el.child(this.branchChip(t, p, branch)))
      .child(div().flex_1().truncate().text_color(t.dim).child(folder(p.cwd)))
      .when(st === "working", el => el.child(svg("mods/workspace-chrome/spinner.svg").size(12).flex_none().text_color(t.working).spin(900)))
      .when(st === "blocked", el => el.child(div().flex_none().px(6).h(18).flex().items_center().rounded(5).bg(t.blocked + "26").text_size(10.5).font_semibold().text_color(t.blocked).child("Needs you")))
      .when(st === "done", el => el.child(div().size(7).flex_none().rounded(4).bg(t.done)))
      .when(this.hovered, el => el
        .child(this.button(t, `ph-r-${pane}`, "split-right", "pane.split", { direction: "right", pane }))
        .child(this.button(t, `ph-d-${pane}`, "split-down", "pane.split", { direction: "down", pane }))
        .child(this.button(t, `ph-z-${pane}`, p.zoomed ? "unzoom" : "zoom", "pane.zoom", { pane }))
        .child(this.button(t, `ph-x-${pane}`, "close", "pane.close", { pane })));
  }
}
