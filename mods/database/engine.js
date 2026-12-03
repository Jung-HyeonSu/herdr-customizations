// Runs SQL through the engine's own command-line client (mysql, sqlplus) on this Mac. The mod has
// no database driver: it asks the client for its output in a form it can read (mysql --xml,
// SQL*Plus CSV) and parses that in sql.js.
//
// The password is passed in the client's arguments (mysql --password=, sqlplus user/pw@...), which
// is what the clients take; it is visible to `ps` on this machine while the client runs.
import { exec, readTextFile } from "herdr";
import { parseMysqlXml, parseOracleCsv, oracleError } from "./sql.js";

// Through a login shell, so the clients on the user's PATH are found, as the run panel does.
const sh = (script, args, timeout) => exec("sh", ["-lc", script, "sh", ...args], { timeout })
  .catch((e) => ({ code: -1, stdout: "", stderr: String(e?.message ?? e) }));

// Oracle's easy-connect form, with the SID form for those sources that name a SID.
const oracleTarget = (conn) => {
  if (conn.service) return `//${conn.host}:${conn.port}/${conn.service}`;
  if (conn.sid) return `${conn.host}:${conn.port}:${conn.sid}`;
  return null;
};

let oracleClient = null;   // "sqlplus" or "sqlcl", found once

// Runs one statement (Oracle: one statement, committed). Returns { columns, rows, error }; rows
// are strings, null for NULL. Errors come back as text, never thrown.
export async function query(conn, password, sql, timeout = 60000, opts = {}) {
  if (conn.engine === "mysql") {
    const args = ["--xml", "--connect-timeout=10", "--default-character-set=utf8mb4", "-h", conn.host, "-P", String(conn.port)];
    if (conn.user) args.push("-u", conn.user);
    if (password) args.push(`--password=${password}`);
    if (conn.db) args.push("-D", conn.db);
    args.push("-e", sql);
    const r = await sh('mysql "$@"', args, timeout);
    if (r.code !== 0) return { columns: [], rows: [], error: (r.stderr || r.stdout).trim() || `mysql exited with ${r.code}` };
    return { ...parseMysqlXml(r.stdout), error: null };
  }
  if (conn.engine === "oracle") {
    const target = oracleTarget(conn);
    if (!target) return { columns: [], rows: [], error: "This Oracle source names neither a service nor a SID" };
    const quotedPw = `"${String(password ?? "").replaceAll('"', '""')}"`;
    const login = `${conn.user ?? ""}/${quotedPw}@${target}`;
    // SQL*Plus when it is installed, else SQLcl (brew's sqlcl). Each has its own way to print CSV.
    if (!oracleClient) oracleClient = (await sh("command -v sqlplus >/dev/null 2>&1 && echo sqlplus || echo sqlcl", [], 10000)).stdout.trim() === "sqlplus" ? "sqlplus" : "sqlcl";
    const client = oracleClient;
    // A transaction (opts.transaction) runs with autocommit off and rolls back at the first error.
    const commitMode = opts.transaction ? "SET AUTOCOMMIT OFF" : "SET AUTOCOMMIT ON";
    const setup = client === "sqlplus"
      ? ["SET MARKUP CSV ON QUOTE ON", "SET HEADING ON", "SET FEEDBACK OFF", commitMode, "SET LONG 1000000", "WHENEVER SQLERROR EXIT ROLLBACK"]
      : ["SET SQLFORMAT CSV", "SET FEEDBACK OFF", commitMode, "WHENEVER SQLERROR EXIT ROLLBACK"];
    const script = [...setup, `${sql.replace(/;\s*$/, "")};`, "EXIT"].join("\n");
    // The script goes to a temp file and runs as @file: fed on stdin, SQLcl reads the Korean text wrongly.
    const run = client === "sqlplus" ? 'sqlplus -S -L "$2" "@$f"' : 'sqlcl -S -noupdates -nohistory "$2" "@$f"';
    const r = await sh(`f=$(mktemp "\${TMPDIR:-/tmp}/herdr-db.XXXXXX") && printf "%s\\n" "$1" > "$f" && { ${run}; c=$?; rm -f "$f"; exit $c; }`, [script, login], timeout);
    const err = oracleError(r.stdout) ?? (r.code !== 0 ? (r.stderr || r.stdout).trim() || `${client} exited with ${r.code}` : null);
    if (err) return { columns: [], rows: [], error: err };
    return { ...parseOracleCsv(r.stdout), error: null };
  }
  return { columns: [], rows: [], error: `Unsupported engine: ${conn.engine ?? conn.url}` };
}

// The IntelliJ project that holds this folder's data sources: the folder itself or the nearest
// one above it with a .idea that has dataSources*.xml (a repo inside a project shares its sources).
// Returns { root, files } where files is [{ name, text }]; root is null when none is found.
export async function readSourceFiles(project) {
  const found = await sh(`d="$1"
while :; do
  if ls "$d"/.idea/dataSources*.xml "$d"/.idea/dataSources/*.xml 2>/dev/null | grep -q .; then printf '%s' "$d"; exit 0; fi
  [ "$d" = "/" ] && exit 1
  d="\${d%/*}"; [ -z "$d" ] && d="/"
done`, [project], 10000);
  const root = found.code === 0 && found.stdout ? found.stdout.trim() : null;
  if (!root) return { root: null, files: [] };
  const listed = await sh('cd "$1/.idea" && ls -1 dataSources.xml dataSources.local.xml dataSources/*.xml 2>/dev/null', [root], 10000);
  const names = (listed.stdout ?? "").split("\n").map((s) => s.trim()).filter(Boolean);
  const files = [];
  for (const name of names) {
    const text = await readTextFile(`${root}/.idea/${name}`).catch(() => null);
    if (text) files.push({ name, text });
  }
  return { root, files };
}

// ---- saved passwords: the macOS Keychain, one item per connection (account = the connection's id) ----
const KEYCHAIN = "herdr-database";
export async function savePassword(id, password) {
  await exec("security", ["add-generic-password", "-U", "-a", id, "-s", KEYCHAIN, "-w", password]).catch(() => null);
}
export async function loadPassword(id) {
  const r = await exec("security", ["find-generic-password", "-a", id, "-s", KEYCHAIN, "-w"]).catch(() => null);
  return r && r.code === 0 ? r.stdout.replace(/\n$/, "") : null;
}
export async function forgetPassword(id) {
  await exec("security", ["delete-generic-password", "-a", id, "-s", KEYCHAIN]).catch(() => null);
}
