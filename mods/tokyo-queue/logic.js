export const STUCK_AFTER = 20 * 60 * 1000;

export function buildQueue(list, elapsed) {
  const longestFirst = (xs) => xs.sort((x, y) => elapsed(y) - elapsed(x));
  const waiting = longestFirst(list.filter((a) => a.status === "blocked"));
  const stuck = longestFirst(list.filter((a) => a.status === "working" && elapsed(a) >= STUCK_AFTER));
  const finished = longestFirst(list.filter((a) => a.status === "done"));
  return { waiting, stuck, finished, next: [...waiting, ...stuck, ...finished][0] ?? null };
}
