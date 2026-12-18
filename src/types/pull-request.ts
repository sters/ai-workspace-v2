/**
 * The PR-integration model behind the workspace's Pull Requests tab.
 *
 * Scoped to the PR on each worktree's own branch — the same PR
 * `checkExistingPR` looks for — not to every open PR in the repository. The tab
 * is a view of this workspace's work, so a PR nobody in the workspace created
 * has no thread here that a triage could act on.
 */

/** Where a review thread stands after a human looked at it in the tab. */
export type PrThreadVerdict = "valid" | "invalid" | "unclear";

export interface PrReviewComment {
  /** Permalink to the individual comment (`...#discussion_r123`). */
  url: string;
  author: string;
  body: string;
  createdAt: string;
}

/**
 * What a selectable comment is on GitHub.
 *
 * `review-thread` is an inline thread anchored to a diff line. `comment` (a
 * top-level comment on the PR's conversation) and `review` (the summary body a
 * reviewer wrote when submitting a review) are anchored to no line and have no
 * thread to reply in or resolve, so `create-pr` answers them with a PR comment
 * and hides them as resolved instead.
 */
export type PrThreadKind = "review-thread" | "comment" | "review";

export interface PrReviewThread {
  /**
   * GraphQL node id — `PRRT_…` for a review thread, `IC_…` / `PRR_…` for a
   * conversation comment or review body — not the comment's numeric id. This is
   * the key everything downstream joins on: the validation store, the `## PR
   * Review Threads` rows a triage writes, and the reply/resolve (or hide) call
   * `create-pr` makes.
   */
  id: string;
  kind: PrThreadKind;
  /**
   * Whether GitHub considers it settled: a resolved thread, or a conversation
   * comment / review that was hidden (minimized). Either way it needs no decision,
   * so the tab hides it until asked.
   */
  isResolved: boolean;
  isOutdated: boolean;
  /** The review's state (`CHANGES_REQUESTED`, `COMMENTED`, …), for `kind: "review"` only. */
  reviewState?: string;
  /** File the thread is anchored to, or null for a thread on no longer existing lines. */
  path: string | null;
  line: number | null;
  comments: PrReviewComment[];
}

/**
 * Normalized CI state, collapsing GitHub's two unrelated vocabularies — a
 * CheckRun's `status` + `conclusion`, and a legacy StatusContext's single
 * `state` — into one set.
 *
 * `queued` and `running` stay **separate** because they answer different
 * questions for someone deciding whether to wait: a queued run has not started,
 * so it has no logs yet and nothing about its outcome is knowable, while a
 * running one is producing output now. Likewise `skipped` / `cancelled` /
 * `unknown` are their own states rather than being folded into pass or fail —
 * each is a thing GitHub actually said, and guessing which side it falls on is
 * how a summary ends up claiming a PR is green.
 */
export type PrCheckState =
  | "success"
  | "failure"
  | "running"
  | "queued"
  | "skipped"
  | "cancelled"
  | "unknown";

export interface PrCheck {
  name: string;
  state: PrCheckState;
  /** Link to the run's logs, when GitHub gives one. */
  url: string | null;
}

export interface PrChecksSummary {
  /** Per-check detail, failures first, then running, then queued. */
  checks: PrCheck[];
  /**
   * One count per state. Complete rather than a chosen subset, so adding a state
   * cannot leave a bucket of checks uncounted anywhere that reads this.
   */
  counts: Record<PrCheckState, number>;
  /**
   * Whether GitHub reported any checks at all. `false` means the PR has no CI
   * configured, which is not the same as everything passing.
   */
  reported: boolean;
}

/**
 * A failing check's log, read on demand when a human triages it.
 *
 * Absent-log cases carry a `reason` instead of an empty `excerpt`, because "the
 * job printed nothing" and "this check's log lives on an external CI" lead to
 * different TODO items — one reproduces locally, the other has to say where to
 * look.
 */
export interface PrCheckFailureLog {
  repoName: string;
  /** Check name as GitHub reports it, matching `PrCheck.name`. */
  name: string;
  url: string | null;
  /** Failing-step log tail, gh's line prefixes stripped. Null when unreadable. */
  excerpt: string | null;
  /** Why there is no excerpt. Set exactly when `excerpt` is null. */
  reason?: string;
  /** Whether lines were dropped from the front to fit the excerpt bounds. */
  truncated: boolean;
}

export interface WorkspacePullRequest {
  /** Workspace repo alias, e.g. `my-service`. */
  repoName: string;
  /** e.g. `github.com/org/my-service`. */
  repoPath: string;
  worktreePath: string;
  /** Host the PR lives on — `github.com`, or an enterprise host. */
  host: string;
  owner: string;
  /** Repository name as GitHub knows it, which can differ from `repoName`. */
  repo: string;
  number: number;
  url: string;
  title: string;
  /** OPEN / CLOSED / MERGED. */
  state: string;
  isDraft: boolean;
  headRefName: string;
  /**
   * Head commit as GitHub has it. Compared against what the last review
   * recorded, to tell whether the PR has moved since — and against the
   * worktree's HEAD, to tell whether the local checkout still matches it.
   */
  headSha: string;
  baseRefName: string;
  author: string;
  updatedAt: string;
  /** MERGEABLE / CONFLICTING / UNKNOWN (GitHub still computing). */
  mergeable?: string;
  threads: PrReviewThread[];
  /** CI on the PR's head commit, read in the same round trip as the threads. */
  checks: PrChecksSummary;
}

/**
 * A repo that produced no PR, kept rather than dropped: "this repo has no PR
 * yet" and "`gh` failed" are different situations and the tab should say which.
 */
export interface PullRequestProblem {
  repoName: string;
  reason: string;
}

/**
 * One human's judgment on one review thread, produced by the validate
 * operation. Persisted so the verdict survives a page reload and can be fed
 * into a later triage — the validate → triage route.
 */
export interface PrThreadValidation {
  threadId: string;
  repoName: string;
  /** Permalink of the thread's first comment, for display without the PR list. */
  commentUrl: string;
  verdict: PrThreadVerdict;
  /** What the reviewer is asking for, restated plainly. */
  interpretation: string;
  /** Why the ask holds or does not hold against the code as it stands. */
  reasoning: string;
  /** What to do about it — or why nothing needs doing. */
  recommendation: string;
  /** `file:line` references the verdict rests on. */
  evidence: string[];
  validatedAt: string;
}

/** `artifacts/pr-validations.json`, keyed by thread node id. */
export interface PrValidationStore {
  version: 1;
  validations: Record<string, PrThreadValidation>;
}

/** One repository's PR, or why it has none — at least one of the two is set. */
export interface RepoPullRequestRead {
  pr?: WorkspacePullRequest;
  problem?: PullRequestProblem;
}

/**
 * The Pull Requests tab's first read: the repositories it then reads one by one,
 * so a slow `gh` on one repository does not hold back the others.
 */
export interface WorkspacePullRequestRepos {
  repos: {
    repoName: string;
    repoPath: string;
    /** The PR's last full read the PR watcher (or a tab) recorded, when there is one. */
    stored?: { pr: WorkspacePullRequest; checkedAt: string };
  }[];
  validations: Record<string, PrThreadValidation>;
}
