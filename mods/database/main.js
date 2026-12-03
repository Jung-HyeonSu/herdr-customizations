// Databases: a panel for browsing and editing MySQL/MariaDB and Oracle tables, in the side panel
// (the Databases page, opened from the surface menu). Add a connection with "+ New connection".
//
// Each connection opens as a tree: schemas, then tables and views. A table's rows are browsed a page at
// a time and can be edited when it has a primary key (double-click a cell; Enter saves, Esc cancels,
// NULL sets NULL). The Console runs any SQL (Cmd+Enter) against the connection last opened.
//
// Passwords are not saved: they are asked for when a connection opens, and kept in this window's memory.
// The engines are spoken to through mysql and sqlplus/sqlcl (engine.js).
import { View, div } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, TextareaState, Textarea } from "gpui-base";
import { theme, props, closeOverlay, shared, setShared } from "herdr";
import { query, loadPassword, savePassword, forgetPassword } from "./engine.js";
import {
  schemasSql, tablesSql, columnsSql, browseSql, updateRowSql, deleteSql, insertSql,
} from "./sql.js";

const PAGE = 200;
const CELL_W = 170;
const SHOWN = 500;            // rows drawn at once; the rest need a page
const ENGINE_NAME = { mysql: "MySQL", oracle: "Oracle" };

export default class Databases extends View {
  init(_args, cx) {
    this.sources = [];
    this.manual = loadManual();   // connections typed in here (no passwords)
    this.form = null;             // the "New connection" form's inputs
    this.passwords = new Map();   // source id -> password, this window only
    this.sessions = new Map();    // source id -> { status, error, schemas, tables: Map(schema -> { list, error }) }
    this.openConns = new Set();
    this.openSchemas = new Set(); // "id|schema"
    this.askPw = null;            // source id waiting for its password
    this.pwState = null;
    this.activeId = null;         // the connection the Console runs on
    this.tab = "data";            // "data" | "console"
    this.grid = null;             // see openTable
    this.metaCache = new Map();   // table key -> its columns, read once
    this.cellState = null;
    this.sql = TextareaState.new({ value: "SELECT 1;", rows: 6 });
    this.result = null;           // Console result: { columns, rows, message } or { error }
    this.notice = null;           // status line text
    this.handle = cx.focus_handle();
    this.sources = this.manual.map(manualSource);
  }

  // ---- data sources ----

  source(id) { return this.sources.find((x) => x.id === id) ?? null; }

  openForm(cx) {
    const engine = "mysql";
    this.form = {
      engine, mode: "service",
      name: InputState.new({ value: "" }),
      host: InputState.new({ value: "localhost" }),
      port: InputState.new({ value: "3306" }),
      database: InputState.new({ value: "" }),
      user: InputState.new({ value: "" }),
      error: null,
    };
    cx.notify();
  }

  setEngine(engine, cx) {
    if (!this.form) return;
    this.form.engine = engine;
    this.form.port.set_value(engine === "oracle" ? "1521" : "3306");
    cx.notify();
  }

  setMode(mode, cx) {
    if (!this.form) return;
    this.form.mode = mode;
    cx.notify();
  }

  saveForm(cx) {
    const f = this.form;
    if (!f) return;
    const v = (k) => f[k].value().trim();
    const host = v("host"), port = v("port") || (f.engine === "oracle" ? "1521" : "3306");
    if (!host) { f.error = "Host is required"; return cx.notify(); }
    const name = v("name") || `${host}:${port}`;
    this.manual = [...this.manual, { id: `manual-${Date.now()}`, name, engine: f.engine, host, port, database: v("database") || null, mode: f.mode, user: v("user") || null }];
    saveManual(this.manual);
    this.form = null;
    this.sources = this.manual.map(manualSource);
    cx.notify();
  }

  removeManual(src, cx) {
    forgetPassword(src.id);
    this.manual = this.manual.filter((m) => m.id !== src.id);
    saveManual(this.manual);
    this.sessions.delete(src.id); this.passwords.delete(src.id); this.openConns.delete(src.id);
    if (this.grid?.conn.id === src.id) this.grid = null;
    if (this.activeId === src.id) this.activeId = null;
    this.sources = this.manual.map(manualSource);
    cx.notify();
  }

  // ---- connections ----

