/**
 * The inbox: what needs the person's attention, from every source, in one
 * list. An item (a Slack thread or DM, a workspace's PRs) holds entries (the
 * messages and comments in it); each entry is open, in progress or done, and
 * an item may also carry reasons (a state such as failing CI) that keep it open
 * while they hold.
 */

export type InboxSource = "slack" | "pr";

/**
 * `personal`: a mention of the person or a DM. `thread`: a reply in a thread the
 * person wrote in. `broadcast`: @here / @channel / a user group they belong to.
 * `pr`: a workspace's pull requests. `thread` and `broadcast` are dismissed on
 * their own after {@link INBOX_AUTO_DISMISS_MS}.
 */
export const INBOX_SECTIONS = ["personal", "thread", "broadcast", "pr"] as const;
export type InboxSection = (typeof INBOX_SECTIONS)[number];

export type InboxEntryState = "open" | "in_progress" | "done";

/**
 * Who closed an entry: the person's own reply on Slack, GitHub (thread resolved
 * or hidden, or the gh user replied), the triage judge, the person from the
 * inbox (`person` done, `dismissed` let go), the auto-dismissal, the workspace's
 * archive, or the PR state recorded before the inbox existed (`legacy`).
 */
export type InboxSettledBy = "reply" | "github" | "judge" | "person" | "dismissed" | "auto" | "archived" | "legacy";

export const INBOX_AUTO_DISMISS_MS = 3 * 24 * 60 * 60 * 1000;
/** A closed entry's body is cleared this long after it closed. */
export const INBOX_BODY_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;

export interface InboxReason {
  kind: "ci-failing" | "conflict";
  repoName: string;
  /** When the state began, as far as the watcher recorded it. */
  since: string | null;
}

export interface InboxEntry {
  id: number;
  key: string;
  author: string | null;
  authorName: string | null;
  body: string;
  url: string | null;
  occurredAt: string;
  state: InboxEntryState;
  settledBy: InboxSettledBy | null;
  /** The triage judge's reason, when it judged the entry. */
  note: string | null;
  /** The operation working on an `in_progress` entry. */
  operationId: string | null;
}

export interface InboxItem {
  id: number;
  source: InboxSource;
  key: string;
  section: InboxSection;
  /** The workspace a PR item belongs to, or the one created from a Slack item. */
  workspace: string | null;
  title: string;
  url: string | null;
  /** Source-specific: Slack's `channel`, `threadTs`, `channelType`. */
  meta: Record<string, string>;
  reasons: InboxReason[];
  reasonsDismissedAt: string | null;
  draft: string | null;
  draftOperationId: string | null;
  updatedAt: string;
  entries: InboxEntry[];
  status: InboxEntryState;
}

export interface InboxGap {
  source: InboxSource;
  startedAt: string;
  endedAt: string;
}
