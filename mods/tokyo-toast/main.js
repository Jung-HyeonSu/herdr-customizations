import { View, div, image } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { props, closeOverlay, run, agents, shared, theme } from "herdr";

const BAR = { error: "blocked", warning: "working", success: "done", info: "accent" };
const LOGIN = /^([a-z0-9][a-z0-9_.-]{0,31}) needs login; run hc machine login \1$/;

// Notifications for the Tokyo Glass layout. Click runs the toast's action and dismisses it.
export default class TokyoToast extends View {
  // Focus mode (tokyo-queue): an agent's toast from a space that isn't pinned is dropped.
  init(initial) {
    const p = initial ?? props() ?? {};
    const terminal = p.action?.args?.terminal;
    const space = terminal && agents().find((a) => a.address === terminal)?.space;
    this.dropped = Boolean(space) && shared("tokyo.focus") === true && !(shared("tokyo.pinned") ?? []).includes(space);
    if (this.dropped) closeOverlay(p.overlay);
  }

  render() {
    if (this.dropped) return div();
    const t = theme(), given = props() ?? {};
    // An agent's toast takes tokyo-queue's wording: "<mark> <space> · <agent>" and what Claude said.
    const alert = shared("tokyo.alerts")?.[given.action?.args?.terminal];
    const p = alert ? { ...given, ...alert } : given;
    const color = t[BAR[p.level] ?? "accent"];
    const login = LOGIN.exec(p.body ?? "");
    const command = login ? `hc machine login ${login[1]}` : null;
    const text = (value) => p.fitHeight ? div().child(value) : div().truncate().child(String(value).split("\n", 1)[0]);
    const copy = div().id("toast-login-copy").flex_none().px(6).py(3).rounded(6).bg(t.raised)
      .text_size(11).text_color(t.foreground).cursor_pointer().hover((s) => s.bg(t.hover))
      .on_click((_e, cx) => { cx.stop_propagation(); cx.write_to_clipboard(command); this.copied = true; cx.notify(); })
      .child(this.copied ? "Copied" : "Copy");

    return h_flex().id("toast")
      .when(p.fitHeight, (el) => el.w_full().min_h(64).flex_none().py(12))
      .when(!p.fitHeight, (el) => el.size_full())
      .pl(12).pr(14).gap(12).items_center()
      .bg(t.popover)
      .cursor_pointer()
      .hover((s) => s.bg(t.hover))
      .on_click(() => {
        if (p.action?.name) run(p.action.name, p.action.args ?? {});
        closeOverlay(p.overlay);
      })
      .child(div().w(3).h(28).rounded(2).flex_none().bg(color))
      .when(Boolean(p.icon), (el) => el.child(image(p.icon).w(20).h(20).flex_none()))
      .child(v_flex().flex_1().min_w(0).gap(2)
        .child(text(login ? `${login[1]} needs a login` : p.title ?? "").font_semibold().text_size(13).text_color(t.foreground))
        .when(Boolean(login), (el) => el.child(h_flex().gap(8).items_center()
          .child(div().flex_1().min_w(0).truncate().text_size(11).text_color(t.muted).child(command)).child(copy)))
        .when(!login && Boolean(p.body), (el) => el.child(text(p.body).text_size(12).text_color(t.muted))))
      .when(Boolean(p.action?.name), (el) => el.child(div().flex_none().text_size(11).text_color(t.dim).child("open ›")));
  }
}