  // A connection typed in the panel: the same shape as an IntelliJ one, so the rest needs no branch.
  drawForm(t, cx) {
    const f = this.form;
    const field = (label, key, width) => v_flex().gap(3).children([
      div().text_size(10.5).text_color(t.dim).child(label),
      Input.new(f[key]).h(24).px(6).rounded(5).border_1().border_color(t.input).bg(t.background).text_size(12),
    ]);
    const engineBtn = (id, label, which, isMode = false) => {
      const on = isMode ? f.mode === which : f.engine === which;
      return h_flex().id(id).h(22).px(8).items_center().rounded(5).border_1()
        .border_color(on ? t.accent : t.input).text_size(11).cursor_pointer()
        .text_color(on ? t.foreground : t.dim)
        .on_click((_e, cx) => (isMode ? this.setMode(which, cx) : this.setEngine(which, cx))).child(label);
    };
    return v_flex().px(10).py(8).gap(6).border_b_1().border_color(t.border).children([
      div().font_semibold().child("New connection"),
      h_flex().gap(6).children([engineBtn("db-new-mysql", "MySQL / MariaDB", "mysql"), engineBtn("db-new-oracle", "Oracle", "oracle")]),
      field("Name", "name"),
      field("Host", "host"),
      field("Port", "port"),
      f.engine === "oracle" ? h_flex().gap(6).children([
        engineBtn("db-new-service", "Service name", "service", true),
        engineBtn("db-new-sid", "SID", "sid", true),
      ]) : null,
      field(f.engine === "oracle" ? (f.mode === "sid" ? "SID (e.g. XE)" : "Service name (e.g. XEPDB1)") : "Database (optional)", "database"),
      field("User", "user"),
      f.error ? div().text_size(11).text_color(t.blocked).child(f.error) : null,
      div().text_size(10.5).text_color(t.dim).child("The password is asked when you connect. It is not saved."),
      h_flex().gap(6).justify_end().children([
        btn2(t, "db-form-cancel", "Cancel", (cx) => { this.form = null; cx.notify(); }, true),
        btn2(t, "db-form-save", "Save", (cx) => this.saveForm(cx), true),
      ]),
    ].filter(Boolean));
  }

  // A connection row: open it (asks for its password the first time), or close it.
  // A connection row: when it is connected, its button closes or opens the tree. When it is not, the row asks
  // for the password (every time it is not connected, so a row left open after a failure still gets its field).
  toggleConn(src, cx) {
    return cx.spawn(async (cx) => {
    if (src.unsupported) { this.notice = `${src.name}: ${src.url ?? "no URL"} is not MySQL/MariaDB or Oracle`; return cx.notify(); }
    const connected = this.sessions.get(src.id)?.status === "ok";
    if (connected && this.openConns.has(src.id)) { this.openConns.delete(src.id); return cx.notify(); }
    this.openConns.add(src.id);
    if (!connected) {
      if (!this.passwords.has(src.id)) {
        const saved = await loadPassword(src.id);
        if (!saved) return this.askFor(src, cx);
        this.passwords.set(src.id, saved);
      }
      await this.connect(src, cx);
    }
    cx.notify();
    });
  }

  askFor(src, cx) {
    this.askPw = src.id;
    this.pwState = InputState.new({ placeholder: `Password for ${src.user ?? src.name}` });
    this.pwState.set_masked(true);
    this.pwState.on("submit", (_e, cx) => this.submitPassword(cx));
    this.pwState.focus();
    cx.notify();
  }

  submitPassword(cx) {
    try {
      const src = this.source(this.askPw);
      // Enter reaches here twice (the input's submit and the key handler); the second call finds the field already taken and does nothing.
      if (!src || !this.pwState) return;
      const pw = this.pwState.value();
      this.passwords.set(src.id, pw);
      this.askPw = null; this.pwState = null;
      this.connect(src, cx);
    } catch (e) {
      this.notice = `Connect failed in the panel: ${e?.message ?? e}`;
      cx.notify();
    }
  }

  // Reads the schemas: the test of the connection. A wrong password is forgotten so it is asked again.
  connect(src, cx) {
    return cx.spawn(async (cx) => {
    this.notice = `Connecting to ${src.name}…`;
    this.sessions.set(src.id, { status: "connecting", schemas: [], tables: new Map() });
    this.activeId = src.id;
    cx.notify();
    const r = await query(src, this.passwords.get(src.id) ?? "", schemasSql(src.engine));
    if (r.error) {
      this.passwords.delete(src.id);
      if (/ORA-01017|Access denied|ERROR 1045|invalid username/i.test(r.error)) await forgetPassword(src.id);
      this.sessions.set(src.id, { status: "error", error: r.error, schemas: [], tables: new Map() });
      this.notice = `${src.name}: ${r.error.split("\n")[0]}`;
    } else {
      this.sessions.set(src.id, { status: "ok", schemas: r.rows.map((x) => x[0]), tables: new Map() });
      this.notice = `Connected to ${src.name}`;
      await savePassword(src.id, this.passwords.get(src.id) ?? "");
    }
    cx.notify();
    });
  }

