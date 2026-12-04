// The Run page of the side panel, as IntelliJ's Run/Debug: each run configuration (~/.config/herdr-app/run-configs.json)
// shows its state with ▶ Run, 🐞 Debug (when it names a debug command) and ■ Stop. Runs that match no configuration
// are listed below. The selected run's output is its terminal's, or the tail of its configuration's log file.
//
// run-configs.json: [ { "name", "cwd", "command", "debug"?: "command", "log"?: "file" } ]
// A run is a herdr-core terminal labelled herdr.kind=run, herdr.name=<name>, herdr.space=<space>, herdr.mode=run|debug.
import { View, div } from "gpui-kit";
import { v_flex, h_flex, InputState, Input } from "gpui-base";
import { exec, spaces, theme } from "herdr";

const LOG_LINES = 400;
// The Spring profile a configuration starts with: `spring.profiles.active=<profiles>` in its command.
const PROFILE_RE = /(spring\.profiles\.active=)([^\s'"]+)/;
const profileOf = (c) => c.profile ?? c.command?.match(PROFILE_RE)?.[2] ?? null;
const CONFIG_FILE = "$HOME/.config/herdr-app/run-configs.json";

// herdr-core's commands, and shell commands, through a login shell (the PATH of the user's tools).
const hc = (args) => exec("sh", ["-lc", 'hc "$@"', "hc", ...args]).catch(() => null);
const sh = (script, args = []) => exec("sh", ["-lc", script, "sh", ...args]).catch(() => null);

export default class RunPanel extends View {
  init(_args, cx) {
    this.configs = [];
    this.runs = [];        // this space's runs: { address, name, mode, state }
    this.meta = {};        // address -> { name, mode, space }, read once per run (labels never change)
    this.selected = null;  // the selected run's address
    this.log = "";
    this.error = null;
    this.signature = "";   // what was last drawn, so an unchanged refresh doesn't redraw
    this.form = null;      // the "+ Add" form while it is open: input states for name, folder, command, debug
    this.formError = null;
    cx.spawn(async (cx) => { await this.refreshAll(); cx.notify(); });
    cx.timer.every(3000, async (cx) => { await this.refreshAll(); this.redrawIfChanged(cx); });
    cx.timer.every(1500, async (cx) => { await this.refreshLog(); this.redrawIfChanged(cx); });
  }

  spaceName() { return spaces().find((s) => s.active)?.name ?? null; }
  // herdr.space labels take the space's id (sp...), not its name: an unknown id makes Herdr create a new space.
  spaceId() { return spaces().find((s) => s.active)?.id ?? null; }

  redrawIfChanged(cx) {
    const sig = JSON.stringify([this.configs, this.runs, this.selected, this.log, this.error]);
    if (sig !== this.signature) { this.signature = sig; cx.notify(); }
  }

  async refreshAll() {
    await this.loadConfigs();
    await this.refreshList();
  }

  async loadConfigs() {
    const r = await sh(`cat "${CONFIG_FILE}" 2>/dev/null || echo "[]"`);
    try { this.configs = JSON.parse(r?.stdout || "[]"); this.configError = null; }
    catch { this.configs = []; this.configError = "run-configs.json is not valid JSON"; }
  }

  async refreshList() {
    const r = await hc(["ls", "--all", "--label", "herdr.kind=run", "--json"]);
    if (!r || r.code !== 0) { this.error = "herdr-core is not reachable"; return; }
    this.error = null;
    const space = this.spaceName();
    const spaceId = this.spaceId();
    const runs = [];
    for (const t of JSON.parse(r.stdout).terminals ?? []) {
      if (!this.meta[t.address]) {
        const g = await hc(["get", "--json", t.address]);
        let labels = {};
        try { labels = JSON.parse(g.stdout).labels ?? {}; } catch {}
        this.meta[t.address] = { name: labels["herdr.name"] ?? t.address, mode: labels["herdr.mode"] ?? "run", space: labels["herdr.space"] ?? null, where: t.where ?? null };
      }
      const m = this.meta[t.address];
      const mine = (spaceId && m.space === spaceId) || (space && (m.space === space || (m.where ?? "").startsWith(`${space} /`)));
      if (mine) runs.push({ address: t.address, name: m.name, mode: m.mode, state: t.state });
    }
    this.runs = runs;
    if (!runs.some((t) => t.address === this.selected)) this.selected = runs.find((t) => t.state === "live")?.address ?? runs[0]?.address ?? null;
  }

  // The run a configuration has going now (the newest live one with its name), if any.
  liveRun(name) { return this.runs.find((r) => r.name === name && r.state === "live") ?? null; }

  // The selected run's output: the tail of its configuration's log file when it names one, else its terminal.
  async refreshLog() {
    const run = this.runs.find((r) => r.address === this.selected);
    if (!run) { this.log = ""; return; }
    const cfg = this.configs.find((c) => c.name === run.name);
    if (cfg?.log) {
      const r = await sh(`tail -n ${LOG_LINES} "$1"`, [cfg.log]);
      this.log = r ? (r.code === 0 ? r.stdout.replace(/\s+$/, "") : `Cannot read ${cfg.log}`) : this.log;
      return;
    }
    const r = await hc(["read", "--lines", String(LOG_LINES), run.address]);
    if (r && r.code === 0) this.log = r.stdout.replace(/\s+$/, "");
  }

  // Starts a configuration in run or debug mode: its command in its folder, in a login shell, labelled for this page.
  async start(cfg, mode, cx) {
    // The list may be a few seconds old: look again before starting, so a second press doesn't start a second copy
    // (it would fail on the port the first one holds).
    await this.refreshList();
    if (this.liveRun(cfg.name)) { this.error = `${cfg.name} is already running`; cx.notify(); return; }
    const command = mode === "debug" ? cfg.debug : cfg.command;
    await sh('cd "$1" && hc run --bg --outlive-parent --label herdr.kind=run --label "herdr.name=$2" --label "herdr.space=$4" --label "herdr.mode=$5" -- sh -lc "$3"',
      [cfg.cwd, cfg.name, command, this.spaceId() ?? "", mode]);
    await this.refreshList();
    this.selected = this.liveRun(cfg.name)?.address ?? this.selected;
    cx.notify();
  }

  // Removes a finished run from herdr-core, so it stops showing here.
  async remove(address, cx) {
    await hc(["rm", address]);
    if (this.selected === address) this.selected = null;
    await this.refreshList();
    cx.notify();
  }

  async stop(address, cx) {
    await hc(["kill", address]);
    await this.refreshList();
    cx.notify();
  }

  // "+ Add": a form for a new configuration, saved to run-configs.json (IntelliJ's Add configuration).
  // cfg: the configuration to edit (its form is filled in); none: a new one.
  openForm(cx, cfg = null) {
    const v = (x) => InputState.new({ value: x ?? "" });
    this.form = {
      editing: cfg?.name ?? null,
      name: InputState.new({ value: cfg?.name ?? "", placeholder: "e.g. frontend-dev" }),
      cwd: InputState.new({ value: cfg?.cwd ?? "", placeholder: "e.g. ~/projects/my-frontend" }),
      command: v(cfg?.command),
      debug: InputState.new({ value: cfg?.debug ?? "", placeholder: "optional, e.g. NODE_OPTIONS=--inspect pnpm run dev" }),
      profile: InputState.new({ value: (cfg && profileOf(cfg)) ?? "", placeholder: "optional, e.g. local-hynix,oracledb" }),
    };
    this.formError = null;
    cx.notify();
  }

  closeForm(cx) { this.form = null; this.formError = null; cx.notify(); }

  async saveForm(cx) {
    const f = this.form;
    if (!f) return;
    const v = (k) => f[k].value().trim();
    const name = v("name"), cwd = v("cwd"), debug = v("debug"), profile = v("profile");
    let command = v("command");
    if (this.configError) { this.formError = "run-configs.json is not valid JSON; fix it first."; return cx.notify(); }
    if (!name || !cwd || !command) { this.formError = "Name, folder and command are needed."; return cx.notify(); }
    if (this.configs.some((c) => c.name === name && c.name !== f.editing)) { this.formError = `A configuration named "${name}" already exists.`; return cx.notify(); }
    // A new profile rewrites `spring.profiles.active=` in the command and the debug command, so the run uses it.
    let debugCmd = debug;
    const hasProfile = PROFILE_RE.test(command);
    if (profile && hasProfile && profile !== command.match(PROFILE_RE)[2]) {
      command = command.replace(PROFILE_RE, `$1${profile}`);
      if (debugCmd) debugCmd = debugCmd.replace(PROFILE_RE, `$1${profile}`);
    }
    const entry = { name, cwd, command, ...(debugCmd ? { debug: debugCmd } : {}),
      ...(profile && !PROFILE_RE.test(command) ? { profile } : {}) };
    const next = f.editing
      ? this.configs.map((c) => (c.name === f.editing ? entry : c))
      : [...this.configs, entry];
    const r = await sh(`mkdir -p "$HOME/.config/herdr-app" && printf '%s\\n' "$1" > "${CONFIG_FILE}"`, [JSON.stringify(next, null, 2)]);
    if (!r || r.code !== 0) { this.formError = "Could not write run-configs.json."; return cx.notify(); }
    this.configs = next;
    this.form = null;
    this.formError = null;
    cx.notify();
  }

  renderForm(t) {
    const f = this.form;
    const field = (label, key) => v_flex().gap(3).children([
      div().text_size(10.5).text_color(t.dim).child(label),
      Input.new(f[key]).h(24).px(6).rounded(5).border_1().border_color(t.border).bg(t.background).text_size(12),
    ]);
    return v_flex().px(10).py(8).gap(6).border_b_1().border_color(t.border).children([
      div().font_semibold().child(f.editing ? `Edit ${f.editing}` : "New configuration"),
      field("Name", "name"),
      field("Folder", "cwd"),
      field("Command", "command"),
      field("Debug command (optional)", "debug"),
      field("Profile (optional)", "profile"),
      this.formError ? div().text_size(11).text_color(t.blocked).child(this.formError) : null,
      h_flex().gap(6).children([
        div().id("run-form-save").px(8).py(3).rounded(4).text_color(t.accent).hover((s) => s.bg(t.hover))
          .on_click((_e, cx) => this.saveForm(cx)).child(f.editing ? "Save changes" : "Save"),
        div().id("run-form-cancel").px(8).py(3).rounded(4).text_color(t.dim).hover((s) => s.bg(t.hover))
          .on_click((_e, cx) => this.closeForm(cx)).child("Cancel"),
      ]),
    ].filter(Boolean));
  }

  render(cx) {
    const t = theme();
    const selected = this.runs.find((r) => r.address === this.selected);
    const named = new Set(this.configs.map((c) => c.name));
    const others = this.runs.filter((r) => !named.has(r.name));
    return v_flex().size_full().bg(t.background).text_color(t.foreground).text_size(12.5).children([
      h_flex().h(30).px(10).gap(8).items_center().border_b_1().border_color(t.border).children([
        div().flex_1().text_color(t.dim).child(this.spaceName() ?? "No space"),
        div().id("run-add").px(6).py(2).rounded(4).text_color(t.accent).hover((s) => s.bg(t.hover))
          .on_click((_e, cx) => (this.form ? this.closeForm(cx) : this.openForm(cx))).child("+ Add"),
      ]),
      this.form ? this.renderForm(t) : null,
      this.error || this.configError ? div().px(10).py(6).text_color(t.blocked).child(this.error ?? this.configError) : null,
      // Each configuration, with its run's state and its buttons.
      v_flex().flex_none().children(this.configs.map((c, i) => {
        const live = this.liveRun(c.name), mode = live?.mode;
        const on = live && live.address === this.selected;
        return v_flex().id(`cfg-${i}`).children([
          h_flex().px(10).py(6).gap(6).items_center().bg(on ? t.selected : t.background).children([
            div().w(6).h(6).rounded(3).bg(live ? t.accent : t.dim),
            div().flex_none().max_w(160).truncate().child(c.name),
            profileOf(c)
              ? div().flex_none().max_w(140).truncate().px(5).rounded(4).border_1().border_color(t.border).text_size(10.5).text_color(t.muted).child(profileOf(c))
              : null,
            div().flex_1(),
            live
              ? div().text_size(11).text_color(t.accent).child(mode === "debug" ? "debugging" : "running")
              : null,
            div().id(`cfg-edit-${i}`).px(6).py(2).rounded(4).text_color(t.dim).hover((s) => s.bg(t.hover).text_color(t.foreground))
              .on_click((_e, cx) => this.openForm(cx, c)).child("✎ Edit"),
            live
              ? div().id(`cfg-stop-${i}`).px(6).py(2).rounded(4).text_color(t.blocked).hover((s) => s.bg(t.hover))
                  .on_click((_e, cx) => this.stop(live.address, cx)).child("■ Stop")
              : [
                  div().id(`cfg-run-${i}`).px(6).py(2).rounded(4).text_color(t.accent).hover((s) => s.bg(t.hover))
                    .on_click((_e, cx) => this.start(c, "run", cx)).child("▶ Run"),
                  c.debug
                    ? div().id(`cfg-debug-${i}`).px(6).py(2).rounded(4).text_color(t.accent).hover((s) => s.bg(t.hover))
                        .on_click((_e, cx) => this.start(c, "debug", cx)).child("🐞 Debug")
                    : null,
                ],
          ].flat().filter(Boolean)),
          // Its run, under it: picking the line shows its output below.
          live
            ? h_flex().id(`cfg-run-line-${i}`).px(24).py(3).gap(8).items_center().bg(on ? t.selected : t.background)
                .hover((s) => s.bg(t.hover)).on_click((_e, cx) => { this.selected = live.address; this.refreshLog().then(() => this.redrawIfChanged(cx)); })
                .children([div().flex_1().text_size(11).text_color(t.dim).child(`${live.address} · ${mode}`)])
            : null,
        ].filter(Boolean));
      })),
      !this.configs.length && !this.configError
        ? div().px(10).py(6).text_color(t.dim).child("No run configurations. Click + Add, or edit ~/.config/herdr-app/run-configs.json")
        : null,
      // Runs that match no configuration (started by an AI or by hand).
      others.length ? div().px(10).pt(8).pb(2).text_size(11).text_color(t.dim).child("Other runs") : null,
      // A finished run can be removed: right-click it, or its ×.
      v_flex().flex_none().children(others.map((r) =>
        h_flex().id(`run-${r.address}`).px(10).py(4).gap(8).items_center()
          .bg(r.address === this.selected ? t.selected : t.background).hover((s) => s.bg(t.hover))
          .on_click((_e, cx) => { this.selected = r.address; this.refreshLog().then(() => this.redrawIfChanged(cx)); })
          .when(r.state !== "live", (el) => el.on_mouse_down("right", (_e, cx) => { cx.stop_propagation(); this.remove(r.address, cx); }))
          .children([
            div().w(6).h(6).rounded(3).bg(r.state === "live" ? t.accent : t.dim),
            div().flex_1().min_w(0).truncate().child(r.name),
            div().text_size(11).text_color(t.dim).child(r.state),
            r.state !== "live"
              ? div().id(`run-rm-${r.address}`).px(4).text_color(t.dim).hover((s) => s.text_color(t.foreground))
                  .on_click((_e, cx) => this.remove(r.address, cx)).child("×")
              : null,
          ].filter(Boolean))
      )),
      // The selected run's output, under a bar that names it, so it reads as its own part of the page.
      selected
        ? v_flex().flex_1().min_h(0).border_t_1().border_color(t.border).children([
            h_flex().h(24).px(10).gap(8).items_center().bg(t.hover).children([
              div().flex_1().min_w(0).truncate().text_size(11).text_color(t.dim).child(`Output · ${selected.name} · ${selected.mode}`),
              div().text_size(11).text_color(t.dim).child(selected.state),
            ]),
            div().id("run-log").flex_1().min_h(0).overflow_y_scrollbar().px(10).py(6).text_size(11.5).text_color(t.muted)
              .child(this.log || " "),
          ])
        : div().flex_1(),
    ].filter(Boolean));
  }
}
