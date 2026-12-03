// Aggregates Claude Code token usage from local transcripts (~/.claude/projects/**/*.jsonl).
// Prints one JSON object to stdout. No network, no external packages.
import { readdirSync, statSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { homedir } from "node:os";

const root = join(homedir(), ".claude", "projects");
const DAY = 86400000;
const now = Date.now();
const startOfToday = new Date(); startOfToday.setHours(0, 0, 0, 0);
const cutoffFile = now - 31 * DAY; // skip transcripts untouched for a month

function* jsonlFiles(dir) {
  let entries;
  try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return; }
  for (const e of entries) {
    const p = join(dir, e.name);
    if (e.isDirectory()) yield* jsonlFiles(p);
    else if (e.name.endsWith(".jsonl")) {
      try { if (statSync(p).mtimeMs >= cutoffFile) yield p; } catch {}
    }
  }
}

// One API response can be written to the transcript several times (streaming);
// keep the last record per message id, which carries the final usage numbers.
const messages = new Map();
for (const file of jsonlFiles(root)) {
  let text;
  try { text = readFileSync(file, "utf8"); } catch { continue; }
  for (const line of text.split("\n")) {
    if (!line.includes('"usage"')) continue;
    let rec;
    try { rec = JSON.parse(line); } catch { continue; }
    const msg = rec.message;
    if (!msg?.usage || !rec.timestamp) continue;
    const key = msg.id ?? rec.uuid ?? `${file}:${rec.timestamp}`;
    messages.set(key, {
      ts: Date.parse(rec.timestamp),
      model: msg.model ?? "unknown",
      input: msg.usage.input_tokens ?? 0,
      output: msg.usage.output_tokens ?? 0,
      cacheRead: msg.usage.cache_read_input_tokens ?? 0,
      cacheWrite: msg.usage.cache_creation_input_tokens ?? 0,
    });
  }
}

const empty = () => ({ messages: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0 });
const add = (acc, m) => {
  acc.messages++; acc.input += m.input; acc.output += m.output;
  acc.cacheRead += m.cacheRead; acc.cacheWrite += m.cacheWrite;
  return acc;
};

const periods = { today: empty(), week: empty(), month: empty() };
const models = {};
for (const m of messages.values()) {
  if (m.ts >= startOfToday.getTime()) add(periods.today, m);
  if (m.ts >= now - 7 * DAY) add(periods.week, m);
  if (m.ts >= now - 30 * DAY) {
    add(periods.month, m);
    models[m.model] = (models[m.model] ?? 0) + m.input + m.output + m.cacheRead + m.cacheWrite;
  }
}

// Subscription limits: the Claude Code statusline saves the latest rate_limits
// it was given (see ~/.claude/settings.json statusLine). Missing file = not known yet.
let limits = null;
try {
  const raw = JSON.parse(readFileSync(join(homedir(), ".claude", "rate-limits-latest.json"), "utf8"));
  const rl = raw.rate_limits ?? {};
  const pick = (w) => (w ? { pct: w.used_percentage, resetsAt: w.resets_at ? w.resets_at * 1000 : null } : null);
  limits = { updatedAt: raw.updatedAt, fiveHour: pick(rl.five_hour), sevenDay: pick(rl.seven_day) };
} catch {}

// Running subagents: SubagentStart / SubagentStop events written by the
// ~/.claude/hooks/subagent-track hook. A start with no stop yet is running;
// starts older than 3 hours are dropped in case a stop was never recorded.
const running = new Map();
try {
  for (const line of readFileSync(join(homedir(), ".claude", "subagent-events.jsonl"), "utf8").split("\n")) {
    if (!line.trim()) continue;
    let e;
    try { e = JSON.parse(line); } catch { continue; }
    const id = e.agent_id ?? `${e.session_id}:${e.ts}`;
    if (e.event === "SubagentStart") running.set(id, { agentId: id, type: e.agent_type ?? "agent", cwd: e.cwd ?? null, startedAt: e.ts });
    else if (e.event === "SubagentStop") running.delete(id);
  }
} catch {}
const subagents = [...running.values()].filter((a) => now - a.startedAt < 3 * 3600000).sort((a, b) => a.startedAt - b.startedAt);

process.stdout.write(JSON.stringify({ generatedAt: now, limits, subagents, periods, models }));