  disconnect(src, cx) {
    this.sessions.delete(src.id); this.passwords.delete(src.id); this.openConns.delete(src.id);
    for (const k of [...this.openSchemas]) if (k.startsWith(`${src.id}|`)) this.openSchemas.delete(k);
    if (this.grid?.conn.id === src.id) this.grid = null;
    if (this.activeId === src.id) this.activeId = null;
    cx.notify();
  }

  toggleSchema(src, schema, cx) {
    return cx.spawn(async (cx) => {
    const key = `${src.id}|${schema}`;
    if (this.openSchemas.has(key)) { this.openSchemas.delete(key); return cx.notify(); }
    this.openSchemas.add(key);
    const s = this.sessions.get(src.id);
    if (s && !s.tables.has(schema)) {
      cx.notify();
      const r = await query(src, this.passwords.get(src.id) ?? "", tablesSql(src.engine, schema));
      s.tables.set(schema, r.error ? { list: [], error: r.error } : { list: r.rows.map((x) => ({ name: x[0], type: x[1] })) });
    }
    cx.notify();
    });
  }

  // ---- table browsing and editing ----

  // grid: the table on screen. `rows` are { vals, where, draft?, deleted? }; `where` is the primary key's [column, value]
  // pairs as read. `draft` holds edits not saved yet, `pending` is a new row being typed in (undefined = not given).
  openTable(src, schema, table, cx) {
    return cx.spawn(async (cx) => {
      this.activeId = src.id;
      this.tab = "data";
      const g = this.grid = { conn: src, schema, table, cols: [], pk: [], rows: [], offset: 0, error: null, busy: true, pending: null, editing: null, armed: null };
      cx.notify();
      const key = `${src.id}|${schema}|${table}`;
      if (!this.metaCache.has(key)) {
        const meta = await query(src, this.passwords.get(src.id) ?? "", columnsSql(src.engine, schema, table));
        if (this.grid !== g) return;
        if (meta.error) { g.error = meta.error; g.busy = false; return cx.notify(); }
        this.metaCache.set(key, meta.rows.map((r) => ({ name: r[0], type: r[1], pk: r[2] === "1" })));
      }
      g.cols = this.metaCache.get(key);
      g.pk = g.cols.filter((c) => c.pk).map((c) => c.name);
      await this.browse(g, 0, cx);
    });
  }

  browse(g, offset, cx) {
    return cx.spawn(async (cx) => {
    g.busy = true; g.armed = null; g.editing = null; cx.notify();
    const r = await query(g.conn, this.passwords.get(g.conn.id) ?? "", browseSql(g.conn.engine, g.schema, g.table, offset, PAGE));
    if (this.grid !== g) return;
    g.busy = false;
    g.offset = offset;
    if (r.error) { g.error = r.error; g.rows = []; }
    else {
      g.error = null;
      // The columns come in table order; a result the engine names differently keeps the table's.
      g.rows = r.rows.map((vals) => {
        const byName = g.cols.map((c) => { const i = r.columns.indexOf(c.name); return i >= 0 ? vals[i] : null; });
        return { vals: byName, where: g.pk.map((n) => [n, byName[g.cols.findIndex((c) => c.name === n)]]) };
      });
    }
    cx.notify();
    });
  }

  editable(g) { return g && g.pk.length > 0; }

  startEdit(g, r, c, cx) {
    if (r !== -1 && !this.editable(g)) return;
    const row = r === -1 ? null : g.rows[r];
    const cur = r === -1 ? g.pending.vals[c] : row.draft && c in row.draft ? row.draft[c] : row.vals[c];
    this.cellState = InputState.new({ value: cur === null || cur === undefined ? "" : String(cur) });
    this.cellState.on("submit", (_e, cx) => this.commitEdit(cx));
    g.editing = { r, c };
    g.armed = null;
    this.cellState.focus();
    cx.notify();
  }

  cancelEdit(cx) {
    if (!this.grid?.editing) return;
    this.grid.editing = null; this.cellState = null; cx.notify();
  }

