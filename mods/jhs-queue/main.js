import { View, div, svg, image } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { agents, spaces, focused, run, hc, exec, notify, setBadge, nextCommand, props, shared, setShared, openOverlay, closeOverlay, watchFolder, theme } from "herdr";
import { buildQueue } from "./logic.js";
import { resumeAgents } from "./resume.js";
import { notesDir, loadNotes, alertFor } from "./alerts.js";

// Start time of each agent's current status, from the core's status_ms; the first-seen time until it arrives.
const since = new Map();
const asking = new Set();

function track(list, cx) {
  const now = Date.now();
  const live = new Set(list.map((a) => a.address));
  for (const address of since.keys()) if (!live.has(address)) since.delete(address);
  for (const a of list) {
    const seen = since.get(a.address);
    if (seen && seen.status === a.status) continue;
    since.set(a.address, { status: a.status, at: now });
    if (a.address.includes("/") || asking.has(a.address)) continue;
    asking.add(a.address);
    cx.spawn(async (cx) => {
      try {
        const r = await hc(["get", a.address]);
        const at = JSON.parse(r.stdout).status_ms;
        if (at && since.get(a.address)?.status === a.status) { since.set(a.address, { status: a.status, at }); cx.notify(); }
      } catch {}
      asking.delete(a.address);
    });
  }
}

const elapsed = (a, now) => now - (since.get(a.address)?.at ?? now);

const queue = (list, now) => buildQueue(list, (a) => elapsed(a, now));

const clean = (s) => (s ?? "").replace(/^[^\p{L}\p{N}\p{Ps}\p{Pi}~/]+/u, "").trim();

// Agent title, or the tab name when the title is only the address or program name.
function nameOf(a) {
  const title = clean(a.title);
  const telling = title && title !== a.address && title !== a.program?.name && !/^[~/]/.test(title);
  return a.pane_name ?? (telling ? title : a.tab_name || a.app || a.address);
}

// Focus mode: only agents in pinned spaces notify; the rest still show in the pets and the Dock badge.
const focusing = () => shared("tokyo.focus") === true;
const quiet = (a) => focusing() && !(shared("tokyo.pinned") ?? []).includes(a?.space);


// The agent shown in the peek popup; one at a time.
let peeking = null;

function closePeek() {
  if (peeking) closeOverlay(peeking.id);
  peeking = null;
}

// Shows an agent's terminal in a popup over the window and marks finished work as seen,
// so cmd-i moves past it.
function peek(a) {
  closePeek();
  const id = openOverlay({
    kind: "dialog", modal: true, width: 0.88, height: 0.88, frame: "none",
    layout: { id: `peek-${a.address}`, type: "column", background: "popover", radius: 12, shadow: "lg",
      border: { width: 1, color: "border" }, children: [
      { id: "tokyo-peek-title", type: "block", size: { px: 30 }, content: { mod: "jhs-queue", props: { view: "peek", address: a.address } } },
      { id: "tokyo-peek-term", type: "block", content: { terminal: a.address } },
    ] },
  });
  peeking = { id, address: a.address };
  if (a.status === "done" && !a.address.includes("/")) {
    hc(["get", a.address]).then((r) => hc(["label", a.address, `herdr.seen=${JSON.parse(r.stdout).turn}`])).catch(() => {});
  }
}

function keycap(t, text) {
  return div().flex_none().px(5).h(16).flex().items_center().rounded(4).border_1().border_color(t.border).text_size(10).text_color(t.muted).child(text);
}

const STATUS_WORD = { blocked: "needs you", done: "finished", working: "working", idle: "idle" };

function programIcon(p, size, color) {
  if (!p?.icon) return null;
  return p.tint ? svg(p.icon).size(size).flex_none().text_color(color) : image(p.icon).w(size).h(size).flex_none();
}

