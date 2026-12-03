export const TICKET = /[A-Z][A-Z0-9]+-\d+/;
// Main branches; spaces on them are not tracked.
export const TRUNK = /^(main|master|develop|dev|alpha|beta|staging|production)$|^release\//;

export function ci(checks) {
  if (!checks?.length) return null;
  const states = checks.map((c) => c.conclusion || c.state || c.status);
  if (states.some((s) => /FAIL|ERROR|CANCEL|TIMED_OUT|ACTION_REQUIRED/.test(s))) return "failed";
  if (states.some((s) => /PENDING|QUEUED|IN_PROGRESS|EXPECTED|WAITING/.test(s))) return "running";
  return "passed";
}

// Next step for a branch and whether it is the person's to do.
// pr: undefined = not checked yet, null = no PR. main: the repo's main checkout. gone: the folder was removed.
export function nextStep({ agent, pr, main, gone }) {
  if (agent === "blocked") return { text: "Answer the agent", yours: true };
  if (agent === "working") return { text: "Agent working", yours: false };
  if (gone) return { text: "Worktree removed: close the space", yours: true };
  if (pr === undefined) return { text: "Checking PR…", yours: false };
  if (!pr) return { text: agent === "done" ? "Review, then open a PR" : "Open a PR", yours: true };
  // The main checkout is switched off the branch instead of removed.
  if (pr.state === "MERGED") return { text: main ? "Merged: switch branch" : "Remove the worktree", yours: true };
  if (pr.state === "CLOSED") return { text: main ? "Closed: switch branch" : "Closed: remove the worktree", yours: true };
  if (pr.ci === "failed") return { text: "Fix CI", yours: true };
  if (pr.reviewDecision === "CHANGES_REQUESTED") return { text: "Address review", yours: true };
  if (pr.isDraft) return { text: "Mark ready for review", yours: true };
  if (pr.ci === "running") return { text: "Wait for CI", yours: false };
  if (pr.reviewDecision === "APPROVED") return { text: "Merge", yours: true };
  return { text: "Waiting for review", yours: false };
}
