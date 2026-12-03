import { hc, exec, appHome } from "herdr";

// Agents without a session hook reopen the latest conversation in their folder.
const LATEST = { codex: "codex resume --last", gemini: "gemini --resume latest", opencode: "opencode --continue" };
const SHELLS = new Set(["zsh", "bash", "fish", "sh", "-zsh", "-bash"]);
const dir = () => `${appHome()}/data/tokyo-resume`;
const quote = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;

async function records() {
  const script = 'for f in "$1"/*.json; do [ -e "$f" ] && printf "%s\\t%s\\n" "$(basename "$f" .json)" "$(tr -d "\\n" < "$f")"; done';
  const r = await exec("sh", ["-c", script, "_", dir()]).catch(() => null);
  if (r?.code !== 0) return [];
  return r.stdout.split("\n").filter(Boolean).flatMap((line) => {
    const [terminal, json] = line.split("\t");
    try { return [{ terminal, ...JSON.parse(json) }]; } catch { return []; }
  });
}

async function info(terminal) {
  const r = await hc(["get", terminal]).catch(() => null);
  return r?.code === 0 ? JSON.parse(r.stdout) : null;
}

function save({ terminal, ...rec }) {
  return exec("sh", ["-c", 'mkdir -p "$1" && printf "%s" "$2" > "$1/$3.json"', "_", dir(), JSON.stringify(rec), terminal]).catch(() => {});
}

const forget = (terminal) => exec("rm", ["-f", `${dir()}/${terminal}.json`]).catch(() => {});

function command(rec) {
  if (rec.session) return `claude --resume ${quote(rec.session)}`;
  return LATEST[rec.program] ?? null;
}

// Keeps a record per terminal of the agent running in it, and reopens that agent after Herdr
// restores the terminal from a loss (reboot, core crash): a restored terminal has a new first
// process and sits at a shell. Claude's records come from tools/claude-hook.sh with the
// exact session; the others are recorded here. Quitting the agent forgets its record.
export async function resumeAgents(list) {
  const recs = await records();
  const byTerminal = new Map(recs.map((r) => [r.terminal, r]));

  for (const a of list) {
    if (a.address.includes("/") || !(a.program?.key in LATEST) || byTerminal.get(a.address)?.program === a.program.key) continue;
    const t = await info(a.address);
    if (t) await save({ terminal: a.address, program: a.program.key, cwd: t.foreground?.cwd ?? t.cwd, pid: t.pid });
  }

  const agentAt = new Set(list.map((a) => a.address));
  for (const rec of recs) {
    const t = await info(rec.terminal);
    if (!t || t.state !== "live") { await forget(rec.terminal); continue; }
    const atShell = SHELLS.has(t.foreground?.name);
    if (t.pid === rec.pid) {
      if (!rec.session && atShell && !agentAt.has(rec.terminal)) await forget(rec.terminal);
      continue;
    }
    const cmd = command(rec);
    if (atShell && cmd) await hc(["send", rec.terminal, `cd ${quote(rec.cwd)} && ${cmd}`]).catch(() => {});
    await save({ ...rec, pid: t.pid });
  }
}
