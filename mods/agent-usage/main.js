// Agent Usage for herdr-app: the herdr-agent-usage plugin's limits pane as a
// panel in the right column (docs/design/herdr-app/SPEC.md).
//
// Data comes from the usagebar binary: `collect --format v1` for the panel
// (docs/collect-json-v1.md). Toasts are polled by the always-shown tabs mod.
// Collect runs every 15 s while the panel shows and every 60 s while hidden.
// `watchFiles` are exact Claude cache files: the parent folder is watched and
// a change counts only when that file's content changes. `watchDirs` are Codex
// sessions trees. Paths come from local.json next to this file (written by
// scripts/herdr-app-install.sh), else the defaults below.
// The pure data-to-display logic lives in ./model.js (tested with `node --test`).

import { View, div, svg, image } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { exec, home, appHome, readTextFile, watchFolder, agents, panes, layout, theme, settings } from "herdr";
import {
  FAMILIES, bandColors, fillWidth, openPanes, groupAccounts, groupName, accountTitle, hint, percentWord,
  shareLine, noDataText, metaText, calloutParts, compactName, compactPlaceholder, lowCacheText, emptyStateTitle,
  footerText, errorText,
} from "./model.js";

const VISIBLE_MS = 15000;
const HIDDEN_EVERY = 4; // ticks: 60 s while hidden
const WATCH_DEBOUNCE_MS = 3000;
const BUSY_TIMEOUT_MS = 20000; // a collect stuck longer than this is abandoned

function find(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = find(child, id);
    if (found) return found;
  }
  return null;
}

// In layouts that stack this panel inside "panel-body" it counts as shown only
// while its tab is active; anywhere else (e.g. a sidebar block) it is always on screen.
function shown() {
  const root = layout(), body = find(root, "panel-body");
  const tab = find(body, "usage");
  if (!tab) return true;
  const panel = find(root, "panel");
  return Boolean(!panel?.hidden && body?.active === "usage");
}

function parentDir(file) {
  const i = String(file).lastIndexOf("/");
  return i <= 0 ? String(file) : String(file).slice(0, i);
}
// The monospace face of the user's terminal, for tags and code.
const monoFont = () => settings().font_family ?? "JetBrains Mono";


// usagebar reads Claude's limits from the statusLine cache, which sometimes lacks
// the 5h window (before a session's first reply, or after the window has expired).
// Carry the previous window over: still running -> as is; expired -> a fresh 100% window.
function keepWindows(prev, next) {
  if (!prev) return next;
  const now = Date.now();
  for (const p of next.providers ?? []) {
    const old = (prev.providers ?? []).find((q) => q.providerId === p.providerId);
    if (!old || p.status === "needs-login") continue;
    for (const w of old.windows ?? []) {
      if (p.windows.some((x) => x.tag === w.tag)) continue;
      if (!w.resetsAt || w.resetsAt * 1000 > now) p.windows.push(w);
      else if (!w.expired) p.windows.push({ ...w, usedPercentage: 0, remainingPercent: 100, displayPercent: 100, barFill: 1, band: "high", resetsAt: null, runOut: null, expired: true });
      else p.windows.push(w);
    }
    p.windows.sort((a, b) => a.windowMinutes - b.windowMinutes);
  }
  return next;
}

