/**
 * The PR source of the inbox: one item per workspace, holding the PR comments
 * that may need triage, with failing CI and conflicts as reasons. Computed from
 * what the PR watcher recorded (`pr_events` and the snapshots), so applying it
 * again changes nothing.
 *
 * A comment is taken from a person, or from a code-review bot's review or
 * inline comment; a bot's conversation comment is a notice (deploy previews,
 * coverage) and the gh user's own comments are aiw's, so both are left out.
 * Every comment on a merged PR counts as settled on GitHub.
 */

import type { InboxEntryInput } from "@/lib/db/inbox";
import type { InboxReason } from "@/types/inbox";
import type { PrEvent, PrWatchSnapshot } from "@/types/pr-watch";

const REVIEW_COMMENT_URL = /#(pullrequestreview-|discussion_r)/;

function isTriageComment(e: PrEvent, self: string | null): boolean {
  if (e.kind !== "comment" || !e.url || e.author === self) return false;
  return !e.author?.endsWith("[bot]") || REVIEW_COMMENT_URL.test(e.url);
}

export interface PrInboxInput {
  /** The current worktrees' PRs only. */
  snapshots: PrWatchSnapshot[];
  events: PrEvent[];
  /** The gh user's login; aiw comments as this user. Null when gh cannot say, and then nothing new is taken in. */
  self: string | null;
  /** The workspace's `pr_handled` time from before the inbox: comments up to it start as done. */
  legacyHandledAt: string | null;
  /** Comments `check-pr-triage` judged addressed before the inbox. */
  legacyAddressed: string[];
  reasonsDismissedAt: string | null;
  /** When one repository's failing CI was let go on its own. */
  ciDismissedAt: Record<string, string>;
}

export interface PrInboxPlan {
  /** Every triage comment with the state it starts in; recording one already there changes nothing. */
  entries: InboxEntryInput[];
  /** Comments now dealt with on GitHub: thread resolved or hidden, the gh user replied after them, or their PR merged. */
  settledOnGitHub: string[];
  reasons: InboxReason[];
}

function latest(events: PrEvent[], kind: PrEvent["kind"], repoName: string): string | null {
  return events.filter((e) => e.kind === kind && e.repoName === repoName).at(-1)?.occurredAt ?? null;
}

export function planPrInbox(input: PrInboxInput): PrInboxPlan {
  const settled = new Set(input.snapshots.flatMap((s) => s.settledComments));
  const addressed = new Set(input.legacyAddressed);
  const merged = new Set(input.snapshots.filter((s) => s.state === "MERGED").map((s) => s.repoName));

  const comments = input.events.filter((e) => isTriageComment(e, input.self));
  for (const e of comments) if (merged.has(e.repoName)) settled.add(e.url!);
  const entries = comments.map((e): InboxEntryInput => {
    const start = settled.has(e.url!)
      ? ({ state: "done", settledBy: "github" } as const)
      : addressed.has(e.url!)
        ? ({ state: "done", settledBy: "judge" } as const)
        : input.legacyHandledAt !== null && e.occurredAt <= input.legacyHandledAt
          ? ({ state: "done", settledBy: "legacy" } as const)
          : ({ state: "open", settledBy: null } as const);
    return {
      key: e.url!,
      author: e.author,
      authorName: null,
      body: e.body,
      url: e.url,
      occurredAt: e.occurredAt,
      ...start,
    };
  });

  const reasons: InboxReason[] = [];
  for (const s of input.snapshots.filter((s) => s.state === "OPEN")) {
    if (s.ci === "failing") {
      const since = latest(input.events, "ci-failing", s.repoName);
      const dismissed = [input.reasonsDismissedAt, input.ciDismissedAt[s.repoName]].some(
        (at) => at != null && (since === null || since <= at),
      );
      if (!dismissed) reasons.push({ kind: "ci-failing", repoName: s.repoName, since });
    }
    if (s.mergeable === "CONFLICTING") {
      reasons.push({ kind: "conflict", repoName: s.repoName, since: latest(input.events, "conflict", s.repoName) });
    }
  }

  // Taken in while gh could not say whose they are.
  const own = input.self === null ? [] : input.events.filter((e) => e.kind === "comment" && e.author === input.self);

  return {
    entries: input.self === null ? [] : entries,
    settledOnGitHub: [
      ...comments.filter((e) => settled.has(e.url!)).map((e) => e.url!),
      ...own.flatMap((e) => (e.url ? [e.url] : [])),
    ],
    reasons,
  };
}