// Status bar block: agent counts, the cmd-i queue, background notifications and the Dock badge.
// With view "pets", a sidebar strip of one pet per agent instead.
export default class AgentQueue extends View {
  init(initial, cx) {
    // view "pets": a pet per agent, display only; the status bar copy keeps the queue, cmd-i and notifications.
    const p = initial ?? props() ?? {};
    this.view = p.view ?? "status";
    if (this.view === "peek") return (this.address = p.address);
    if (this.view === "pets") return cx.timer.every(30000, (cx) => cx.notify());
    this.stuckSeen = new Set();
    this.badge = -1;
    this.notes = {};
    cx.timer.every(15000, (cx) => cx.notify());
    cx.spawn(async (cx) => {
      await exec("mkdir", ["-p", notesDir()]).catch(() => {});
      for (;;) {
        this.notes = await loadNotes();
        cx.notify();
        await watchFolder(notesDir());
      }
    });
    const resume = () => cx.spawn(async () => { await resumeAgents(agents()); });
    resume();
    cx.timer.every(60000, resume);
    cx.spawn(async (cx) => {
      for (;;) {
        const c = await nextCommand();
        if (c === "next") this.openNext();
        else if (c === "focus") setShared("tokyo.focus", !focusing());
        cx.notify();
      }
    });
  }

  async close() {
    if (this.view === "peek" && peeking?.address === this.address) peeking = null;
  }

  openNext() {
    const q = queue(agents(), Date.now());
    const next = [...q.waiting, ...q.stuck, ...q.finished].find((a) => a.address !== peeking?.address);
    if (!next) {
      closePeek();
      notify({ title: "Nothing needs you", level: "info", timeout: 2000 });
      return;
    }
    peek(next);
  }

  // Title bar of the peek popup, in the same form as the git and review popups: icon, what it
  // shows, then the ways to leave on the right.
  renderPeek(t) {
    const a = agents().find((x) => x.address === this.address);
    const color = { blocked: t.blocked, done: t.done, working: t.working }[a?.status] ?? t.dim;
    const action = (id, key, label, click) => h_flex().id(id).h(20).px(5).gap(5).items_center().rounded(6).cursor_pointer()
      .text_color(t.dim).hover((e) => e.bg(t.hover).text_color(t.foreground)).on_click(click)
      .child(keycap(t, key)).child(label);
    const go = () => { run("agent.focus", { terminal: this.address }); closePeek(); };
    return h_flex().size_full().px(12).gap(8).items_center().bg(t.surface).border_b(1).border_color(t.border).text_size(12)
      .child(programIcon(a?.program, 13, t.foreground) ?? div())
      .child(div().min_w(0).truncate().text_color(t.foreground).child(a ? [nameOf(a), a.space_name].filter(Boolean).join(" · ") : this.address))
      .when(Boolean(a), (e) => e.child(div().flex_none().text_color(color).child(STATUS_WORD[a.status] ?? a.status)))
      .child(div().flex_1())
      .child(h_flex().gap(2).items_center().text_size(11)
        .child(action("peek-next", "⌘I", "next", () => this.openNext()))
        .child(action("peek-go", "↗", "go to", go))
        .child(action("peek-close", "×", "close", () => closePeek())));
  }

  // Herdr posts its own toasts for blocked and finished agents; tokyo-toast words them from
  // `tokyo.alerts`. Agents stuck for 20 minutes get a toast from here.
  announce(list, stuck, cx) {
    const now = Date.now();
    // Dock badge: agents that need you (blocked) or finished while you were away (done; idle once you look).
    const waiting = list.filter((a) => a.status === "blocked" || a.status === "done").length;
    if (waiting !== this.badge) { this.badge = waiting; setBadge(waiting ? String(waiting) : null); }

    const alerts = {};
    for (const a of list) if (a.status === "blocked" || a.status === "done") alerts[a.address] = alertFor(a, nameOf(a), this.notes[a.address], now);
    if (JSON.stringify(alerts) !== JSON.stringify(shared("tokyo.alerts") ?? {})) cx.spawn(async () => setShared("tokyo.alerts", alerts));

    for (const a of stuck) {
      if (this.stuckSeen.has(a.address)) continue;
      this.stuckSeen.add(a.address);
      if (!quiet(a)) notify({ ...alertFor(a, nameOf(a), null, now, true), level: "warning", action: { name: "terminal.peek", args: { terminal: a.address } } });
    }
    for (const address of this.stuckSeen) if (!stuck.some((a) => a.address === address)) this.stuckSeen.delete(address);
  }

