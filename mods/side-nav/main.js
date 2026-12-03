// The top bar of the Changes side panel. On the list it names the page; on the diff or the editor it is
// a way back to the list. The stack that holds those pages is "changes-stack" in the layout.
import { View, div } from "gpui-kit";
import { h_flex } from "gpui-base";
import { theme, layout, run } from "herdr";

const STACK = "changes-stack", LIST = "commit-list";

// The page the nested stack shows now, or null when the layout has no such stack.
function activePage() {
  const find = (node) => {
    if (!node) return null;
    if (node.id === STACK) return node.active ?? null;
    for (const c of node.children ?? []) { const hit = find(c); if (hit) return hit; }
    return null;
  };
  return find(layout());
}

export default class SideNav extends View {
  init(_props, cx) {
    // The page changes when another mod picks it, so the bar is redrawn on a short timer.
    cx.timer.every(300, (cx) => cx.notify());
  }

  render(cx) {
    const t = theme(), page = activePage();
    const back = page && page !== LIST;
    return h_flex().size_full().px(10).items_center().gap(8).bg(t.background).border_b_1().border_color(t.border).children([
      back
        ? div().id("side-back").px(6).py(2).rounded(4).text_color(t.foreground).hover((s) => s.bg(t.hover))
          .on_click((_e, cx) => { run("layout.select", { stack: STACK, child: LIST }); cx.notify(); })
          .child("← Changes")
        : div().text_size(12).text_color(t.dim).child("Changes"),
    ]);
  }
}