  // A cell edit is kept on the row as a draft until Submit saves it.
  commitEdit(cx) {
    const g = this.grid;
    if (!g?.editing || !this.cellState) return;
    const { r, c } = g.editing;
    const raw = this.cellState.value();
    const value = raw === "NULL" ? null : raw;
    this.cellState = null; g.editing = null;
    if (r === -1) { g.pending.vals[c] = raw === "" ? undefined : value; return cx.notify(); }
    const row = g.rows[r];
    const draft = { ...(row.draft ?? {}) };
    if ((row.vals[c] ?? null) === value) delete draft[c]; else draft[c] = value;
    row.draft = Object.keys(draft).length ? draft : null;
    this.notice = "Edited. Submit saves the changes, Discard drops them.";
    cx.notify();
  }

  startNewRow(cx) {
    const g = this.grid;
    if (!this.editable(g) || g.pending) return;
    g.pending = { vals: g.cols.map(() => undefined) };
    g.armed = null;
    cx.notify();
  }

  discardNewRow(cx) { if (this.grid) { this.grid.pending = null; this.grid.editing = null; } cx.notify(); }


  // Delete takes two clicks on the row: the first arms it, the second marks it for Submit.
  deleteRow(r, cx) {
    const g = this.grid;
    if (!g || !this.editable(g)) return;
    if (g.armed !== r) { g.armed = r; return cx.notify(); }
    g.rows[r].deleted = true; g.armed = null;
    this.notice = "Row marked for delete. Submit deletes it, Discard keeps it.";
    cx.notify();
  }

  // Submit: every draft edit, delete and the new row go to the database in one transaction.
  submitChanges(cx) {
    return cx.spawn(async (cx) => {
      const g = this.grid;
      if (!g || !changeCount(g)) return;
      const eng = g.conn.engine;
      const stmts = [];
      try {
        for (const row of g.rows) {
          if (row.deleted) stmts.push(deleteSql(eng, g.schema, g.table, row.where));
          else if (row.draft) stmts.push(updateRowSql(eng, g.schema, g.table, row.where, Object.entries(row.draft).map(([c, v]) => [g.cols[Number(c)].name, v])));
        }
        if (g.pending && g.pending.vals.some((v) => v !== undefined)) stmts.push(insertSql(eng, g.schema, g.table, g.cols.map((c, i) => [c.name, g.pending.vals[i]])));
      } catch (e) { this.notice = e.message; return cx.notify(); }
      g.busy = true; cx.notify();
      const body = eng === "mysql" ? ["START TRANSACTION", ...stmts, "COMMIT"] : [...stmts, "COMMIT"];
      const res = await query(g.conn, this.passwords.get(g.conn.id) ?? "", body.join(";\n"), 120000, { transaction: true });
      if (this.grid !== g) return;
      g.busy = false;
      if (res.error) { this.notice = `Not saved: ${res.error}`; return cx.notify(); }
      this.notice = `Saved ${stmts.length} change${stmts.length === 1 ? "" : "s"}`;
      g.pending = null;
      await this.browse(g, g.offset, cx);
    });
  }

  discardChanges(cx) {
    const g = this.grid;
    if (!g) return;
    for (const row of g.rows) { row.draft = null; row.deleted = false; }
    g.pending = null; g.editing = null; g.armed = null;
    this.notice = "Changes discarded";
    cx.notify();
  }

  // ---- console ----

  runSql(cx) {
    return cx.spawn(async (cx) => {
    const src = this.source(this.activeId);
    const text = this.sql.value().trim();
    if (!text) return;
    if (!src || this.sessions.get(src.id)?.status !== "ok") { this.notice = "Open a connection in the list first"; return cx.notify(); }
    this.result = { busy: true };
    cx.notify();
    const r = await query(src, this.passwords.get(src.id) ?? "", text, 120000);
    this.result = r.error ? { error: r.error } : {
      columns: r.columns, rows: r.rows,
      message: r.columns.length ? `${r.rows.length} row${r.rows.length === 1 ? "" : "s"}` : "Done",
    };
    cx.notify();
    });
  }

  key(e, cx) {
    if (e.key === "enter" && this.askPw && this.pwState) return this.submitPassword(cx);
    if (e.key === "enter" && e.modifiers?.platform && this.tab === "console") return this.runSql(cx);
    if (e.key === "escape") {
      if (this.grid?.editing) return this.cancelEdit(cx);
      const p = props();
      if (p?.overlay) closeOverlay(p.overlay);
      cx.stop_propagation();
    }
  }

  // ---- drawing ----

