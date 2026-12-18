/**
 * The PR watcher: reads the PR on every worktree branch of each unarchived
 * workspace and records what changed as `pr_events`. It only observes; nothing
 * here acts on an event. Which PRs are read on a given tick is decided by
 * `scheduler.ts`.
 */

import { readdir } from "node:fs/promises";
import path from "node:path";
import { getWorkspaceDir } from "@/lib/config";
import { getArchivedNameSet } from "@/lib/db/archives";
import {
  addInboxEntry,
  findInboxItemId,
  getInboxItem,
  reopenFailedInboxEntries,
  setInboxItemReasons,
  settleInboxEntries,
  upsertInboxItem,
} from "@/lib/db/inbox";
import { getOperation } from "@/lib/db/operations";
import {
  getPrHandledAt,
  getPrSnapshot,
  listAddressedTriageComments,
  listPrEvents,
  listPrSnapshots,
  savePrObservation,
} from "@/lib/db/pr-watch";
import { planPrInbox } from "@/lib/inbox/pr";
import { findRunningOpsByWorkspace } from "@/lib/pipeline/store";
import { pathExists } from "@/lib/fs";
import { listWorkspaceRepos } from "@/lib/workspace/git";
import { runGit } from "@/lib/workspace/git-exec";
import { execArgs } from "@/lib/workspace/helpers";
import { readRepoPullRequest } from "@/lib/workspace/pr-threads";
import type { InboxItem } from "@/types/inbox";
import type { PrWatchSnapshot } from "@/types/pr-watch";
import type { PrReviewThread, WorkspacePullRequest } from "@/types/pull-request";
import type { WorkspaceRepo } from "@/types/workspace";
import { observePr } from "./observe";
import type { Notification, WatchTarget } from "./scheduler";
import { computePrSuggestions, NO_SUGGESTIONS, type PrSuggestions } from "./suggestions";

const TERMINAL_STATES = new Set(["MERGED", "CLOSED"]);

export async function listUnarchivedWorkspaceNames(): Promise<string[]> {
  const dir = getWorkspaceDir();
  if (!(await pathExists(dir))) return [];
  const archived = getArchivedNameSet();
  const names: string[] = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (!entry.isDirectory() || archived.has(entry.name)) continue;
    if (await pathExists(path.join(dir, entry.name, "README.md"))) names.push(entry.name);
  }
  return names;
}

export async function listWatchTargets(): Promise<WatchTarget[]> {
  const targets: WatchTarget[] = [];
  for (const workspace of await listUnarchivedWorkspaceNames()) {
    for (const repo of await listWorkspaceRepos(workspace)) targets.push({ workspace, repo });
  }
  return targets;
}

/**
 * Read one worktree's PR and record what changed. `pr` is the PR when it is
 * open and was read in full, else null (no PR, merged or closed, or a partial read).
 */
export async function observeRepoPr(
  workspace: string,
  repo: WorkspaceRepo,
  read: typeof readRepoPullRequest = readRepoPullRequest,
): Promise<{ pr: WorkspacePullRequest | null; events: number }> {
  const prev = getPrSnapshot(workspace, repo.repoName);
  if (prev && TERMINAL_STATES.has(prev.state)) return { pr: null, events: 0 };

  const result = await read(repo);
  // A PR read without its threads and CI would look like every check vanished.
  if (!result.pr || result.problem) return { pr: null, events: 0 };

  const { events, snapshot } = observePr(prev, result.pr, workspace, new Date().toISOString(), await ghLogin());
  savePrObservation(snapshot, events);
  await syncPrInbox(workspace);
  return { pr: TERMINAL_STATES.has(result.pr.state) ? null : result.pr, events: events.length };
}

/**
 * Each worktree's PR review threads as the watcher last recorded them. With
 * `refresh`, every PR is read over `gh` and recorded first, the way a watcher
 * pass does.
 */
export async function workspacePrThreads(
  workspace: string,
  { refresh, read = readRepoPullRequest }: { refresh: boolean; read?: typeof readRepoPullRequest },
): Promise<{ repoName: string; threads: PrReviewThread[] }[]> {
  const repos = await listWorkspaceRepos(workspace);
  if (refresh) await Promise.all(repos.map((repo) => observeRepoPr(workspace, repo, read)));
  const stored = new Map(listPrSnapshots(workspace).map((s) => [s.repoName, s.threads]));
  return repos.map((repo) => ({ repoName: repo.repoName, threads: stored.get(repo.repoName) ?? [] }));
}

