import { View, div, svg } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { focused, panes, spaces, terminals, agents, layout, hc, exec, readTextFile, home, appHome, openOverlay, closeOverlay, notify, nextCommand, setShared, shared, props, theme } from "herdr";


// close: the keys that quit the program, which closes its popup.
const TOOLS = {
  lazygit: { label: "Git", icon: "mods/changes/changes.svg", close: ["q"] },
  review: { label: "Review", icon: "mods/workspace-chrome/git-compare.svg", close: ["esc", ":qa"] },
};
const LABEL = "tokyo-repo-popup=1";
const AVATAR = { ansi6: "#4fd6be", ansi3: "#ff966c", ansi4: "#82aaff", ansi5: "#c099ff", ansi2: "#c3e88d", ansi1: "#ff757f" };

function keycap(t, text) {
  return div().flex_none().px(5).h(16).flex().items_center().rounded(4).border_1().border_color(t.border).text_size(10).text_color(t.muted).child(text);
}

async function repoRoot(dir, on) {
  if (!dir) return null;
  const r = await exec("git", ["rev-parse", "--show-toplevel"], { cwd: dir, on }).catch(() => null);
  return r?.code === 0 ? r.stdout.trim() : null;
}

async function workingDirs(space) {
  const addresses = new Set([
    ...terminals().filter((t) => t.labels?.["herdr.space"] === space.id).map((t) => t.address),
    ...agents().filter((a) => a.space === space.id).map((a) => a.address),
  ]);
  const dirs = [];
  for (const address of addresses) {
    if (address.includes("/")) continue;
    const r = await hc(["get", address]).catch(() => null);
    if (r?.code !== 0) continue;
    const t = JSON.parse(r.stdout);
    const dir = t.foreground?.cwd ?? t.cwd;
    if (dir) dirs.push(dir);
  }
  return dirs;
}

async function branchOf(dir, on) {
  const r = await exec("git", ["branch", "--show-current"], { cwd: dir, on }).catch(() => null);
  return r?.code === 0 ? r.stdout.trim() : "";
}

async function target() {
  const f = focused(), space = spaces().find((s) => s.active);
  const on = space?.machine ?? null;
  const cwd = panes().find((p) => p.pane === f?.pane)?.cwd ?? f?.cwd;
  const root = (await repoRoot(cwd, on)) ?? (await repoRoot(space?.folder, on));
  return root ? { root, on } : null;
}

// lazygit with the Tokyo Night theme layered over the user's config; plain lazygit on remote machines.
async function lazygitArgv(on) {
  if (on) return ["lazygit"];
  const dir = (await exec("lazygit", ["--print-config-dir"]).catch(() => null))?.stdout.trim();
  const own = dir && (await exec("test", ["-f", `${dir}/config.yml`]).catch(() => null))?.code === 0 ? `${dir}/config.yml` : null;
  const files = [own, `${appHome()}/mods/tokyo-repo-popup/tokyonight_moon.yml`].filter(Boolean);
  return ["lazygit", "--use-config-file", files.join(",")];
}

// Program in the open popup; a second one is not opened while it runs.
let running = null;

async function stillRunning() {
  if (!running) return false;
  const r = await hc(["get", running]).catch(() => null);
  if (r?.code === 0 && JSON.parse(r.stdout).state === "live") return true;
  running = null;
  return false;
}

// Programs from popups that are gone; with no popup open, every labeled one is.
async function killOrphans() {
  const r = await hc(["ls", "--json", "--label", LABEL]).catch(() => null);
  if (r?.code !== 0) return;
  for (const t of JSON.parse(r.stdout).terminals ?? []) await hc(["kill", t.address]).catch(() => {});
}

// How cmd-r reviews: `review_command` in this mod's mod.json settings (any shell command), else
// the review.sh that extras/review/install.sh puts in Herdr's tools, else the author's dotfiles
// copy. With none of them the Review button stays hidden. Looked up once per load.
let review;
async function reviewCommand() {
  if (review !== undefined) return review;
  let custom = null;
  try { custom = JSON.parse((await readTextFile(`${appHome()}/mods/tokyo-repo-popup/mod.json`)) ?? "{}").settings?.review_command || null; } catch {}
  if (custom) return (review = { argv: ["sh", "-c", custom], close: [] });
  for (const path of [`${appHome()}/tools/review/review.sh`, `${home()}/.config/tmux/scripts/review.sh`]) {
    if ((await exec("test", ["-x", path]).catch(() => null))?.code === 0) return (review = { argv: [path], close: TOOLS.review.close });
  }
  return (review = null);
}