  render(cx) {
    const t = theme();
    const tabButton = (id, label, which) => h_flex().id(id).h(30).px(12).items_center()
      .border_b_2().border_color(this.tab === which ? t.accent : t.background)
      .text_color(this.tab === which ? t.foreground : t.dim).cursor_pointer()
      .on_click((_e, cx) => { this.tab = which; cx.notify(); }).child(label);

    return v_flex().id("databases").track_focus(this.handle).on_key_down((e, cx) => this.key(e, cx))
      .size_full().bg(t.popover).text_color(t.foreground).text_size(12.5).min_h(0)
      .children([
        h_flex().h(40).px(12).gap(10).items_center().border_b_1().border_color(t.border).children([
          div().text_size(14).font_semibold().child("Databases"),
          div().flex_1().min_w(0).truncate().text_size(11)
            .text_color(this.notice && /error|ORA-|ERROR|failed|no password/i.test(this.notice) ? t.blocked : t.dim)
            .child(this.notice ?? ""),
        ]),
        h_flex().flex_1().min_h(0).children([
          // The tree: connections, their schemas, their tables.
          v_flex().w(200).flex_none().h_full().min_h(0).border_r_1().border_color(t.border).children([
            div().px(12).py(6).text_size(11).text_color(t.dim).child("Connections"),
            div().id("db-tree").flex_1().min_h(0).overflow_y_scrollbar().py(2).children([
              this.form ? this.drawForm(t, cx) : h_flex().px(10).py(4).children([
                btn2(t, "db-new", "+ New connection", (cx) => this.openForm(cx), true),
              ]),
              ...this.drawTree(t, cx),
            ]),
          ]),
          // The table or the console.
          v_flex().flex_1().min_w(0).h_full().min_h(0).children([
            h_flex().h(30).px(4).gap(4).border_b_1().border_color(t.border).children([
              tabButton("db-tab-data", "Data", "data"),
              tabButton("db-tab-console", "Console", "console"),
            ]),
            this.tab === "data" ? this.drawData(t, cx) : this.drawConsole(t, cx),
          ]),
        ]),
      ]);
  }

  drawTree(t, cx) {
    if (!this.sources.length) return [div().px(12).py(8).text_color(t.dim).child("No connections yet. Click + New connection.")];
    return this.sources.flatMap((src, i) => {
      const s = this.sessions.get(src.id);
      const open = this.openConns.has(src.id);
      const rows = [
        h_flex().id(`db-conn-${i}`).h(26).px(8).gap(6).items_center().hover((x) => x.bg(t.hover)).cursor_pointer()
          .on_click((_e, cx) => this.toggleConn(src, cx))
          .on_mouse_down("right", (_e, cx) => { cx.stop_propagation(); this.menuFor = src.id; this.askPw = null; this.pwState = null; cx.notify(); })
          .children([
            div().w(12).text_color(t.dim).child(open ? "▾" : "▸"),
            div().flex_1().min_w(0).truncate().child(src.name),
            div().text_size(10.5).text_color(src.unsupported ? t.dim : t.muted).child(src.unsupported ? "unsupported" : ENGINE_NAME[src.engine]),
            div().w(8).text_color(s?.status === "ok" ? t.accent : s?.status === "error" ? t.blocked : t.dim)
              .child(s?.status === "connecting" ? "…" : "●"),
            s?.status === "ok"
              ? div().id(`db-disc-${i}`).px(4).text_color(t.dim).hover((x) => x.text_color(t.foreground))
                  .on_click((_e, cx) => { cx.stop_propagation(); this.disconnect(src, cx); }).child("⏏")
              : null,
          ].filter(Boolean)),
      ];
      // Right-click the row: deleting its saved connection needs a confirm here, not on a stray click.
      if (this.menuFor === src.id) {
        rows.push(v_flex().px(24).py(4).gap(4).children([
          div().text_size(11).text_color(t.dim).child(src.manual ? "이 연결 정보를 삭제할까요?" : "IntelliJ 연결은 삭제할 수 없습니다"),
          h_flex().gap(6).children([
            btn2(t, `db-menu-del-${i}`, "삭제", (cx) => { this.menuFor = null; this.removeManual(src, cx); }, Boolean(src.manual)),
            btn2(t, `db-menu-cancel-${i}`, "취소", (cx) => { this.menuFor = null; cx.notify(); }, true),
          ]),
        ]));
      }
      if (this.askPw === src.id && this.pwState) {
        rows.push(h_flex().px(24).py(4).gap(6).children([
          Input.new(this.pwState).h(26).flex_1().px(8).rounded(6).border_1().border_color(t.accent).bg(t.background).text_size(12),
          btn2(t, "db-pw-connect", "Connect", (cx) => this.submitPassword(cx), true),
        ]));
        rows.push(div().px(24).pb(4).text_size(10.5).text_color(t.dim).child("Enter to connect. Kept for this window only."));
      }
      if (s?.status === "error") rows.push(div().px(24).py(2).text_size(11).text_color(t.blocked).child(s.error));
      if (open && s?.status === "ok") {
        for (const schema of s.schemas) {
          const key = `${src.id}|${schema}`;
          const sOpen = this.openSchemas.has(key);
          rows.push(h_flex().id(`db-schema-${i}-${schema}`).h(24).pl(22).pr(8).gap(6).items_center().hover((x) => x.bg(t.hover)).cursor_pointer()
            .on_click((_e, cx) => this.toggleSchema(src, schema, cx))
            .children([div().w(12).text_color(t.dim).child(sOpen ? "▾" : "▸"), div().flex_1().min_w(0).truncate().child(schema)]));
          if (!sOpen) continue;
          const tables = s.tables.get(schema);
          if (!tables) { rows.push(div().pl(40).h(22).text_color(t.dim).child("…")); continue; }
          if (tables.error) rows.push(div().pl(40).py(2).text_size(11).text_color(t.blocked).child(tables.error));
          for (const tb of tables.list) {
            const on = this.grid && this.grid.conn.id === src.id && this.grid.schema === schema && this.grid.table === tb.name;
            rows.push(h_flex().id(`db-table-${i}-${schema}-${tb.name}`).h(24).pl(40).pr(8).gap(6).items_center()
              .bg(on ? t.selected : t.popover).hover((x) => x.bg(t.hover)).cursor_pointer()
              .on_click((_e, cx) => this.openTable(src, schema, tb.name, cx))
              .children([
                div().text_size(10.5).text_color(t.dim).child(/VIEW/i.test(tb.type ?? "") ? "◫" : "▦"),
                div().flex_1().min_w(0).truncate().child(tb.name),
              ]));
          }
          if (!tables.list.length) rows.push(div().pl(40).h(22).text_color(t.dim).child("No tables"));
        }
      }
      return rows;
    });
  }

