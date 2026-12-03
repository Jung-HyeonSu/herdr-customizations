// The parts of the Databases mod that don't touch the machine: IntelliJ's data sources,
// what each engine's SQL looks like, and how its output is read. No herdr imports here,
// so `node --test` can run them.

// ---- IntelliJ data sources (.idea/dataSources*.xml) ----

const unescapeXml = (s) => String(s ?? "")
  .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'")
  .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
  .replace(/&amp;/g, "&");

const attr = (attrs, name) => {
  const m = new RegExp(`\\b${name}="([^"]*)"`).exec(attrs);
  return m ? unescapeXml(m[1]) : null;
};

const child = (body, tag) => {
  const m = new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`).exec(body);
  return m ? unescapeXml(m[1].trim()) : null;
};

// `files`: [{ text }] of the XML files IntelliJ wrote. Returns the data sources, merged by uuid
// (the URL lives in the shared file, the user name in the .local one).
export function parseSources(files) {
  const byId = new Map();
  for (const { text } of files) {
    for (const m of String(text ?? "").matchAll(/<data-source\b([^>]*)>([\s\S]*?)<\/data-source>/g)) {
      const uuid = attr(m[1], "uuid"), name = attr(m[1], "name") ?? uuid ?? "unnamed";
      const id = uuid ?? name;
      const cur = byId.get(id) ?? { id, name, url: null, driver: null, user: null };
      cur.name = name;
      cur.url = child(m[2], "jdbc-url") ?? cur.url;
      cur.driver = child(m[2], "driver-ref") ?? cur.driver;
      cur.user = child(m[2], "user-name") ?? cur.user;
      byId.set(id, cur);
    }
  }
  return [...byId.values()]
    .map((s) => { const target = jdbcTarget(s.url); return { ...s, ...(target ?? { engine: null }), unsupported: !target }; })
    .sort((a, b) => a.name.localeCompare(b.name));
}

// jdbc:mysql://host:port/db, jdbc:mariadb://..., jdbc:oracle:thin:@//host:port/service, jdbc:oracle:thin:@host:port:SID.
// Null for an engine this mod does not speak.
export function jdbcTarget(url) {
  if (!url) return null;
  let m = /^jdbc:(?:mysql|mariadb):\/\/([^/:?;,]+)(?::(\d+))?(?:\/([^?;]*))?/i.exec(url);
  if (m) return { engine: "mysql", host: m[1], port: m[2] ?? "3306", db: decodeURIComponent(m[3] ?? "") || null };
  m = /^jdbc:oracle:thin:@(\/\/)?([^:/?;]+)(?::(\d+))?([/:])([^?;]+)?/i.exec(url);
  if (m) return { engine: "oracle", host: m[2], port: m[3] ?? "1521", db: m[5] ?? null, service: m[4] === "/" ? m[5] ?? null : null, sid: m[4] === ":" ? m[5] ?? null : null };
  return null;
}

// ---- SQL text per engine ----

export const SYSTEM_SCHEMAS = ["information_schema", "performance_schema", "mysql", "sys"];

export function quoteName(engine, name) {
  const s = String(name);
  return engine === "mysql" ? "`" + s.replaceAll("`", "``") + "`" : '"' + s.replaceAll('"', '""') + '"';
}

// A value as a SQL literal. MySQL reads backslashes as escapes by default; Oracle does not.
export function literal(engine, value) {
  if (value === null || value === undefined) return "NULL";
  let s = String(value);
  if (engine === "mysql") s = s.replaceAll("\\", "\\\\");
  return "'" + s.replaceAll("'", "''") + "'";
}

const tableRef = (engine, schema, table) => `${quoteName(engine, schema)}.${quoteName(engine, table)}`;

export const schemasSql = (engine) => engine === "mysql"
  ? `SELECT SCHEMA_NAME AS name FROM information_schema.SCHEMATA WHERE SCHEMA_NAME NOT IN (${SYSTEM_SCHEMAS.map((s) => literal("mysql", s)).join(", ")}) ORDER BY 1`
  : "SELECT USER AS name FROM dual UNION SELECT DISTINCT owner AS name FROM all_tables ORDER BY 1";

export const tablesSql = (engine, schema) => engine === "mysql"
  ? `SELECT TABLE_NAME AS name, TABLE_TYPE AS type FROM information_schema.TABLES WHERE TABLE_SCHEMA = ${literal(engine, schema)} ORDER BY TABLE_NAME`
  : `SELECT table_name AS name, 'TABLE' AS type FROM all_tables WHERE owner = ${literal(engine, schema)} UNION ALL SELECT view_name, 'VIEW' FROM all_views WHERE owner = ${literal(engine, schema)} ORDER BY 1`;

// name, type, primary-key flag (1/0) per column, in table order.
export const columnsSql = (engine, schema, table) => engine === "mysql"
  ? `SELECT COLUMN_NAME AS name, COLUMN_TYPE AS type, IF(COLUMN_KEY = 'PRI', 1, 0) AS pk FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = ${literal(engine, schema)} AND TABLE_NAME = ${literal(engine, table)} ORDER BY ORDINAL_POSITION`
  : `SELECT c.column_name AS name, c.data_type AS type, CASE WHEN k.column_name IS NULL THEN 0 ELSE 1 END AS pk FROM all_tab_columns c LEFT JOIN (SELECT cc.column_name FROM all_constraints k JOIN all_cons_columns cc ON k.owner = cc.owner AND k.constraint_name = cc.constraint_name WHERE k.constraint_type = 'P' AND k.owner = ${literal(engine, schema)} AND k.table_name = ${literal(engine, table)}) k ON k.column_name = c.column_name WHERE c.owner = ${literal(engine, schema)} AND c.table_name = ${literal(engine, table)} ORDER BY c.column_id`;

