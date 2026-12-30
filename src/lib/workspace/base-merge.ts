/**
 * Merging a pull request's base branch back into its branch: fetch, merge `--no-ff`,
 * and afterwards commit and push. An agent resolves the conflicts in between.
 *
 * The commit and the push are done here, not by that agent, so the check for leftover
 * conflict markers cannot be skipped.
 *
 * Every git call goes through an injected `GitExec`, so this can be tested without a
 * repository. A failing call yields `ok: false` rather than throwing, since most
 * failures (dirty tree, rejected push) are states to report.
 */

import { runGit, type GitExec } from "./git-exec";

export type { GitExec };

/** What the deterministic merge attempt left behind. */
export type BaseMergeStage =
  /** The base is in HEAD *and* in the commit the pull request holds. Nothing to do. */
  | "already-current"
  /**
   * The base is in HEAD but not in the pull request's head commit: the merge
   * exists only in this worktree. Nothing to merge, everything to push.
   */
  | "unpushed"
  /** `git merge --no-ff` succeeded on its own and created the merge commit. */
  | "clean"
  /** The merge stopped with conflicts; the index holds them, awaiting resolution. */
  | "conflicted"
  /** Uncommitted changes — nothing was attempted, since a merge would touch them. */
  | "dirty"
  /** The pull request holds commits this worktree does not, so any push would be rejected. */
  | "stale"
  /** A git command failed, or the worktree is not in a state to merge into. */
  | "failed";

export interface BaseMergeAttempt {
  repoName: string;
  stage: BaseMergeStage;
  /** Paths git left unmerged. Non-empty only for `conflicted`. */
  conflictedFiles: string[];
  /** HEAD before the merge. Empty when it could not be read. */
  fromSha: string;
  /** The worktree's branch, as `git symbolic-ref` reports it. */
  branch: string;
  /** One line for the operation log: what happened, or why nothing did. */
  detail: string;
}

/** The per-repository record the pipeline reports, after commit and push. */
export interface BaseMergeOutcome {
  repoName: string;
  prUrl: string;
  baseBranch: string;
  status:
    /** The base was already in the branch. */
    | "already-current"
    /** A merge commit was created and pushed. */
    | "pushed"
    /** Conflicts survived the resolution attempt; the merge was rolled back. */
    | "unresolved"
    /** Uncommitted changes in the worktree; nothing was attempted. */
    | "dirty"
    /** The merge itself could not be run or completed. */
    | "failed"
    /** The merge landed locally but the remote refused it. */
    | "push-failed";
  /** Whether an agent had to resolve conflicts to get there. */
  aiResolved: boolean;
  conflictedFiles: string[];
  detail: string;
}

function firstLine(text: string): string {
  return text.split("\n")[0]?.trim() ?? "";
}

function shortSha(sha: string): string {
  return sha.slice(0, 8);
}

function lines(text: string): string[] {
  return text
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l !== "");
}

/**
 * Conflict markers left in the index, over the paths that were conflicted.
 *
 * Checks the staged content, since that is what a commit would carry, and only the
 * conflicted paths, since other files may contain such lines legitimately.
 * `git grep` exits 1 and says nothing when it matches nothing; any other failure
 * leaves the files unchecked, so they all count as still marked.
 */
export async function findConflictMarkers(
  worktreePath: string,
  files: string[],
  git: GitExec = runGit,
): Promise<string[]> {
  if (files.length === 0) return [];
  const result = await git(["grep", "--cached", "-I", "-l", "-E", "^(<<<<<<<|>>>>>>>) ", "--", ...files], worktreePath);
  if (!result.ok) return result.out === "" ? [] : files;
  return lines(result.out);
}

/**
 * Fetch `origin/<base>` and merge it into the worktree's branch with `--no-ff`.
 *
 * What counts as done is decided by the commit the pull request holds (`prHeadSha`), not
 * by the worktree, because GitHub judges the pushed head. When only the local HEAD
 * contains the base, the outcome is `unpushed`: nothing to merge, everything to push.
 *
 * - The base ref is fetched with an explicit forced refspec. A plain `git fetch origin
 *   <base>` may leave `refs/remotes/origin/<base>` stale and still exit 0.
 * - The branch is checked against the PR's head ref first, because the result is pushed
 *   to that PR's branch.
 * - A worktree behind the pushed head is refused: its push would be rejected.
 * - A merge already in progress is refused; it belongs to whoever started it.
 * - A failed fetch is not fatal. An `origin/<base>` from an earlier fetch is still worth
 *   merging.
 * - `already-current` is decided before the dirty check, so local edits are not reported
 *   when there is nothing to merge.
 * - A merge that failed with no unmerged paths is rolled back, so later phases do not
 *   find the worktree half-merged.
 *
 * Every verdict names the shas it rests on.
 */