  // Data with no table open: the connected source's schemas, then one schema's tables. Click a table to open it.
  drawBrowser(t, cx) {
    const src = this.source(this.activeId), s = src ? this.sessions.get(src.id) : null;
    if (!s || s.status !== "ok") return v_flex().flex_1().items_center().justify_center().text_color(t.dim).child("Connect to a connection on the left.");
    const sel = this.browseSchema && this.browseSchema.id === src.id ? this.browseSchema.schema : null;
    if (!sel) {
      return v_flex().flex_1().min_h(0).p(10).gap(2).overflow_y_scrollbar().children([
        div().text_color(t.dim).pb(6).child(`Schemas in ${src.name} (${s.schemas.length})`),
        ...s.schemas.map((schema, i) => h_flex().id(`db-b-schema-${i}`).h(26).px(8).items_center().rounded(4)
          .hover((x) => x.bg(t.hover)).cursor_pointer()
          .on_click((_e, cx) => this.pickSchema(src, schema, cx))
          .child(`▸  ${schema}`)),
      ]);
    }
    const tables = s.tables.get(sel);
    return v_flex().flex_1().min_h(0).p(10).gap(2).overflow_y_scrollbar().children([
      h_flex().gap(8).pb(6).items_center().children([
        btn2(t, "db-b-back", "◀ Schemas", (cx) => { this.browseSchema = null; cx.notify(); }, true),
        div().text_color(t.dim).child(`${sel}${tables ? ` · ${tables.list.length} tables` : ""}`),
      ]),
      ...(tables
        ? (tables.error ? [div().text_color(t.blocked).child(tables.error)]
          : tables.list.map((tb, i) => h_flex().id(`db-b-table-${i}`).h(26).px(8).gap(6).items_center().rounded(4)
              .hover((x) => x.bg(t.hover)).cursor_pointer()
              .on_click((_e, cx) => this.openTable(src, sel, tb.name, cx))
              .children([div().text_size(10.5).text_color(t.dim).child(/VIEW/i.test(tb.type ?? "") ? "◫" : "▦"), div().child(tb.name)])))
        : [div().text_color(t.dim).child("Loading…")]),
    ]);
  }