async function launch(tool, root, on) {
  if (tool === "review" && !(await reviewCommand())) {
    return notify({ title: "Review isn't set up", body: "Run extras/review/install.sh, or set review_command in mods/tokyo-repo-popup/mod.json", level: "info" });
  }
  if (tool === "review" && on) return notify({ title: "Review runs on this computer only", body: "The review setup lives on this computer", level: "info" });
  if (await stillRunning()) return;
  await killOrphans();
  const argv = tool === "review" ? review.argv : await lazygitArgv(on);
  const args = ["run", "--bg", "--json", "--rm", "--no-parent", "--label", LABEL, "--cwd", root];
  if (on) args.push("--on", on);
  const r = await hc([...args, ...argv]);
  const address = r.code === 0 ? JSON.parse(r.stdout).address : null;
  if (!address) throw new Error(r.stderr.trim() || r.stdout.trim() || `hc run exited with ${r.code}`);
  running = address;
  try { await show(tool, root, on, address); }
  catch (e) { running = null; await hc(["kill", address]).catch(() => {}); throw e; }
}

async function show(tool, root, on, address) {
  const name = root.split("/").pop(), branch = await branchOf(root, on);
  // The overlay closes when the program exits.
  openOverlay({
    kind: "dialog", modal: true, width: 0.88, height: 0.88, frame: "none",
    layout: { id: `repo-${tool}`, type: "column", background: "popover", radius: 12, shadow: "lg",
      border: { width: 1, color: "border" }, children: [
      { id: "tokyo-repo-popup-title", type: "block", size: { px: 30 }, content: { mod: "tokyo-repo-popup", props: { role: "title", tool, address, close: tool === "review" ? review.close : TOOLS[tool].close, text: [TOOLS[tool].label, on, name, branch].filter(Boolean).join(" · ") } } },
      { id: "tokyo-repo-popup-term", type: "block", content: { terminal: address } },
    ] },
  });
}

async function open(tool) {
  try {
    if (await stillRunning()) return;
    const t = await target();
    if (t) return await launch(tool, t.root, t.on);
    // Each space's repos: where the programs in its terminals are working, and its own folder.
    const repos = [];
    for (const s of spaces()) {
      const dirs = new Set([...(await workingDirs(s)), s.folder]);
      for (const dir of dirs) {
        const root = await repoRoot(dir, s.machine);
        if (root && !repos.some((r) => r.root === root && r.on === s.machine)) repos.push({ root, on: s.machine, space: s.id, branch: await branchOf(root, s.machine) });
      }
    }
    if (!repos.length) return notify({ title: "No git repository here or in any space", level: "info" });
    openOverlay({ mod: "tokyo-repo-popup", kind: "dialog", frame: "none", width: 460, height: Math.min(96 + repos.length * 34, 480), props: { role: "pick", tool, repos } });
  } catch (e) {
    notify({ title: `${TOOLS[tool].label} didn't start`, body: e?.message ?? String(e), level: "error" });
  }
}

function find(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = find(child, id);
    if (found) return found;
  }
  return null;
}

export default class RepoPopup extends View {
  // Tab bar panel buttons: only this layout's side panels, without Changes and without Files (the panel head has both).
  syncPanels() {
    const kids = (find(layout(), "panel-body")?.children ?? []).map((c) => c.id).filter((id) => id !== "changes" && id !== "files");
    if (JSON.stringify(shared("workspace.panels")) !== JSON.stringify(kids)) setShared("workspace.panels", kids);
  }

  init(initial, cx) {
    this.role = (initial ?? props() ?? {}).role ?? "buttons";
    if (this.role === "pick") {
      this.at = 0;
      this.handle = cx.focus_handle();
      this.handle.focus();
      cx.timer.after(100, () => this.handle.focus());
    }
    if (this.role !== "buttons") return;
    this.syncPanels();
    cx.spawn(async (cx) => { await reviewCommand(); cx.notify(); });
    cx.spawn(async (cx) => {
      for (;;) {
        const c = await nextCommand();
        if (c in TOOLS) await open(c);
        cx.notify();
      }
    });
  }

