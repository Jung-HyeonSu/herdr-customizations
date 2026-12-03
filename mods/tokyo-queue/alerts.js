import { exec, appHome } from "herdr";

// Notes from tools/claude-hook.sh: per terminal, what Claude last asked, finished with or failed on.
export const notesDir = () => `${appHome()}/data/tokyo-notes`;

export async function loadNotes() {
  const script = 'for f in "$1"/*.json; do [ -e "$f" ] && printf "%s\\t%s\\n" "$(basename "$f" .json)" "$(tr -d "\\n" < "$f")"; done';
  const r = await exec("sh", ["-c", script, "_", notesDir()]).catch(() => null);
  const notes = {};
  for (const line of r?.code === 0 ? r.stdout.split("\n") : []) {
    const [terminal, json] = line.split("\t");
    try { if (terminal) notes[terminal] = JSON.parse(json); } catch {}
  }
  return notes;
}

const MARK = { ask: "💬", done: "✅", failed: "⚠️", stuck: "⏳" };
const FRESH = 10 * 60 * 1000;

// What a notification about an agent says: "<mark> <space> · <agent>", and Claude's own words
// when its hook left a recent note that fits (a question for a blocked agent, a reply or error
// for a finished one); a plain sentence otherwise.
export function alertFor(a, name, note, now, stuck = false) {
  const fits = note && now - note.at < FRESH && (a.status === "blocked" ? note.kind === "ask" : note.kind !== "ask");
  const mark = stuck ? "stuck" : a.status === "blocked" ? "ask" : fits && note.kind === "failed" ? "failed" : "done";
  const program = a.program?.name ?? "The agent";
  const plain = { ask: `${program} is waiting for you`, done: `${program} finished`, failed: `${program} stopped on an error`, stuck: "Working for over 20 minutes" }[mark];
  return { title: `${MARK[mark]} ${a.space_name} · ${name}`, body: (!stuck && fits && note.text) || plain };
}