  // Picks a schema in the Data list: loads its tables once, then shows them.
  pickSchema(src, schema, cx) {
    return cx.spawn(async (cx) => {
    this.browseSchema = { id: src.id, schema };
    const s = this.sessions.get(src.id);
    cx.notify();
    if (s && !s.tables.has(schema)) {
      const r = await query(src, this.passwords.get(src.id) ?? "", tablesSql(src.engine, schema));
      s.tables.set(schema, r.error ? { list: [], error: r.error } : { list: r.rows.map((x) => ({ name: x[0], type: x[1] })) });
      cx.notify();
    }
    });
  }

  // The table browser: a page of rows, an editable grid when the table has a key.
  drawData(t, cx) {
    const g = this.grid;
    if (!g) return this.drawBrowser(t, cx);
    const editable = this.editable(g);
    const n = changeCount(g);
    const header = h_flex().h(30).px(10).gap(8).items_center().border_b_1().border_color(t.border).children([
      div().flex_1().min_w(0).truncate().font_semibold().child(`${g.schema}.${g.table}`),
      div().text_size(11).text_color(t.dim).child(editable ? "" : "read-only: no primary key"),
      btn2(t, "db-prev", "◀", (cx) => this.browse(g, Math.max(0, g.offset - PAGE), cx), g.offset > 0 && !g.busy),
      div().text_size(11).text_color(t.dim).child(`${g.rows.length ? g.offset + 1 : 0}–${g.offset + g.rows.length}`),
      btn2(t, "db-next", "▶", (cx) => this.browse(g, g.offset + PAGE, cx), g.rows.length === PAGE && !g.busy),
      btn2(t, "db-refresh", "Refresh", (cx) => this.browse(g, g.offset, cx), !g.busy),
      btn2(t, "db-add", "+ Row", (cx) => this.startNewRow(cx), editable && !g.pending && !g.busy),
      btn2(t, "db-discard", "Discard", (cx) => this.discardChanges(cx), n > 0 && !g.busy),
      btn2(t, "db-submit", `Submit${n ? ` (${n})` : ""}`, (cx) => this.submitChanges(cx), n > 0 && !g.busy),
    ]);
    if (g.error) return v_flex().size_full().children([header, div().p(12).text_color(t.blocked).child(g.error)]);
    return v_flex().flex_1().min_h(0).size_full().children([
      header,
      this.drawGrid(t, g.cols.map((c) => c.name), g.rows.map((row, r) => ({ row, r })).filter(({ row }) => !row.deleted).slice(0, SHOWN).map(({ row, r }) => ({
        cells: row.vals.map((v, i) => (row.draft && i in row.draft ? row.draft[i] : v)),
        dirty: row.draft ? Object.keys(row.draft).map(Number) : [],
        deletable: editable,
        armed: g.armed === r,
        onDelete: (cx) => this.deleteRow(r, cx),
        edit: (c, cx) => this.startEdit(g, r, c, cx),
        editingCol: g.editing && g.editing.r === r ? g.editing.c : null,
        id: `db-row-${r}`,
      })), g, editable),
      g.pending ? this.drawPending(t, g) : null,
    ].filter(Boolean));
  }

  drawPending(t, g) {
    return h_flex().h(34).px(10).gap(8).items_center().border_t_1().border_color(t.border).bg(t.hover).children([
      div().flex_1().min_w(0).overflow_x_scrollbar().child(h_flex().children(g.cols.map((c, i) => this.cell(t, `db-pending-${i}`, g.pending.vals[i], {
        editing: g.editing && g.editing.r === -1 && g.editing.c === i,
        editable: true,
        blank: "default",
        onDouble: (cx) => this.startEdit(g, -1, i, cx),
      })))),
      btn2(t, "db-pending-discard", "Discard", (cx) => this.discardNewRow(cx), true),
    ]);
  }

  // Columns as a scrolling table. `rows`: { cells, edit(c, cx), editingCol, deletable, onDelete, armed, id }.
  // Editing a new row reuses this with r = -1 via g.pending (drawn by drawPending's neighbour).
  drawGrid(t, names, rows, g, editable) {
    const widthAll = CELL_W * names.length + (editable ? 56 : 0);
    const head = h_flex().h(26).items_center().bg(t.raised).border_b_1().border_color(t.border).w(widthAll).children([
      ...names.map((n) => div().w(CELL_W).flex_none().px(6).truncate().text_size(11).text_color(t.muted).font_semibold().child(n)),
      editable ? div().w(56).flex_none() : null,
    ].filter(Boolean));
    const body = rows.map((row, r) => h_flex().id(row.id).h(24).items_center().w(widthAll)
      .border_b_1().border_color(t.border).hover((x) => x.bg(t.hover))
      .children([
        ...row.cells.map((v, c) => this.cell(t, `${row.id}-${c}`, v, {
          editing: row.editingCol === c,
          dirty: (row.dirty ?? []).includes(c),
          editable,
          onDouble: (cx) => row.edit(c, cx),
        })),
        editable
          ? h_flex().w(56).flex_none().justify_center().children([
              div().id(`${row.id}-del`).px(4).text_size(11).text_color(row.armed ? t.blocked : t.dim)
                .cursor_pointer().on_click((_e, cx) => row.onDelete(cx))
                .child(row.armed ? "Delete?" : "×"),
            ])
          : null,
      ].filter(Boolean)));
    return v_flex().flex_1().min_h(0).overflow_y_scrollbar().overflow_x_scrollbar().children([head, ...body]);
  }