export async function mergeBaseIntoBranch(
  repo: { repoName: string; worktreePath: string },
  opts: {
    baseBranch: string;
    expectedBranch?: string;
    /**
     * The pull request's head commit, as GitHub holds it. Absent falls back to
     * the local `refs/remotes/origin/<branch>`, which keeps the function usable
     * without a PR at the cost of trusting a ref this run did not refresh.
     */
    prHeadSha?: string;
  },
  git: GitExec = runGit,
): Promise<BaseMergeAttempt> {
  const { repoName, worktreePath } = repo;
  const { baseBranch, expectedBranch } = opts;
  const baseRef = `origin/${baseBranch}`;
  const base = { repoName, conflictedFiles: [] as string[], fromSha: "", branch: "" };

  const head = await git(["rev-parse", "HEAD"], worktreePath);
  if (!head.ok || head.out === "") {
    return {
      ...base,
      stage: "failed",
      detail: `${repoName}: not a readable git worktree — ${head.out || "no HEAD"}`,
    };
  }
  const fromSha = head.out;

  const branchRef = await git(["symbolic-ref", "--short", "HEAD"], worktreePath);
  if (!branchRef.ok || branchRef.out === "") {
    return {
      ...base,
      fromSha,
      stage: "failed",
      detail: `${repoName}: HEAD is detached, so there is no branch to merge into or push`,
    };
  }
  const branch = branchRef.out;

  if (expectedBranch && expectedBranch !== "" && branch !== expectedBranch) {
    return {
      ...base,
      fromSha,
      branch,
      stage: "failed",
      detail:
        `${repoName}: the worktree is on \`${branch}\` but the pull request's head is \`${expectedBranch}\` — ` +
        `left alone, since merging here would push this branch's commits onto that PR`,
    };
  }

  const inMerge = await git(["rev-parse", "--verify", "--quiet", "MERGE_HEAD"], worktreePath);
  if (inMerge.ok && inMerge.out !== "") {
    return {
      ...base,
      fromSha,
      branch,
      stage: "failed",
      detail: `${repoName}: a merge is already in progress in this worktree — finish or abort it first`,
    };
  }

  const fetched = await git(
    ["fetch", "--force", "origin", `refs/heads/${baseBranch}:refs/remotes/origin/${baseBranch}`],
    worktreePath,
  );
  const fetchNote = fetched.ok ? "" : ` (fetch failed: ${firstLine(fetched.out)})`;

  const baseRev = await git(["rev-parse", "--verify", baseRef], worktreePath);
  if (!baseRev.ok || baseRev.out === "") {
    return {
      ...base,
      fromSha,
      branch,
      stage: "failed",
      detail: `${repoName}: \`${baseRef}\` could not be resolved${fetchNote || ` — ${firstLine(baseRev.out)}`}`,
    };
  }
  const baseSha = baseRev.out;

  // The commit GitHub computes the PR's mergeability from.
  const pushedSha = await (async () => {
    const given = opts.prHeadSha?.trim();
    if (given) return given;
    const tracked = await git(["rev-parse", "--verify", `refs/remotes/origin/${branch}`], worktreePath);
    return tracked.ok ? tracked.out : "";
  })();
  const pushedLabel = pushedSha === "" ? "(unknown)" : shortSha(pushedSha);

  const pushedIsBehind =
    pushedSha === "" ||
    pushedSha === fromSha ||
    (await git(["merge-base", "--is-ancestor", pushedSha, "HEAD"], worktreePath)).ok;

  if (!pushedIsBehind) {
    return {
      ...base,
      fromSha,
      branch,
      stage: "stale",
      detail:
        `${repoName}: the worktree is at ${shortSha(fromSha)} but the pull request's head is ${pushedLabel}, ` +
        `which this worktree does not contain${fetchNote} — a merge here could only be pushed as a ` +
        `non-fast-forward, so nothing was attempted. Bring the worktree onto the pushed branch and run this again.`,
    };
  }

  if ((await git(["merge-base", "--is-ancestor", baseRef, "HEAD"], worktreePath)).ok) {
    if (pushedSha === fromSha) {
      return {
        ...base,
        fromSha,
        branch,
        stage: "already-current",
        detail:
          `${repoName}: \`${branch}\` already contains ${baseRef} ${shortSha(baseSha)}, and the pull request ` +
          `holds that same commit ${shortSha(fromSha)}${fetchNote}`,
      };
    }
    return {
      ...base,
      fromSha,
      branch,
      stage: "unpushed",
      detail:
        `${repoName}: \`${branch}\` contains ${baseRef} ${shortSha(baseSha)} at ${shortSha(fromSha)}, but the ` +
        `pull request's head ${pushedLabel} does not — the merge is local only${fetchNote}`,
    };
  }

  const dirty = await git(["status", "--porcelain", "--untracked-files=no"], worktreePath);
  if (dirty.ok && dirty.out !== "") {
    return {
      ...base,
      fromSha,
      branch,
      stage: "dirty",
      detail:
        `${repoName}: NOT merged — the worktree has uncommitted changes, and a merge of ${baseRef} would ` +
        `touch them. Commit or stash them and run this again.`,
    };
  }

  const merge = await git(["merge", "--no-ff", "--no-edit", baseRef], worktreePath);
  if (merge.ok) {
    return {
      ...base,
      fromSha,
      branch,
      stage: "clean",
      detail: `${repoName}: merged ${baseRef} ${shortSha(baseSha)} into \`${branch}\` with no conflicts${fetchNote}`,
    };
  }

  const unmerged = lines((await git(["diff", "--name-only", "--diff-filter=U"], worktreePath)).out);
  if (unmerged.length === 0) {
    await git(["merge", "--abort"], worktreePath);
    return {
      ...base,
      fromSha,
      branch,
      stage: "failed",
      detail: `${repoName}: \`git merge --no-ff ${baseRef}\` failed with no conflicts to resolve — ${firstLine(merge.out)}. The merge was rolled back.`,
    };
  }

  return {
    ...base,
    fromSha,
    branch,
    conflictedFiles: unmerged,
    stage: "conflicted",
    detail: `${repoName}: merging ${baseRef} ${shortSha(baseSha)} conflicts in ${unmerged.length} file(s): ${unmerged.join(", ")}`,
  };
}

