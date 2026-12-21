/**
 * What a triage of a workspace's PRs covers, shared by the Pull Requests tab and
 * the inbox: the review threads and failing checks it is started on, and how a
 * thread is quoted to the triage instruction.
 */

import type { TriageThread } from "@/lib/templates/prompts/triage-pr-comments";
import type { PrCheck, PrReviewThread, WorkspacePullRequest } from "@/types/pull-request";

/**
 * Which rows a human can tick for triage.
 *
 * `failure` only. A queued or running check has no verdict yet, and `skipped` /
 * `cancelled` / `unknown` were never run to one — triaging any of them would
 * commission a fix for a failure nobody has seen.
 */
export function isTriageableCheck(check: PrCheck): boolean {
  return check.state === "failure";
}

export interface TriageTargets {
  threads: { pr: WorkspacePullRequest; thread: PrReviewThread }[];
  checks: { pr: WorkspacePullRequest; check: PrCheck }[];
}

/**
 * The unresolved threads holding one of the comments, and the failing checks of
 * the failing repositories, on PRs that still take fixes (not merged).
 */
export function pickTriageTargets(
  pullRequests: WorkspacePullRequest[],
  pick: { commentUrls: string[]; failingRepos: string[] },
): TriageTargets {
  const urls = new Set(pick.commentUrls);
  const failing = new Set(pick.failingRepos);
  const open = pullRequests.filter((pr) => pr.state !== "MERGED");
  return {
    threads: open.flatMap((pr) =>
      pr.threads
        .filter((thread) => !thread.isResolved && thread.comments.some((c) => urls.has(c.url)))
        .map((thread) => ({ pr, thread })),
    ),
    checks: open.flatMap((pr) =>
      failing.has(pr.repoName) ? pr.checks.checks.filter(isTriageableCheck).map((check) => ({ pr, check })) : [],
    ),
  };
}

export function toTriageThread(pr: WorkspacePullRequest, thread: PrReviewThread, note?: string): TriageThread {
  return {
    note,
    id: thread.id,
    kind: thread.kind,
    reviewState: thread.reviewState,
    repoName: pr.repoName,
    prUrl: pr.url,
    path: thread.path,
    line: thread.line,
    commentUrl: thread.comments[0]?.url ?? pr.url,
    author: thread.comments[0]?.author ?? "(unknown)",
    body: thread.comments.map((c) => `${c.author}:\n${c.body}`).join("\n\n--- reply ---\n\n"),
  };
}
