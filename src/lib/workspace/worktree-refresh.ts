/**
 * Bringing a workspace worktree up to the branch it tracks. Nothing else fetches a worktree after
 * it is created, so a second review of someone's pull request would read the old code.
 *
 * Done here, not by an agent: a rebased branch needs `git reset --hard`, which the managed
 * `blockDangerousBash` hook blocks for agents.
 *
 * Every git call goes through an injected `GitExec`, so this can be tested without a repository. A
 * failing call yields `ok: false` rather than throwing, since most failures (no upstream, dirty
 * tree) are states to report.
 */

import { runGit, type GitExec } from "./git-exec";

export type { GitExec };

export type WorktreeRefreshStatus =
  /** Already at the tracked branch's tip. */
  | "up-to-date"
  /** Moved forward; the old head is an ancestor. */
  | "fast-forwarded"
  /** Upstream was rewritten (force-push or rebase); the old head was discarded. */
  | "reset"
  /** Uncommitted changes — nothing was moved, since moving would discard them. */
  | "dirty"
  /** No tracked remote branch, or it no longer exists on the remote. */
  | "no-upstream"
  /** A git command failed. */
  | "failed";

export interface WorktreeRefreshResult {
  repoName: string;
  status: WorktreeRefreshStatus;
  /** HEAD before the refresh. Empty when it could not be read. */
  fromSha: string;
  /** HEAD after the refresh. Equals `fromSha` when nothing moved. */
  toSha: string;
  /** Tracked branch, e.g. `origin/feature-x`. Empty when there is none. */
  upstream: string;
  /** Ref holding the discarded head after a reset, so it stays recoverable. */
  backupRef?: string;
  /** One line for the operation log: what happened, or why nothing did. */
  detail: string;
}

/** Namespace for pre-reset heads. Outside `refs/heads` and `refs/tags`, so it shows up in neither listing. */
const BACKUP_REF_PREFIX = "refs/aiw-refresh-backup";

function shortSha(sha: string): string {
  return sha.slice(0, 8);
}

/**
 * Fast-forward one worktree onto the branch it tracks, resetting when the remote was rewritten.
 *
 * - A failed fetch is not fatal: the upstream ref from an earlier fetch can still be ahead of HEAD.
 *   The failure is reported in `detail`.
 * - Dirty is checked only once something would move, so local edits on a current worktree report
 *   `up-to-date`.
 * - A dirty worktree is never changed.
 * - The old head is saved to a ref before a reset, because a rewritten upstream and local commits
 *   look the same from here.
 */