  renderPets(list, now) {
    const t = theme(), q = queue(list, now), first = [...q.waiting, ...q.stuck, ...q.finished];
    const rest = list.filter((a) => !first.includes(a)).sort((x, y) => (x.status === "working" ? 0 : 1) - (y.status === "working" ? 0 : 1));
    const stuck = new Set(q.stuck.map((a) => a.address));
    const current = focused()?.terminal;
    const minutes = (a) => {
      const m = Math.floor(elapsed(a, now) / 60000);
      return m < 1 ? "<1m" : m < 60 ? `${m}m` : `${Math.floor(m / 60)}h`;
    };
    const look = (a) => {
      if (a.status === "blocked") return { color: t.blocked, body: div().font_bold().child("!") };
      if (stuck.has(a.address)) return { color: t.ansi3, body: div().child(minutes(a)) };
      if (a.status === "working") return { color: t.working, body: h_flex().gap(3).items_center().child(svg("mods/workspace-chrome/spinner.svg").size(9).spin(900)).child(minutes(a)) };
      if (a.status === "done") return { color: t.done, body: div().font_bold().child("✓") };
      return { color: t.dim, body: div().child("zz") };
    };
    const bubble = (a, { color, body }) => h_flex().h(16).px(5).max_w_full().overflow_hidden().items_center().rounded(8).border_1().border_color(color).bg(t.popover)
      .text_size(10).text_color(color).child(body)
      .when(a.status === "blocked", (e) => e.loop("opacity", { from: 0.4, to: 1, period: 900 }));
    const creature = (a) => div().relative()
      .child(programIcon(a.program, 28, t.foreground) ?? div().size(28).rounded(6).bg(t.raised))
      .when(a.status === "blocked", (e) => e.loop("top", { from: 0, to: -5, period: 500 }))
      .when(a.status === "working", (e) => e.loop("top", { from: 0, to: -2, period: 700 }));
    const cell = (id, tip, click, { top, body, shadow = t.border, name, nameColor = t.dim, selected = false, turn = null }) =>
      v_flex().id(id).relative().flex_1().min_w(0).max_w(64).pt(8).pb(7).gap(4).items_center().rounded(10).cursor_pointer()
        .when(selected, (e) => e.bg(t.selected))
        .hover((e) => e.bg(t.hover))
        .tooltip(tip)
        .on_click(click)
        .child(top)
        .child(body)
        .child(div().w(30).h(3).rounded(2).bg(shadow).opacity(shadow === t.done ? 0.7 : 0.5))
        .child(div().w_full().px(4).text_size(10).text_center().truncate().text_color(nameColor).child(name))
        .when(turn !== null, (e) => e.child(div().absolute().top(3).left(4).text_size(10).font_bold().text_color(t.dim).child(String(turn))));
    const pet = (a) => {
      const here = a.address === current, at = first.indexOf(a);
      return cell(`pet-${a.address}`, `${nameOf(a)} · ${a.space_name}`, () => peek(a), {
        top: bubble(a, look(a)),
        body: creature(a).when(a.status === "idle", (e) => e.opacity(0.45)),
        shadow: a.status === "done" ? t.done : t.border,
        name: nameOf(a), nameColor: here ? t.foreground : t.dim, selected: here, turn: at < 0 ? null : at + 1,
      });
    };
    const all = [...first, ...rest];
    // Five cells fit the narrowest sidebar; past that the least urgent agents fold into a "+N" cell.
    const shown = all.length > 5 ? all.slice(0, 4) : all, hidden = all.slice(shown.length);
    const more = () => {
      const of = (s) => hidden.filter((a) => a.status === s).length;
      const blocked = of("blocked"), working = of("working");
      const color = blocked ? t.blocked : working ? t.working : t.dim;
      const text = blocked ? `${blocked} need you` : working ? `${working} working` : "idle";
      return cell("pet-more", hidden.map((a) => `${nameOf(a)} · ${a.status}`).join("\n"), () => run("mod.open", { name: "tokyo-picker" }), {
        top: h_flex().h(16).px(5).max_w_full().overflow_hidden().items_center().rounded(8).border_1().border_color(color).bg(t.popover).text_size(10).text_color(color).child(text),
        body: h_flex().size(28).rounded(6).bg(t.raised).items_center().justify_center().text_size(12).font_bold().text_color(t.foreground).child(`+${hidden.length}`),
        name: "more",
      });
    };
    const need = q.waiting.length;
    const header = h_flex().pl(16).pr(14).pt(10).items_center().justify_between()
      .child(div().text_size(11.5).text_color(t.dim).child("Agents"))
      .child(div().text_size(11).text_color(need ? t.blocked : t.dim).child(need ? `${need} need you` : `${list.length} total`));
    const pen = h_flex().flex_1().px(10).pb(4).gap(2).items_center()
      .children(list.length ? [...shown.map(pet), ...(hidden.length ? [more()] : [])] : [div().px(6).py(10).text_size(11).text_color(t.dim).child("No agents")]);
    return v_flex().size_full().gap(6).border_t(1).border_color(t.border).child(header).child(pen);
  }

