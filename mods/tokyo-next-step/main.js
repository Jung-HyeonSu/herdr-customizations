import { View, div } from "gpui-kit";
import { h_flex } from "gpui-base";
import { agents, spaces, panes, terminals, keys, exec, run, window, shared, setShared, theme } from "herdr";
import { TICKET, TRUNK, ci, nextStep } from "./logic.js";

const STALE_AFTER = 3 * 60 * 1000;
// Spaces you aren't looking at are checked less often, one at a time, for the sidebar's PR badges.
const BACKGROUND_AFTER = 10 * 60 * 1000;
const RETRY_AFTER = 60 * 1000;
const RANK = { blocked: 4, done: 3, working: 2, idle: 1 };
const NO_PR = /no pull requests found|no git remotes found|point to a known GitHub host/i;
const keyOf = (spaceId, branch) => `${spaceId}\n${branch}`;

function paletteHint() {
  const mac = window()?.platform === "macos";
  const mod = { cmd: mac ? "⌘" : "Ctrl+", ctrl: mac ? "⌃" : "Ctrl+", shift: mac ? "⇧" : "Shift+", alt: mac ? "⌥" : "Alt+", option: mac ? "⌥" : "Alt+" };
  const b = keys().find((k) => k.section === "global" && k.action === "app.palette");
  const parts = b && b.keys.endsWith("--") ? [...b.keys.slice(0, -2).split("-"), "-"] : b?.keys.split("-");
  const key = parts && parts.map((p) => mod[p.toLowerCase()] ?? p.toUpperCase()).join("");
  return key ? `${key}  commands` : "commands";
}

// Folder of the space's terminal that is on the branch; the space folder otherwise.
async function checkout(space, branch) {
  const tabs = new Set(space.tabs.map((t) => t.id));
  const live = panes().filter((p) => tabs.has(p.tab) && p.cwd).sort((a, b) => (b.branch === branch) - (a.branch === branch)).map((p) => p.cwd);
  const started = terminals().filter((t) => t.labels?.["herdr.space"] === space.id && t.cwd).map((t) => t.cwd);
  for (const dir of new Set([...live, ...started, space.folder])) {
    const r = await exec("git", ["branch", "--show-current"], { cwd: dir, on: space.machine }).catch(() => null);
    if (r?.code === 0 && r.stdout.trim() === branch) return dir;
  }
  return space.folder;
}

// Worktree and PR state of a space's branch; a field left undefined could not be checked.
async function inspect(space, branch) {
  const on = space.machine, dir = await checkout(space, branch);
  // Only a missing folder counts as a removed worktree.
  const exists = await exec("test", ["-d", dir], { on }).catch(() => null);
  if (!exists) return {};
  if (exists.code !== 0) return { gone: true, pr: null };
  const dirs = await exec("git", ["rev-parse", "--git-dir", "--git-common-dir"], { cwd: dir, on }).catch(() => null);
  if (dirs?.code !== 0) return {};
  const [own, common] = dirs.stdout.trim().split("\n");
  const main = Boolean(own) && own === common;
  // Merged and closed PRs count too; an open one wins over older ones on the same branch.
  const r = await exec("gh", ["pr", "list", "--state", "all", "--head", branch, "--limit", "5", "--json", "number,state,isDraft,reviewDecision,statusCheckRollup"], { cwd: dir, on, timeout: 20000 }).catch(() => null);
  if (!r) return { main };
  if (r.code !== 0) return NO_PR.test(r.stderr) ? { main, pr: null } : { main };
  const prs = JSON.parse(r.stdout);
  const pr = prs.find((p) => p.state === "OPEN") ?? prs[0];
  return { main, pr: pr ? { ...pr, ci: ci(pr.statusCheckRollup) } : null };
}

export default class NextStep extends View {
  init(_props, cx) {
    this.facts = new Map();
    this.asked = new Map();
    this.asking = null;
    // Last known branch of each space, to recognize a worktree removed from under it.
    try { this.known = new Map(Object.entries(JSON.parse(localStorage.getItem("branches") ?? "{}"))); } catch { this.known = new Map(); }
    // Re-renders every 30 s so stale answers are checked again.
    cx.timer.every(30000, (cx) => { if (window()?.visible !== false) cx.notify(); });
    cx.timer.every(60000, (cx) => this.checkBackground(cx));
  }