/**
 * Roll an in-progress merge back when the phase itself ends early (a thrown error,
 * or a budget that ran out mid-resolution), so the worktree is not left dirty with
 * an unchecked resolution.
 */
export async function abortMerge(repo: { worktreePath: string }, git: GitExec = runGit): Promise<void> {
  await git(["merge", "--abort"], repo.worktreePath);
}

export interface ConflictFinalizeResult {
  ok: boolean;
  /** Paths still unmerged, or still carrying conflict markers in the index. */
  unresolved: string[];
  /** True when the merge was rolled back, so the worktree is where it started. */
  aborted: boolean;
  detail: string;
}

/**
 * Turn a resolved conflict into the merge commit, or roll the merge back.
 *
 * Judged from git and the staged content, not from what the resolver reports: an unmerged
 * path or a leftover conflict marker rolls the merge back, because the next step pushes to
 * an open pull request.
 *
 * A merge the resolver committed itself is accepted. Its prompt forbids that, but the tool
 * grants do not reliably prevent it.
 */
export async function finalizeConflictedMerge(
  repo: { repoName: string; worktreePath: string },
  conflictedFiles: string[],
  git: GitExec = runGit,
): Promise<ConflictFinalizeResult> {
  const { repoName, worktreePath } = repo;

  const rollback = async (unresolved: string[], detail: string): Promise<ConflictFinalizeResult> => {
    await git(["merge", "--abort"], worktreePath);
    return { ok: false, unresolved, aborted: true, detail };
  };

  const unmerged = lines((await git(["diff", "--name-only", "--diff-filter=U"], worktreePath)).out);
  if (unmerged.length > 0) {
    return await rollback(
      unmerged,
      `${repoName}: ${unmerged.length} file(s) are still unresolved (${unmerged.join(", ")}). The merge was rolled back, so the branch is unchanged.`,
    );
  }

  const marked = await findConflictMarkers(worktreePath, conflictedFiles, git);
  if (marked.length > 0) {
    return await rollback(
      marked,
      `${repoName}: conflict markers are still staged in ${marked.join(", ")}. The merge was rolled back rather than pushed.`,
    );
  }

  const inMerge = await git(["rev-parse", "--verify", "--quiet", "MERGE_HEAD"], worktreePath);
  if (!inMerge.ok || inMerge.out === "") {
    return {
      ok: true,
      unresolved: [],
      aborted: false,
      detail: `${repoName}: conflicts resolved; the merge was already committed in the worktree`,
    };
  }

  const commit = await git(["commit", "--no-edit"], worktreePath);
  if (!commit.ok) {
    return await rollback(
      conflictedFiles,
      `${repoName}: the resolved merge could not be committed — ${firstLine(commit.out)}. The merge was rolled back.`,
    );
  }

  return {
    ok: true,
    unresolved: [],
    aborted: false,
    detail: `${repoName}: conflicts resolved in ${conflictedFiles.length} file(s) and committed`,
  };
}