  async close() {
    const address = this.role === "title" ? (props() ?? {}).address : null;
    if (!address) return;
    if (running === address) running = null;
    await hc(["kill", address]).catch(() => {});
  }

  pick(p, r) {
    closeOverlay(p.overlay);
    launch(p.tool, r.root, r.on).catch((e) => notify({ title: `${TOOLS[p.tool].label} didn't start`, body: e?.message ?? String(e), level: "error" }));
  }

  // Repo chooser when the focused terminal isn't in a git folder: the repos the spaces work in.
  renderPick(t, p) {
    const all = spaces(), colors = shared("space.colors") ?? {};
    const avatar = (id) => {
      const w = all.find((s) => s.id === id), c = colors[id] ?? "ansi6";
      return h_flex().size(18).flex_none().rounded(6).items_center().justify_center().bg(c.startsWith("#") ? c : (AVATAR[c] ?? t[c]))
        .text_size(10).font_bold().text_color("#1b1d2b").child([...(w?.name ?? "?")][0].toUpperCase());
    };
    const row = (r, i) => h_flex().id(`repo-${i}`).h(32).px(10).gap(10).items_center().rounded(6).cursor_pointer()
      .when(i === this.at, (e) => e.bg(t.selected))
      .hover((s) => s.bg(t.hover))
      .on_click(() => this.pick(p, r))
      .child(avatar(r.space))
      .child(div().flex_none().text_size(13).text_color(t.foreground).child(r.root.split("/").pop()))
      .child(div().flex_1().min_w(0).truncate().text_size(11).text_color(t.dim).child(r.branch || r.root));
    return v_flex().id("repo-pick").track_focus(this.handle).size_full().p(10).gap(6)
      .bg(t.popover).rounded(12).border_1().border_color(t.border).shadow_lg().text_color(t.foreground)
      .on_key_down((e, cx) => {
        const n = p.repos.length;
        if (e.key === "escape") closeOverlay(p.overlay);
        else if (e.key === "down") this.at = (this.at + 1) % n;
        else if (e.key === "up") this.at = (this.at + n - 1) % n;
        else if (e.key === "enter") this.pick(p, p.repos[this.at]);
        else return;
        cx.stop_propagation();
        cx.notify();
      })
      .child(h_flex().px(10).h(24).gap(6).items_center().text_size(12).text_color(t.muted)
        .child(svg(TOOLS[p.tool].icon).size(13)).child(`Not in a git folder. Open ${TOOLS[p.tool].label} in:`))
      .child(v_flex().flex_1().min_h(0).gap(2).children(p.repos.map(row)))
      .child(h_flex().px(10).pt(8).gap(14).border_t(1).border_color(t.border).text_size(11).text_color(t.dim)
        .children([["↑↓", "move"], ["↵", "open"], ["esc", "close"]].map(([k, what]) => h_flex().gap(6).items_center().child(keycap(t, k)).child(what))));
  }

  render() {
    const t = theme(), p = props() ?? {};
    if (this.role === "title") {
      const keys = (p.close ?? TOOLS[p.tool].close).flatMap((k, i) => (i ? [div().text_color(t.dim).child("/"), keycap(t, k)] : [keycap(t, k)]));
      return h_flex().size_full().px(12).items_center().gap(8).bg(t.surface).border_b(1).border_color(t.border).text_size(12)
        .child(svg(TOOLS[p.tool].icon).size(13)).child(div().truncate().text_color(t.foreground).child(p.text ?? ""))
        .child(div().flex_1()).when(keys.length > 0, (e) => e.child(h_flex().gap(5).items_center().text_size(11).text_color(t.dim).children(keys).child("close")));
    }
    if (this.role === "pick") return this.renderPick(t, p);
    this.syncPanels();
    const button = (tool) => h_flex().id(`tokyo-repo-popup-${tool}`).h(26).px(8).gap(5).flex_none().items_center().rounded(6)
      .text_size(12).text_color(t.muted).hover((s) => s.bg(t.hover))
      .on_click((_e, cx) => cx.spawn(async () => { await open(tool); }))
      .child(svg(TOOLS[tool].icon).size(14)).child(TOOLS[tool].label);
    return h_flex().size_full().pr(4).gap(3).items_center().justify_end().border_b(1).border_color(t.border)
      .child(button("lazygit")).when(Boolean(review), (e) => e.child(button("review")));
  }
}