  checkBackground(cx) {
    if (this.asking || window()?.visible === false) return;
    const now = Date.now();
    const due = spaces()
      .filter((s) => !s.active && s.branch && !TRUNK.test(s.branch))
      .map((s) => ({ s, key: keyOf(s.id, s.branch), at: this.facts.get(keyOf(s.id, s.branch))?.at ?? 0 }))
      .filter((x) => now - x.at > BACKGROUND_AFTER)
      .sort((a, b) => a.at - b.at)[0];
    if (due) this.ask(cx, due.key, due.s, due.s.branch, true);
  }

  // PR state per space, for other mods (the sidebar's badges): { [space id]: { branch, number, state, isDraft, ci } }.
  // Entries not checked since this copy started (a reload or layout switch) are kept while their branch holds.
  publish() {
    const before = shared("tokyo.pr") ?? {};
    const out = {};
    for (const s of spaces()) {
      const facts = s.branch && this.facts.get(keyOf(s.id, s.branch));
      const pr = facts?.pr;
      if (pr) out[s.id] = { branch: s.branch, number: pr.number, state: pr.state, isDraft: pr.isDraft, ci: pr.ci };
      else if (facts?.pr === undefined && before[s.id]?.branch === s.branch) out[s.id] = before[s.id];
    }
    if (JSON.stringify(out) !== JSON.stringify(shared("tokyo.pr") ?? {})) setShared("tokyo.pr", out);
  }

  remember(all) {
    let changed = false;
    for (const s of all) if (s.branch && this.known.get(s.id) !== s.branch) { this.known.set(s.id, s.branch); changed = true; }
    for (const id of this.known.keys()) if (!all.some((s) => s.id === id)) { this.known.delete(id); changed = true; }
    if (changed) localStorage.setItem("branches", JSON.stringify(Object.fromEntries(this.known)));
  }

  // Checks again after STALE_AFTER, or after RETRY_AFTER when the last check failed.
  ask(cx, key, space, branch, force) {
    const facts = this.facts.get(key), now = Date.now();
    const due = force || (facts?.pr !== undefined ? now - facts.at > STALE_AFTER : now - (this.asked.get(key) ?? 0) > RETRY_AFTER);
    if (this.asking || !due) return;
    this.asking = key;
    this.asked.set(key, Date.now());
    cx.spawn(async (cx) => {
      try {
        const found = await inspect(space, branch);
        this.facts.set(key, { ...found, at: Date.now() });
      } catch (e) {
        this.facts.set(key, { ...this.facts.get(key), at: Date.now(), error: `Couldn't check ${space.name}: ${e?.message ?? e}` });
      } finally {
        this.asking = null;
        this.publish();
        cx.notify();
      }
    });
  }

  render(cx) {
    const t = theme(), all = spaces(), space = all.find((s) => s.active);
    this.remember(all);
    const branch = space && (space.branch ?? this.known.get(space.id));
    let step = null, ticket = null, error = null;
    // A space that lost its branch gets a new key, so it is checked again at once.
    const key = branch && keyOf(space.id, space.branch ? branch : `${branch}\0lost`);
    if (branch && !TRUNK.test(branch)) {
      this.ask(cx, key, space, branch, false);
      const facts = this.facts.get(key) ?? {};
      error = facts.error ?? null;
      const agent = agents().filter((a) => a.space === space.id).reduce((top, a) => (RANK[a.status] > (RANK[top] ?? 0) ? a.status : top), null);
      step = nextStep({ agent, pr: facts.pr, main: facts.main, gone: facts.gone === true });
      ticket = branch.match(TICKET)?.[0] ?? space.name;
    }
    // Tinted with tokyo-queue's half of the status bar while focus mode is on.
    const focus = shared("tokyo.focus") === true;
    return h_flex().size_full().px(14).gap(6).items_center().justify_end().bg(focus ? t.accent + "1f" : "#00000000").border_t(1).border_color(focus ? t.accent + "80" : t.border).text_size(12)
      .when(Boolean(step), (e) => e
        .child(div().text_color(t.foreground).child(ticket))
        .child(div().text_color(t.dim).child("→"))
        .child(div().id("step-text").min_w(0).truncate().cursor_pointer().text_color(error ? t.blocked : step.yours ? t.accent : t.muted)
          .tooltip(error ?? `${branch} · click to refresh`).on_click((_e, cx) => this.ask(cx, key, space, branch, true)).child(step.text)))
      .child(div().id("palette").pl(10).flex_none().text_color(t.dim).on_click(() => run("app.palette")).child(paletteHint()));
  }
}
