import { View, div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { exec, theme, appHome } from "herdr";

const pad = (n) => String(n).padStart(2, "0");
// "5시간 창: 17:26 리셋" / "7일 창: 화 12:20 리셋"
const resetText = (ms, weekly) => {
  if (!ms) return "리셋 시간 없음";
  const d = new Date(ms);
  const days = ["일", "월", "화", "수", "목", "금", "토"];
  return weekly ? `${days[d.getDay()]} ${pad(d.getHours())}:${pad(d.getMinutes())} 리셋` : `${pad(d.getHours())}:${pad(d.getMinutes())} 리셋`;
};
const elapsed = (ms) => {
  const s = Math.max(0, Math.round((Date.now() - ms) / 1000));
  return s < 60 ? `${s}초` : s < 3600 ? `${Math.floor(s / 60)}분` : `${Math.floor(s / 3600)}시간 ${Math.floor((s % 3600) / 60)}분`;
};
const ago = (ms) => {
  const m = Math.max(0, Math.round((Date.now() - ms) / 60000));
  return m < 1 ? "방금" : m < 60 ? `${m}분 전` : `${Math.round(m / 60)}시간 전`;
};

export default class ClaudeUsage extends View {
  init(_props, cx) {
    this.data = null;
    this.error = null;
    this.loading = false;
    this.load(cx);
    cx.timer.every(10000, cx => this.load(cx));
  }

  load(cx) {
    if (this.loading) return;
    this.loading = true;
    cx.spawn(async cx => {
      try {
        const r = await exec("node", ["usage.mjs"], { cwd: `${appHome()}/mods/claude-usage`, timeout: 120000 });
        if (r.code !== 0) throw new Error((r.stderr || `exit ${r.code}`).trim().slice(0, 200));
        this.data = JSON.parse(r.stdout);
        this.error = null;
      } catch (e) {
        this.error = String(e?.message ?? e).slice(0, 200);
      } finally {
        this.loading = false;
        cx.notify();
      }
    });
  }

  // One limit: label, percent used, a bar, and when the window resets.
  limit(t, label, w, weekly) {
    const pct = w?.pct ?? null;
    const color = pct == null ? t.dim : pct >= 90 ? t.blocked : pct >= 70 ? t.working : t.accent;
    return v_flex().gap(4)
      .child(h_flex().justify_between().items_center()
        .child(div().text_color(t.foreground).child(label))
        .child(div().text_color(color).child(pct == null ? "—" : `${pct}% 사용`)))
      .child(div().h(6).rounded(3).bg(t.hover).overflow_hidden()
        .child(div().h(6).rounded(3).bg(color).w(`${Math.min(100, pct ?? 0)}%`)))
      .child(div().text_size(11).text_color(t.dim).child(resetText(w?.resetsAt, weekly)));
  }

  // Running subagents (Task tool runs), newest last. Each row: type, project, elapsed.
  subagentList(t, list) {
    if (!list.length) return div().text_size(11).text_color(t.dim).child("실행 중인 서브에이전트 없음");
    return v_flex().gap(6).children(list.map((a) => h_flex().justify_between().items_center().gap(8)
      .child(v_flex().min_w(0).child(div().text_color(t.foreground).child(a.type))
        .child(div().text_size(10).text_color(t.dim).child(a.cwd ? a.cwd.split("/").filter(Boolean).pop() : "")))
      .child(div().text_color(t.working).child(elapsed(a.startedAt)))));
  }

  render(cx) {
    const t = theme();
    const d = this.data;
    const head = h_flex().justify_between().items_center().child(div().text_color(t.foreground).child("Claude 사용 한도"))
      .child(div().id("claude-usage-refresh").text_color(t.dim).cursor_pointer().on_click((_e, cx) => this.load(cx)).child(this.loading ? "…" : "↻"));

    if (!d) {
      return v_flex().size_full().p(12).gap(8).bg(t.chrome).text_size(12).child(head)
        .child(div().text_color(t.muted).child(this.error ? `오류: ${this.error}` : "불러오는 중…"));
    }

    const lim = d.limits;
    const body = !lim
      ? div().text_color(t.muted).child("아직 값이 없습니다. Claude Code를 한 번 실행하면 채워집니다.")
      : v_flex().gap(14)
          .child(this.limit(t, "5시간", lim.fiveHour, false))
          .child(this.limit(t, "7일", lim.sevenDay, true));

    return v_flex().size_full().p(12).gap(12).bg(t.chrome).text_size(12).text_color(t.muted)
      .child(v_flex().gap(6)
        .child(div().text_color(t.foreground).child(`서브에이전트 ${d.subagents.length}`))
        .child(this.subagentList(t, d.subagents)))
      .child(div().flex_1())
      .child(head)
      .child(body);
  }
}