export async function refreshWorktree(
  repo: { repoName: string; worktreePath: string },
  git: GitExec = runGit,
): Promise<WorktreeRefreshResult> {
  const { repoName, worktreePath } = repo;
  const base = { repoName, fromSha: "", toSha: "", upstream: "" };

  const head = await git(["rev-parse", "HEAD"], worktreePath);
  if (!head.ok || head.out === "") {
    return { ...base, status: "failed", detail: `${repoName}: not a readable git worktree — ${head.out || "no HEAD"}` };
  }
  const fromSha = head.out;

  const fetched = await git(["fetch", "--prune", "origin"], worktreePath);
  const fetchNote = fetched.ok ? "" : ` (fetch failed: ${fetched.out.split("\n")[0]})`;

  const upstreamRef = await git(["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"], worktreePath);
  const upstream = upstreamRef.ok ? upstreamRef.out : "";
  const target = upstream === "" ? { ok: false, out: "" } : await git(["rev-parse", upstream], worktreePath);
  if (upstream === "" || !target.ok || target.out === "") {
    // Either the branch never tracked a remote, or `--prune` just removed the
    // remote-tracking ref because the branch is gone (a merged or closed PR).
    return {
      ...base,
      fromSha,
      toSha: fromSha,
      status: "no-upstream",
      detail: `${repoName}: no tracked remote branch to refresh from${fetchNote} — reviewing HEAD ${shortSha(fromSha)} as it is`,
    };
  }
  const toSha = target.out;

  if (toSha === fromSha) {
    return {
      ...base,
      fromSha,
      toSha,
      upstream,
      status: "up-to-date",
      detail: `${repoName}: already at ${upstream} ${shortSha(toSha)}${fetchNote}`,
    };
  }

  const ahead = await git(["merge-base", "--is-ancestor", upstream, "HEAD"], worktreePath);
  if (ahead.ok) {
    return {
      ...base,
      fromSha,
      toSha: fromSha,
      upstream,
      status: "up-to-date",
      detail: `${repoName}: ${shortSha(fromSha)} already contains ${upstream}, with local commits on top${fetchNote}`,
    };
  }

  // Tracked modifications only. An untracked file survives both a fast-forward
  // and a reset, so treating one as dirty would refuse a refresh over a stray
  // log or a local `.env`.
  const dirty = await git(["status", "--porcelain", "--untracked-files=no"], worktreePath);
  if (dirty.ok && dirty.out !== "") {
    return {
      ...base,
      fromSha,
      toSha: fromSha,
      upstream,
      status: "dirty",
      detail:
        `${repoName}: NOT refreshed — the worktree has uncommitted changes, and ${upstream} has moved to ` +
        `${shortSha(toSha)}. The review below reads HEAD ${shortSha(fromSha)} plus those local changes, not the pushed branch.`,
    };
  }

  const ff = await git(["merge", "--ff-only", upstream], worktreePath);
  if (ff.ok) {
    return {
      ...base,
      fromSha,
      toSha,
      upstream,
      status: "fast-forwarded",
      detail: `${repoName}: ${shortSha(fromSha)} → ${shortSha(toSha)} (fast-forward onto ${upstream})${fetchNote}`,
    };
  }

  // A refused fast-forward has two very different causes, and only one of them
  // is what a reset is for: upstream was rewritten, so HEAD is no longer on it.
  // If HEAD *is* an ancestor of upstream, git refused for some other reason —
  // an untracked file in the way, an index lock — and resetting would discard
  // working-tree state to work around a problem it does not fix.
  const onUpstream = await git(["merge-base", "--is-ancestor", fromSha, upstream], worktreePath);
  if (onUpstream.ok) {
    return {
      ...base,
      fromSha,
      toSha: fromSha,
      upstream,
      status: "failed",
      detail:
        `${repoName}: could not fast-forward onto ${upstream} even though HEAD is behind it — ` +
        `${ff.out.split("\n")[0]}. Left at ${shortSha(fromSha)}.`,
    };
  }

  const backupRef = `${BACKUP_REF_PREFIX}/${fromSha}`;
  const saved = await git(["update-ref", backupRef, fromSha], worktreePath);
  if (!saved.ok) {
    return {
      ...base,
      fromSha,
      toSha: fromSha,
      upstream,
      status: "failed",
      detail: `${repoName}: not moved onto ${upstream}, because the old head could not be saved — ${saved.out.split("\n")[0]}`,
    };
  }
  const reset = await git(["reset", "--hard", upstream], worktreePath);
  if (!reset.ok) {
    return {
      ...base,
      fromSha,
      toSha: fromSha,
      upstream,
      status: "failed",
      detail: `${repoName}: could not move onto ${upstream} — ${reset.out.split("\n")[0]}`,
    };
  }

  return {
    ...base,
    fromSha,
    toSha,
    upstream,
    status: "reset",
    backupRef,
    detail:
      `${repoName}: ${shortSha(fromSha)} → ${shortSha(toSha)} (${upstream} was rewritten, so HEAD was reset onto it). ` +
      `The old head is kept at \`${backupRef}\`.`,
  };
}

export async function refreshWorktrees(
  repos: { repoName: string; worktreePath: string }[],
  git: GitExec = runGit,
): Promise<WorktreeRefreshResult[]> {
  return Promise.all(repos.map((repo) => refreshWorktree(repo, git)));
}

/** Whether a status means the review that follows reads something other than the pushed branch. */
export function isRefreshWarning(status: WorktreeRefreshStatus): boolean {
  return status === "dirty" || status === "failed";
}

/** One line naming what moved, for the phase result. */
export function summarizeWorktreeRefresh(results: WorktreeRefreshResult[]): string {
  if (results.length === 0) return "No repositories to refresh.";

  const moved = results.filter((r) => r.status === "fast-forwarded" || r.status === "reset");
  const warnings = results.filter((r) => isRefreshWarning(r.status));

  const parts = [
    moved.length > 0 ? `${moved.length} updated` : null,
    results.filter((r) => r.status === "up-to-date").length > 0
      ? `${results.filter((r) => r.status === "up-to-date").length} already current`
      : null,
    results.filter((r) => r.status === "no-upstream").length > 0
      ? `${results.filter((r) => r.status === "no-upstream").length} without a tracked branch`
      : null,
    warnings.length > 0 ? `${warnings.length} left as-is` : null,
  ].filter(Boolean);

  const headline =
    moved.length === 0 && warnings.length === 0 ? "Every worktree was already at its tracked branch" : parts.join(", ");

  return [headline, "", ...results.map((r) => `- ${r.detail}`)].join("\n");
}