export const browseSql = (engine, schema, table, offset, limit) => engine === "mysql"
  ? `SELECT * FROM ${tableRef(engine, schema, table)} LIMIT ${Number(limit)} OFFSET ${Number(offset)}`
  : `SELECT * FROM ${tableRef(engine, schema, table)} OFFSET ${Number(offset)} ROWS FETCH NEXT ${Number(limit)} ROWS ONLY`;

// `where` is a list of [column, value] pairs; `value` null means IS NULL.
const whereSql = (engine, where) => where.map(([c, v]) => v === null
  ? `${quoteName(engine, c)} IS NULL`
  : `${quoteName(engine, c)} = ${literal(engine, v)}`).join(" AND ");

export function updateSql(engine, schema, table, where, column, value) {
  const limit = engine === "mysql" ? " LIMIT 1" : "";
  return `UPDATE ${tableRef(engine, schema, table)} SET ${quoteName(engine, column)} = ${literal(engine, value)} WHERE ${whereSql(engine, where)}${limit}`;
}

// One UPDATE that sets several columns of one row. `sets` is a list of [column, value].
export function updateRowSql(engine, schema, table, where, sets) {
  const limit = engine === "mysql" ? " LIMIT 1" : "";
  const assigns = sets.map(([c, v]) => `${quoteName(engine, c)} = ${literal(engine, v)}`).join(", ");
  return `UPDATE ${tableRef(engine, schema, table)} SET ${assigns} WHERE ${whereSql(engine, where)}${limit}`;
}

export function deleteSql(engine, schema, table, where) {
  const limit = engine === "mysql" ? " LIMIT 1" : "";
  return `DELETE FROM ${tableRef(engine, schema, table)} WHERE ${whereSql(engine, where)}${limit}`;
}

// `values` is a list of [column, value]; undefined entries are left out so the column takes its default.
export function insertSql(engine, schema, table, values) {
  const given = values.filter(([, v]) => v !== undefined);
  if (!given.length) throw new Error("Fill in at least one value");
  return `INSERT INTO ${tableRef(engine, schema, table)} (${given.map(([c]) => quoteName(engine, c)).join(", ")}) VALUES (${given.map(([, v]) => literal(engine, v)).join(", ")})`;
}

// ---- reading output ----

const xmlField = (text) => {
  const m = text.match(/<field\b([^>]*?)(\/>|>([\s\S]*?)<\/field>)/);
  return m;
};

// `mysql --xml`: one <resultset> per statement. Returns the last one that has columns.
export function parseMysqlXml(text) {
  const sets = String(text ?? "").split(/<resultset\b/).slice(1);
  let out = { columns: [], rows: [] };
  for (const set of sets) {
    const columns = [], rows = [];
    for (const rm of set.matchAll(/<row>([\s\S]*?)<\/row>/g)) {
      const row = {};
      for (let f = rm[1]; f; ) {
        const m = xmlField(f);
        if (!m) break;
        const name = /\bname="([^"]*)"/.exec(m[1])?.[1];
        const colName = name === undefined ? "" : unescapeXml(name);
        if (!columns.includes(colName)) columns.push(colName);
        row[colName] = m[2] === "/>" || /xsi:nil="true"/.test(m[1]) ? null : unescapeXml(m[3] ?? "");
        f = f.slice(m.index + m[0].length);
      }
      rows.push(columns.map((c) => (c in row ? row[c] : null)));
    }
    if (columns.length) out = { columns, rows };
  }
  return out;
}

// CSV as SQL*Plus writes it with SET MARKUP CSV ON QUOTE ON: a quoted "" is empty text, an
// unquoted empty field is NULL. Returns rows of strings, null for NULL.
export function parseCsv(text) {
  const rows = [];
  let row = [], field = "", quoted = false, inQuotes = false, i = 0;
  const s = String(text ?? "").replace(/\r\n/g, "\n");
  const endField = () => { row.push(!quoted && field === "" ? null : field); field = ""; quoted = false; };
  while (i < s.length) {
    const ch = s[i];
    if (inQuotes) {
      if (ch === '"' && s[i + 1] === '"') { field += '"'; i += 2; continue; }
      if (ch === '"') { inQuotes = false; i++; continue; }
      field += ch; i++; continue;
    }
    if (ch === '"') { inQuotes = true; quoted = true; i++; continue; }
    if (ch === ",") { endField(); i++; continue; }
    if (ch === "\n") { endField(); rows.push(row); row = []; i++; continue; }
    field += ch; i++;
  }
  if (field !== "" || quoted || row.length) { endField(); rows.push(row); }
  return rows;
}

export function parseOracleCsv(text) {
  const rows = parseCsv(text);
  if (!rows.length) return { columns: [], rows: [] };
  return { columns: rows[0].map((c) => c ?? ""), rows: rows.slice(1) };
}

// SQL*Plus prints its errors on the output: a line starting ORA- or SP2-, or "ERROR at line".
export function oracleError(text) {
  const lines = String(text ?? "").split("\n");
  const at = lines.findIndex((l) => /^(ORA-\d+|SP2-\d+|ERROR at line)/.test(l.trim()));
  if (at < 0) return null;
  return lines.slice(at, at + 2).map((l) => l.trim()).join(" ").trim();
}
