// Pure rules behind the sidebar, kept free of Herdr calls so they can be tested.

// A terminal title that only repeats the address, the program or a path says nothing.
export function agentName(a) {
  const title = (a.title ?? "").replace(/^[^\p{L}\p{N}\p{Ps}\p{Pi}~/]+/u, "").trim();
  const telling = title && title !== a.address && title !== a.program?.name && !/^[~/]/.test(title);
  return a.pane_name || (telling ? title : a.tab_name || a.address);
}

export function shortDuration(ms) {
  const m = Math.floor(ms / 60000);
  if (m < 1) return "<1m";
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  return h < 24 ? `${h}h` : `${Math.floor(h / 24)}d`;
}

// Which space each worktree hangs under: the space on the main checkout of the same repo.
// repos: space id → { top, common } from git; a main checkout's common dir is its top's .git.
export function worktreeParents(spaces, repos) {
  const mainOf = new Map();
  for (const s of spaces) {
    const r = repos.get(s.id);
    if (r && r.common === `${r.top}/.git` && !mainOf.has(r.common)) mainOf.set(r.common, s.id);
  }
  const parent = new Map();
  for (const s of spaces) {
    const r = repos.get(s.id);
    const main = r && mainOf.get(r.common);
    if (main && main !== s.id) parent.set(s.id, main);
  }
  return parent;
}

// Spaces as the sidebar lists them: each top-level space followed by its worktrees,
// pinned spaces first in the order they were pinned, the rest in Herdr's order.
export function arrange(spaces, parent, pins) {
  const groups = new Map();
  for (const s of spaces) if (!parent.has(s.id)) groups.set(s.id, { space: s, worktrees: [] });
  for (const s of spaces) {
    const g = groups.get(parent.get(s.id));
    if (g) g.worktrees.push(s);
  }
  const pinned = pins.map((id) => groups.get(id)).filter(Boolean);
  const rest = [...groups.values()].filter((g) => !pinned.includes(g));
  return [...pinned.map((g) => ({ ...g, pinned: true })), ...rest.map((g) => ({ ...g, pinned: false }))];
}

// The space.move calls that turn Herdr's order into `target`, applied one after another.
export function moves(current, target) {
  const order = [...current];
  const out = [];
  target.forEach((id, i) => {
    const from = order.indexOf(id);
    if (from === -1 || from === i) return;
    order.splice(i, 0, order.splice(from, 1)[0]);
    out.push({ id, index: i + 1 });
  });
  return out;
}

// The rows under a space: its agents, and each tab without an agent as itself.
// Settled tabs stay hidden until they come back by themselves.
export function children(space, agents) {
  const rows = [];
  for (const tab of space.tabs) {
    if (tab.settled) continue;
    const mine = agents.filter((a) => a.tab === tab.id);
    if (mine.length) for (const a of mine) rows.push({ kind: "agent", tab, agent: a });
    else rows.push({ kind: "tab", tab });
  }
  return rows;
}
