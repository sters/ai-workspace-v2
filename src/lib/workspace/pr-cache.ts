/**
 * TTL cache in front of the PR read, which costs two `gh` round trips per repository and is
 * repeated by SWR on every mount and focus.
 *
 * The promise is cached, not the value, so concurrent reads share one round trip.
 *
 * A new review comment may take up to `PR_CACHE_TTL_MS` to appear; the tab's Refresh button
 * reads past the cache. Operations never read through it, since they need the live state of
 * a thread.
 */

import { recordPrRead } from "@/lib/pr-watcher";
import { listWorkspaceRepos } from "./git";
import { mergeRepoPullRequestReads, readRepoPullRequest } from "./pr-threads";
import type {
  PullRequestProblem,
  RepoPullRequestRead,
  WorkspacePullRequest,
} from "@/types/pull-request";
import type { WorkspaceRepo } from "@/types/workspace";

/**
 * Short enough that a reviewer's comment shows up on the next look, long enough
 * that a focus revalidation costs nothing.
 */
export const PR_CACHE_TTL_MS = 60 * 1000;

interface CacheEntry {
  promise: Promise<RepoPullRequestRead>;
  storedAt: number;
}

/**
 * Keyed per repository rather than per workspace, so the tab's per-repository
 * requests and a workspace-wide read share one round trip.
 */
const globalForPrCache = globalThis as unknown as {
  __aiwPrCache?: Map<string, CacheEntry>;
};

function cache(): Map<string, CacheEntry> {
  globalForPrCache.__aiwPrCache ??= new Map();
  return globalForPrCache.__aiwPrCache;
}

function cacheKey(workspace: string, repoPath: string): string {
  return `${workspace}\0${repoPath}`;
}

export function getCachedRepoPullRequest(
  workspace: string,
  repo: WorkspaceRepo,
  opts?: { force?: boolean; now?: number },
): Promise<RepoPullRequestRead> {
  const now = opts?.now ?? Date.now();
  const entries = cache();
  const key = cacheKey(workspace, repo.repoPath);

  if (!opts?.force) {
    const hit = entries.get(key);
    if (hit && now - hit.storedAt < PR_CACHE_TTL_MS) return hit.promise;
  }

  // Recorded before it is handed back, so a read of the database right after sees it.
  const promise = readRepoPullRequest(repo).then(async (read) => {
    await recordPrRead(workspace, read).catch((err) => console.error("[pr-cache] could not record a PR read:", err));
    return read;
  });
  entries.set(key, { promise, storedAt: now });

  // The read resolves its failures as `problems`, so a rejection is unexpected;
  // holding it for the full TTL would keep reporting an error already fixed.
  promise.catch(() => {
    if (entries.get(key)?.promise === promise) entries.delete(key);
  });

  return promise;
}

export async function getCachedPullRequests(
  workspace: string,
  opts?: { force?: boolean; now?: number },
): Promise<{ pullRequests: WorkspacePullRequest[]; problems: PullRequestProblem[] }> {
  const repos = await listWorkspaceRepos(workspace);
  return mergeRepoPullRequestReads(
    await Promise.all(repos.map((repo) => getCachedRepoPullRequest(workspace, repo, opts))),
  );
}

/** Reset for testing. */
export function _resetPrCache(): void {
  globalForPrCache.__aiwPrCache = new Map();
}