  cell(t, id, value, opts) {
    if (opts.editing && this.cellState) {
      return div().w(CELL_W).h(22).flex_none().px(2).child(
        Input.new(this.cellState).h(22).px(6).rounded(4).border_1().border_color(t.accent).bg(t.background).text_size(12)
      );
    }
    const blank = value === undefined && opts.blank;
    return div().id(id).w(CELL_W).h(24).flex_none().px(6).items_center().truncate()
      .text_color(opts.dirty ? t.accent : blank || value === null || value === undefined ? t.dim : t.foreground)
      .when(opts.editable, (el) => el.cursor_pointer().on_mouse_down("left", (e, cx) => { if (e.click_count === 2) opts.onDouble(cx); }))
      .child(blank ? opts.blank : value === null || value === undefined ? "NULL" : String(value));
  }

  // The Console: SQL to run, then the result or the error.
  drawConsole(t, cx) {
    const src = this.source(this.activeId);
    const r = this.result;
    const resultRows = r?.rows ?? [];
    return v_flex().flex_1().min_h(0).p(10).gap(8).children([
      h_flex().h(26).gap(8).items_center().children([
        div().flex_1().min_w(0).truncate().text_size(11).text_color(t.dim)
          .child(src ? `On ${src.name}${src.db ? " · " + src.db : ""}` : "No connection open. Open one in the list."),
        btn2(t, "db-run", "Run ⌘↵", (cx) => this.runSql(cx), Boolean(src) && !r?.busy),
      ]),
      Textarea.new(this.sql).h(150).px(8).py(6).rounded(6).border_1().border_color(t.input).bg(t.background).text_size(12.5),
      r?.error ? div().text_size(12).text_color(t.blocked).child(r.error) : null,
      r?.busy ? div().text_color(t.dim).child("Running…") : null,
      r?.columns ? div().text_size(11).text_color(t.dim).child(r.message) : null,
      r?.columns && r.columns.length
        ? this.drawGrid(t, r.columns, resultRows.slice(0, SHOWN).map((vals, i) => ({
            cells: vals, id: `db-res-${i}`, edit: () => {}, deletable: false, armed: false, onDelete: () => {},
          })), { pending: null }, false)
        : null,
    ].filter(Boolean));
  }
}

// A small button for the header and footer rows of the window.
function btn2(t, id, label, action, enabled) {
  return h_flex().id(id).h(24).px(8).items_center().rounded(6).border_1().border_color(t.input).bg(t.raised).text_size(12)
    .text_color(enabled ? t.foreground : t.dim)
    .when(enabled, (el) => el.cursor_pointer().hover((s) => s.bg(t.hover)).on_click((_e, cx) => action(cx)))
    .child(label);
}

// Connections are kept in shared state, so they are there the next time the panel opens.
function loadManual() { return shared("database.connections") ?? []; }
function saveManual(list) { setShared("database.connections", list); }

// A typed connection, shaped like an IntelliJ data source (its password is asked on connect).
function manualSource(m) {
  const engine = m.engine;
  return {
    id: m.id, name: m.name, engine, host: m.host, port: String(m.port),
    db: engine === "mysql" ? m.database ?? null : null,
    service: engine === "oracle" && m.mode !== "sid" ? m.database ?? null : null,
    sid: engine === "oracle" && m.mode === "sid" ? m.database ?? null : null, user: m.user ?? null, url: null, driver: null, unsupported: false, manual: true,
  };
}

// How many changes Submit would save: edited rows, deleted rows and a filled-in new row.
function changeCount(g) {
  if (!g) return 0;
  return g.rows.filter((r) => r.deleted || r.draft).length + (g.pending && g.pending.vals.some((v) => v !== undefined) ? 1 : 0);
}