  render(cx) {
    const t = theme(), list = agents(), now = Date.now();
    if (this.view === "peek") return this.renderPeek(t);
    track(list, cx);
    if (this.view === "pets") return this.renderPets(list, now);
    const { stuck } = queue(list, now);
    this.announce(list, stuck, cx);

    const space = spaces().find((s) => s.active);
    const label = (icon, text) => h_flex().gap(6).items_center().child(svg(`mods/workspace-chrome/${icon}.svg`).size(13)).child(text);
    const count = (n, color, word) => n ? h_flex().gap(5).items_center().child(div().size(6).rounded(3).bg(color)).child(`${n} ${word}`) : null;
    const of = (s) => list.filter((a) => a.status === s).length;
    const counts = [
      count(of("blocked"), t.blocked, "need you"),
      count(stuck.length, t.ansi3, "stuck"),
      count(of("working") - stuck.length, t.working, "working"),
      count(of("done"), t.done, "done"),
      count(of("idle"), t.idle, "idle"),
    ].filter(Boolean);

    const focus = focusing();
    return h_flex().size_full().px(14).gap(16).items_center().bg(focus ? t.accent + "1f" : t.chrome).border_t(1).border_color(focus ? t.accent + "80" : t.border).text_size(12).text_color(t.muted)
      .child(label(space?.machine ? "server" : "monitor", space?.machine ?? "This computer"))
      .when(Boolean(space?.branch), (e) => e.child(label("branch", space.branch)))
      .when(focus, (e) => e.child(h_flex().id("focus-mode").h(20).px(8).gap(5).items_center().rounded(6).bg(t.accent).text_color("#1b1d2b").font_semibold().cursor_pointer()
        .tooltip("Only pinned spaces notify · ⌘⇧F or click to turn off").on_click(() => setShared("tokyo.focus", false))
        .child(svg("mods/jhs-queue/bell-off.svg").size(12)).child("Focus")))
      .child(h_flex().id("agent-counts").gap(12).items_center().cursor_pointer().on_click(() => this.openNext())
        .children(counts.length ? counts : [div().text_color(t.dim).child("No agents")]));
  }
}