/**
 * Push the merge to the branch the pull request is open on.
 *
 * Never `--force`: a rejected push means the remote has commits this worktree has
 * not seen.
 */
export async function pushMergedBranch(
  repo: { repoName: string; worktreePath: string },
  branch: string,
  git: GitExec = runGit,
): Promise<{ ok: boolean; detail: string }> {
  const push = await git(["push", "origin", branch], repo.worktreePath);
  if (push.ok) {
    return { ok: true, detail: `${repo.repoName}: pushed \`${branch}\` to origin` };
  }
  return {
    ok: false,
    detail:
      `${repo.repoName}: the merge is committed locally but the push was rejected — ${firstLine(push.out)}. ` +
      `The pull request still shows the un-merged branch.`,
  };
}

/**
 * The merge phase's own result block: what state each repository's worktree is
 * in before anything is resolved, committed or pushed.
 *
 * This one says what the merge did; `summarizeBaseMerges` says what reached the pull
 * request.
 */
export function summarizeBaseMergeAttempts(attempts: BaseMergeAttempt[]): string {
  if (attempts.length === 0) return "No repositories were merged.";

  const count = (...stages: BaseMergeStage[]) => attempts.filter((a) => stages.includes(a.stage)).length;

  const parts = [
    count("clean") > 0 ? `${count("clean")} merged cleanly` : null,
    count("conflicted") > 0 ? `${count("conflicted")} with conflicts to resolve` : null,
    count("unpushed") > 0 ? `${count("unpushed")} already merged but unpushed` : null,
    count("already-current") > 0 ? `${count("already-current")} already current` : null,
    count("dirty", "stale", "failed") > 0 ? `${count("dirty", "stale", "failed")} left alone` : null,
  ].filter(Boolean);

  return [parts.join(", "), "", ...attempts.map((a) => `- ${a.detail}`)].join("\n");
}

/** Whether an outcome is one a human has to look at. */
export function isBaseMergeProblem(status: BaseMergeOutcome["status"]): boolean {
  return status !== "already-current" && status !== "pushed";
}

/** One block for the phase result: what landed, and what needs a human. */
export function summarizeBaseMerges(outcomes: BaseMergeOutcome[]): string {
  if (outcomes.length === 0) {
    return "No open pull requests to merge the base branch into.";
  }

  const pushed = outcomes.filter((o) => o.status === "pushed");
  const resolved = pushed.filter((o) => o.aiResolved);
  const current = outcomes.filter((o) => o.status === "already-current");
  const problems = outcomes.filter((o) => isBaseMergeProblem(o.status));

  const parts = [
    pushed.length > 0
      ? `${pushed.length} pushed${resolved.length > 0 ? ` (${resolved.length} after resolving conflicts)` : ""}`
      : null,
    current.length > 0 ? `${current.length} already current` : null,
    problems.length > 0 ? `${problems.length} needing attention` : null,
  ].filter(Boolean);

  // Names whose state it describes: the pull request's, not the worktree's.
  const headline =
    problems.length === 0 && pushed.length === 0
      ? "Every pull request already holds its base branch"
      : parts.join(", ");

  const body = outcomes.map((o) => `- ${o.detail}${o.prUrl ? `\n  - ${o.prUrl}` : ""}`);

  const footer =
    pushed.length > 0
      ? [
          "",
          "The merge commits are pushed, so the pull requests' CI now runs against them — " +
            "nothing here ran the repositories' own lint / test / build. Check the Pull Requests tab for red checks.",
        ]
      : [];

  return [headline, "", ...body, ...footer].join("\n");
}