// Hover text for a usage bar: when its window resets (local time), and how long that is.
const pad = (n) => String(n).padStart(2, "0");
const DAYS = ["일", "월", "화", "수", "목", "금", "토"];
// Hover text for a usage bar: when its window resets (local time), and how long that is from now.
function resetText(w) {
  if (w.expired) return "창이 초기화됨 · 다음 사용 때 새로 시작";
  if (!w.resetsAt) return "초기화 시간 정보 없음";
  const d = new Date(w.resetsAt * 1000);
  const when = `${d.getMonth() + 1}/${d.getDate()}(${DAYS[d.getDay()]}) ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  const mins = Math.max(0, Math.round((w.resetsAt * 1000 - Date.now()) / 60000));
  const left = mins >= 1440 ? `${Math.floor(mins / 1440)}일 ${Math.floor((mins % 1440) / 60)}시간 후`
    : mins >= 60 ? `${Math.floor(mins / 60)}시간 ${mins % 60}분 후` : `${mins}분 후`;
  return `초기화 ${when} (${left})`;
}

export default class AgentUsage extends View {
  init(_props, cx) {
    this.handle = cx.focus_handle();
    this.report = null; this.error = null; this.busy = false; this.updatedAt = null;
    this.all = localStorage.getItem("filter") === "all";
    this.watching = new Set(); this.watchedFiles = new Map(); this.fingerprints = new Map();
    this.lastWatchRefresh = 0; this.watchTrailing = false; this.watchDeadline = 0;
    this.generation = 0; this.rerun = false; this.tick = 0;
    this.paths = { binary: `${home()}/.local/bin/usagebar`, configDir: `${home()}/.config/agent-usage` };
    cx.spawn(async (cx) => {
      try {
        const local = JSON.parse((await readTextFile(`${appHome()}/mods/agent-usage/local.json`)) ?? "{}");
        this.paths = { ...this.paths, ...local };
      } catch { /* defaults */ }
      this.refresh(cx);
    });
    cx.timer.every(VISIBLE_MS, (cx) => {
      this.tick += 1;
      if (shown() || this.tick % HIDDEN_EVERY === 0) this.refresh(cx);
    });
    // No one-shot timer in the host. This tick launches a trailing watch refresh
    // once its debounce deadline has passed, without bypassing the hidden cadence.
    cx.timer.every(WATCH_DEBOUNCE_MS, (cx) => this.pumpWatch(cx));
  }

  usagebar(args) {
    return exec("/usr/bin/env", [`HERDR_PLUGIN_CONFIG_DIR=${this.paths.configDir}`, this.paths.binary, ...args]);
  }

  // A filter change invalidates a collect. A slow same-selection refresh still
  // publishes, then the single queued rerun runs from finally.
  refresh(cx) {
    if (this.busy && Date.now() - this.busySince > BUSY_TIMEOUT_MS) {
      this.generation += 1; this.busy = false; // abandon the hung collect
    }
    const token = this.generation;
    if (this.busy) { this.rerun = true; return; }
    this.busy = true; this.busySince = Date.now(); this.rerun = false;
    const wantAll = this.all;
    const panesArg = JSON.stringify(openPanes(agents(), panes()));
    cx.spawn(async (cx) => {
      let stale = () => token !== this.generation || wantAll !== this.all;
      try {
        const r = await this.usagebar(["collect", "--format", "v1", ...(wantAll ? ["--all"] : []), "--panes", panesArg]);
        if (r.code !== 0) throw new Error((r.stderr || r.stdout).trim() || `usagebar exited ${r.code}`);
        const report = JSON.parse(r.stdout);
        if (report.version !== 1) throw new Error(`unsupported usagebar report version ${report.version}`);
        if (stale()) return;
        this.report = keepWindows(this.report, report); this.error = null; this.updatedAt = Date.now();
        this.watch(report, cx);
      } catch (e) {
        if (stale()) return;
        this.error = errorText(e?.message ?? e, this.paths.binary, home());
      } finally {
        if (token === this.generation) this.busy = false;
        if (this.rerun && !this.busy) this.refresh(cx);
        else this.pumpWatch(cx);
        cx.notify();
      }
    });
    cx.notify();
  }

  // Hidden watches wait for the 60 s timer. Visible ones refresh, coalescing
  // while a collect is in flight or inside the debounce window without dropping the last one.
  requestWatchRefresh(cx) {
    if (!shown()) return;
    const now = Date.now();
    // A busy collect holds a watch event to the debounce deadline, so an early finish cannot rerun it.
    if (this.busy || now - this.lastWatchRefresh < WATCH_DEBOUNCE_MS) {
      this.watchTrailing = true;
      this.watchDeadline = this.lastWatchRefresh + WATCH_DEBOUNCE_MS;
      return;
    }
    this.lastWatchRefresh = now;
    this.watchTrailing = false;
    this.refresh(cx);
  }

  pumpWatch(cx) {
    if (!this.watchTrailing || this.busy || !shown() || Date.now() < this.watchDeadline) return;
    this.watchTrailing = false;
    this.lastWatchRefresh = Date.now();
    this.refresh(cx);
  }

  // Parent folders of exact cache files, plus Codex sessions trees.
  // A folder that can't be watched just leaves the timer in charge.
  watch(report, cx) {
    const files = Array.isArray(report?.watchFiles) ? report.watchFiles : [];
    const dirs = Array.isArray(report?.watchDirs) ? report.watchDirs : [];
    const parents = new Set();
    for (const file of files) {
      if (!file) continue;
      const parent = parentDir(file);
      parents.add(parent);
      const group = this.watchedFiles.get(parent) ?? new Set();
      group.add(file);
      this.watchedFiles.set(parent, group);
      this.armFiles(parent, cx);
    }
    for (const dir of dirs) {
      if (dir && !parents.has(dir)) this.armDir(dir, cx);
    }
  }

  armFiles(parent, cx) {
    if (this.watching.has(parent)) return;
    this.watching.add(parent);
    cx.spawn(async (cx) => {
      try {
        await this.seedFingerprints(parent);
        if (await this.fingerprintsChanged(parent)) this.requestWatchRefresh(cx);
        for (;;) {
          await watchFolder(parent);
          if (await this.fingerprintsChanged(parent)) this.requestWatchRefresh(cx);
        }
      } catch { this.watching.delete(parent); }
    });
  }

  armDir(dir, cx) {
    const key = `dir:${dir}`;
    if (this.watching.has(key)) return;
    this.watching.add(key);
    cx.spawn(async (cx) => {
      try {
        for (;;) {
          await watchFolder(dir);
          this.requestWatchRefresh(cx);
        }
      } catch { this.watching.delete(key); }
    });
  }

  async seedFingerprints(parent) {
    for (const file of this.watchedFiles.get(parent) ?? []) this.fingerprints.set(file, await readTextFile(file));
  }

  async fingerprintsChanged(parent) {
    let changed = false;
    for (const file of this.watchedFiles.get(parent) ?? []) {
      const next = await readTextFile(file);
      if (next !== this.fingerprints.get(file)) { this.fingerprints.set(file, next); changed = true; }
    }
    return changed;
  }

  render(cx) {
    const t = theme(), now = Date.now(), groups = groupAccounts(this.report);
    const count = groups.reduce((n, g) => n + g.members.length, 0);
    return v_flex().id("agent-usage").size_full().min_h(0).rounded(10).overflow_hidden().bg(t.background).border_1().border_color(t.border)
      .text_color(t.foreground).text_size(13).track_focus(this.handle)
      .on_mouse_down("left", () => this.handle.focus())
      .on_key_down((e, cx) => { if (e.key === "r") { this.refresh(cx); cx.stop_propagation(); } })
      .child(this.header(t, count, cx))
      .when(Boolean(this.error), (el) => el.child(div().px(14).py(6).text_size(11.5).text_color(t.ansi1).border_b(1).border_color(t.border).child(this.error)))
      .child(count === 0 ? this.empty(t) : v_flex().id("agent-usage-list").flex_1().min_h(0).overflow_y_scrollbar()
        .children(groups.flatMap((g) => g.members.map((p) => this.compactRow(p, g, t))))
        .when((this.report?.lowCachePanes ?? []).length > 0, (el) => el.child(div().px(14).py(8).text_size(11.5).text_color(t.ansi1)
          .child(lowCacheText(this.report)))))
      ;
  }

  header(t, count, cx) {
    return h_flex().h(42).flex_none().px(14).gap(8).items_center().border_b(1).border_color(t.border)
      .child(div().font_semibold().child("에이전트 사용량"))
      .when(count > 0, (el) => el.child(div().px(5).py(1).rounded(4).border_1().border_color(t.border).text_size(10).text_color(t.muted)
        .child(`계정 ${count}개`)))
      .child(div().flex_1())
      .child(div().id("refresh").size(26).flex().items_center().justify_center().rounded(6).cursor_pointer()
        .hover((st) => st.bg(t.hover)).tooltip("새로고침 (r)")
        .on_click((_e, cx) => this.refresh(cx))
        .child(svg("mods/agent-usage/icons/refresh-cw.svg").size(14).text_color(this.busy ? t.dim : t.foreground)));
  }

  icon(family, t, size = 16) {
    const f = FAMILIES[family];
    if (!f) return div().size(size).flex_none();
    return f.tint ? svg(f.icon).size(size).flex_none().text_color(t.foreground) : image(f.icon).size(size).flex_none();
  }

  compactRow(p, g, t) {
    const bands = bandColors(t);
    const name = compactName(p, g);
    const mono = monoFont();
    return h_flex().h(30).px(14).gap(8).items_center().when(p.status === "stale", (el) => el.opacity(0.45))
      .child(this.icon(g.family, t))
      .child(div().flex_1().min_w(0).truncate().text_color(t.muted).child(name))
      .children(p.windows.map((w) => h_flex().gap(4).items_center().flex_none().tooltip(resetText(w))
        .child(div().font_family(mono).text_size(11.5).text_color(t.dim).child(w.tag))
        .child(div().w(18).h(6).rounded(3).bg(bands[w.band] + "26").child(div().h_full().rounded(3).bg(bands[w.band]).w(fillWidth(w))))
        .child(div().w(34).text_right().text_size(12).text_color(bands[w.band]).child(`${w.displayPercent}%`))))
      .when(p.windows.some((w) => w.runOut?.text), (el) => el.child(div().text_size(12).text_color(t.ansi1).child("⚠")))
      .when(!p.windows.length, (el) => el.child(div().text_size(11.5).text_color(t.dim)
        .child(compactPlaceholder(p))));
  }

  empty(t) {
    const title = emptyStateTitle(this.report, this.error, this.all);
    return v_flex().flex_1().min_h(0).items_center().justify_center().gap(6).px(24)
      .child(div().font_semibold().text_size(14).child(title))
      ;
  }

}