/**
 * Notification threads on PRs and CI runs updated since `sinceIso`, read or
 * not, so reading one in the browser first does not hide it. Only the `gh`
 * default host is covered.
 */
export async function readNotifications(sinceIso: string): Promise<Notification[]> {
  const raw = await execArgs([
    "gh", "api", "--paginate",
    "--jq", '.[] | [.repository.full_name, .subject.type, (.subject.url // "")] | @tsv',
    `/notifications?all=true&per_page=50&since=${encodeURIComponent(sinceIso)}`,
  ]);
  const out: Notification[] = [];
  for (const line of raw.split("\n")) {
    const [repo, type, url] = line.split("\t");
    if (!repo) continue;
    if (type === "PullRequest") {
      const n = /\/pulls\/(\d+)$/.exec(url ?? "");
      if (n) out.push({ repo, pr: Number(n[1]) });
    } else if (type === "CheckSuite") {
      out.push({ repo, pr: null });
    }
  }
  return out;
}

/** The remote head of `base`, over git rather than the API, so it costs no rate limit. */
export async function readBaseSha(worktreePath: string, base: string): Promise<string | null> {
  const r = await runGit(["ls-remote", "origin", `refs/heads/${base}`], worktreePath);
  return r.ok ? r.out.split(/\s/)[0] || null : null;
}

const selfLogin = globalThis as typeof globalThis & { __aiwGhLogin?: Promise<string | null> };

/** The gh user's login, read once per process; null when gh cannot say. */
export function ghLogin(): Promise<string | null> {
  selfLogin.__aiwGhLogin ??= execArgs(["gh", "api", "user", "--jq", ".login"]).then(
    (out) => out.trim() || null,
    () => {
      selfLogin.__aiwGhLogin = undefined;
      return null;
    },
  );
  return selfLogin.__aiwGhLogin;
}

/** Proposals for a workspace; none while an operation runs on it, since the PRs are about to change. */
export async function getWorkspacePrSuggestions(workspace: string): Promise<PrSuggestions> {
  if (findRunningOpsByWorkspace(workspace).length > 0) return NO_SUGGESTIONS;
  reopenEntriesOfFailedOperations();
  const { item, snapshots } = await syncPrInbox(workspace);
  return computePrSuggestions({ snapshots, entries: item?.entries ?? [], reasons: item?.reasons ?? [], now: Date.now() });
}

/** Comments a triage took on go back to the proposal when that triage failed. */
export function reopenEntriesOfFailedOperations(): void {
  reopenFailedInboxEntries((id) => getOperation(id)?.status === "failed");
}

/**
 * Bring the workspace's inbox item up to what the watcher recorded. Only the
 * current worktrees' PRs count: a removed worktree's last snapshot is never
 * read again. No item is created for a workspace with nothing to show, and an
 * archived workspace's item is left closed.
 */
export async function syncPrInbox(workspace: string): Promise<{ item: InboxItem | null; snapshots: PrWatchSnapshot[] }> {
  const current = new Set((await listWorkspaceRepos(workspace)).map((r) => r.repoName));
  const snapshots = listPrSnapshots(workspace).filter((s) => current.has(s.repoName));
  if (getArchivedNameSet().has(workspace)) return { item: null, snapshots };

  const existingId = findInboxItemId("pr", workspace);
  const plan = planPrInbox({
    snapshots,
    events: listPrEvents(workspace),
    self: await ghLogin(),
    legacyHandledAt: getPrHandledAt(workspace),
    legacyAddressed: listAddressedTriageComments(workspace),
    reasonsDismissedAt: existingId ? getInboxItem(existingId)!.reasonsDismissedAt : null,
  });
  if (existingId === null && plan.entries.length === 0 && plan.reasons.length === 0) return { item: null, snapshots };

  const id =
    existingId ??
    upsertInboxItem({
      source: "pr",
      key: workspace,
      section: "pr",
      workspace,
      title: workspace,
      url: `/workspace/${encodeURIComponent(workspace)}/pull-requests`,
      meta: {},
    });
  for (const entry of plan.entries) addInboxEntry(id, entry);
  settleInboxEntries(id, { settledBy: "github", keys: plan.settledOnGitHub });
  setInboxItemReasons(id, plan.reasons);
  return { item: getInboxItem(id), snapshots };
}
