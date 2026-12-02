/**
 * What the PR tab proposes doing about a workspace's PRs, derived from the
 * workspace's inbox item (`inbox/pr.ts`). Nothing here starts anything: every
 * proposal is a button a person presses.
 *
 * Triage is proposed for the item's open comments and its failing-CI reasons,
 * once comments have been quiet for {@link QUIET_MS} so a review arriving in
 * several comments becomes one triage. Comments a triage is working on are in
 * progress, not open, so they are not proposed again.
 */

import type { InboxEntry, InboxReason } from "@/types/inbox";
import type { PrWatchSnapshot } from "@/types/pr-watch";

export const QUIET_MS = 5 * 60_000;

export interface PrSuggestions {
  triage: { commentUrls: string[]; failingRepos: string[] } | null;
  conflicts: string[];
  archive: boolean;
}

export const NO_SUGGESTIONS: PrSuggestions = { triage: null, conflicts: [], archive: false };

export function hasSuggestions(s: PrSuggestions): boolean {
  return s.triage !== null || s.conflicts.length > 0 || s.archive;
}

export interface PrSuggestionInput {
  /** The current worktrees' PRs only. */
  snapshots: PrWatchSnapshot[];
  entries: InboxEntry[];
  reasons: InboxReason[];
  now: number;
}

/** The comments that would be proposed for triage, before the quiet period is applied. */
export function openTriageComments(entries: InboxEntry[]): InboxEntry[] {
  return entries.filter((e) => e.state === "open" && e.url);
}

export function computePrSuggestions(input: PrSuggestionInput): PrSuggestions {
  const comments = openTriageComments(input.entries);
  const failingRepos = input.reasons.filter((r) => r.kind === "ci-failing").map((r) => r.repoName);
  const lastComment = comments.reduce((max, e) => Math.max(max, Date.parse(e.occurredAt) || 0), 0);
  const quiet = input.now - lastComment >= QUIET_MS;

  return {
    triage:
      quiet && (comments.length > 0 || failingRepos.length > 0)
        ? { commentUrls: comments.map((e) => e.url!), failingRepos }
        : null,
    conflicts: input.reasons.filter((r) => r.kind === "conflict").map((r) => r.repoName),
    archive: input.snapshots.length > 0 && input.snapshots.every((s) => s.state !== "OPEN"),
  };
}
