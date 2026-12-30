/**
 * Decides which workspace PRs to read on each tick, so a change is seen within
 * a minute or two without reading every PR every minute.
 *
 * A PR is read when one of these says it may have changed:
 * - a GitHub notification names it (comments, reviews, merge / close), or names
 *   its repository with no PR (an Actions run the user triggered finished);
 * - its base branch moved, the only way a conflict appears;
 * - its CI was pending or failing, or its mergeability still being computed, at
 *   the last read: re-read after 1, 2, 4, then every 8 minutes until it settles
 *   (failing counts, so a fix or re-run made outside aiw clears the triage
 *   proposal without waiting for the sweep);
 * - the periodic sweep, which reads everything and catches what the others miss
 *   (CI outside Actions that finished without a pending read, PRs on a host the
 *   notifications API does not cover).
 *
 * Each pass may run in a new process, so the schedule is a plain `WatchState`
 * the caller loads before a pass and saves after it; an empty one begins with
 * a sweep.
 */

import { Semaphore } from "@/lib/semaphore";
import { ciState } from "./observe";
import { observeRepoPr } from "./index";
import type { RepoPullRequestRead } from "@/types/pull-request";
import type { WorkspaceRepo } from "@/types/workspace";

export interface WatchTarget {
  workspace: string;
  repo: WorkspaceRepo;
}

/** A notification thread: `repo` is `owner/name`; `pr` is null for one that names no PR (a CI run). */
export interface Notification {
  repo: string;
  pr: number | null;
}

export interface SchedulerDeps {
  listTargets: () => Promise<WatchTarget[]>;
  read: (repo: WorkspaceRepo) => Promise<RepoPullRequestRead>;
  /** Notifications updated since the ISO time. */
  notified: (sinceIso: string) => Promise<Notification[]>;
  baseSha: (worktreePath: string, base: string) => Promise<string | null>;
}

const BACKOFF_MINUTES = [1, 2, 4, 8];

/** Reads in flight at once: they are network calls, and a pass should fit in its minute. */
const READ_CONCURRENCY = 4;

export interface OpenPr {
  repo: string;
  number: number;
  base: string;
  worktreePath: string;
  headSha: string;
}

/** Everything the scheduler carries from one pass to the next; JSON-safe. */
export interface WatchState {
  /** Epoch ms of the last sweep; null before the first. */
  lastSweep: number | null;
  /** Notifications are read from here on the next pass. */
  since: string | null;
  open: Record<string, OpenPr>;
  backoff: Record<string, { step: number; at: number; headSha: string }>;
  /** Last seen SHA per `repo\0base`. */
  baseShas: Record<string, string>;
}

export function emptyWatchState(): WatchState {
  return { lastSweep: null, since: null, open: {}, backoff: {}, baseShas: {} };
}

const keyOf = (t: WatchTarget) => `${t.workspace}\0${t.repo.repoName}`;

/** `owner/name` from a repo path such as `github.com/acme/widgets`. */
function repoFromPath(repoPath: string): string | null {
  const parts = repoPath.split("/");
  return parts.length >= 3 ? parts.slice(-2).join("/").toLowerCase() : null;
}

/** Mutates `state` as it goes. */
export function createWatchScheduler(deps: SchedulerDeps, sweepMs: number, state: WatchState = emptyWatchState()) {
  const { open, backoff, baseShas } = state;

  const reads = new Semaphore(READ_CONCURRENCY);

  async function dueBySignal(targets: WatchTarget[], now: number, sinceIso: string | null): Promise<Set<string>> {
    const due = new Set<string>();
    const notRead = (err: unknown): Notification[] => {
      console.warn(`[pr-watcher] notifications: ${err instanceof Error ? err.message : String(err)}`);
      // The next pass asks for this stretch again.
      state.since = sinceIso;
      return [];
    };
    const notes = sinceIso ? await deps.notified(sinceIso).catch(notRead) : [];
    const norm = notes.map((n) => ({ repo: n.repo.toLowerCase(), pr: n.pr }));

    for (const t of targets) {
      const key = keyOf(t);
      const known = open[key];
      const hit = known
        ? norm.some((n) => n.repo === known.repo && (n.pr === null || n.pr === known.number))
        : norm.some((n) => n.pr !== null && n.repo === repoFromPath(t.repo.repoPath));
      if (hit) due.add(key);
      const b = backoff[key];
      if (b && b.at <= now) due.add(key);
    }

    const byBase = new Map<string, string[]>();
    for (const [key, p] of Object.entries(open)) {
      const baseKey = `${p.repo}\0${p.base}`;
      byBase.set(baseKey, [...(byBase.get(baseKey) ?? []), key]);
    }
    await Promise.all(
      [...byBase].map(([baseKey, keys]) =>
        reads.run(async () => {
          const p = open[keys[0]];
          const sha = await deps.baseSha(p.worktreePath, p.base).catch(() => null);
          if (!sha) return;
          const prev = baseShas[baseKey];
          baseShas[baseKey] = sha;
          if (prev && prev !== sha) for (const k of keys) due.add(k);
        }),
      ),
    );
    return due;
  }

  async function check(t: WatchTarget, now: number): Promise<number> {
    const key = keyOf(t);
    const { pr, events, failed } = await observeRepoPr(t.workspace, t.repo, deps.read);
    if (!pr) {
      const known = open[key];
      if (failed && known) {
        // Nothing was learned about a PR known to be open, so it is asked again soon.
        const step = backoff[key]?.step ?? 0;
        backoff[key] = { step, at: now + BACKOFF_MINUTES[step] * 60_000, headSha: known.headSha };
        return events;
      }
      delete open[key];
      delete backoff[key];
      return events;
    }
    open[key] = {
      repo: `${pr.owner}/${pr.repo}`.toLowerCase(),
      number: pr.number,
      base: pr.baseRefName,
      worktreePath: t.repo.worktreePath,
      headSha: pr.headSha,
    };
    const ci = ciState(pr.checks);
    const unsettled = ci === "pending" || ci === "failing" || (pr.mergeable ?? "UNKNOWN") === "UNKNOWN";
    if (!unsettled) {
      delete backoff[key];
      return events;
    }
    const prev = backoff[key];
    const step = prev && prev.headSha === pr.headSha ? Math.min(prev.step + 1, BACKOFF_MINUTES.length - 1) : 0;
    backoff[key] = { step, at: now + BACKOFF_MINUTES[step] * 60_000, headSha: pr.headSha };
    return events;
  }

  return {
    /** One pass; returns the number of events recorded. */
    async tick(now: number): Promise<number> {
      const targets = await deps.listTargets();
      const live = new Set(targets.map(keyOf));
      for (const m of [open, backoff]) for (const k of Object.keys(m)) if (!live.has(k)) delete m[k];

      const sinceIso = state.since;
      // Overlap the previous window so clock skew with GitHub cannot drop a notification; a repeat only costs a read.
      state.since = new Date(now - 60_000).toISOString();
      let due: Set<string>;
      if (state.lastSweep === null || now - state.lastSweep >= sweepMs) {
        state.lastSweep = now;
        due = live;
      } else {
        due = await dueBySignal(targets, now, sinceIso);
      }

      const recorded = await Promise.all(
        targets
          .filter((t) => due.has(keyOf(t)))
          .map((t) =>
            reads.run(() =>
              check(t, now).catch((err) => {
                console.warn(
                  `[pr-watcher] ${t.workspace}/${t.repo.repoName}: ${err instanceof Error ? err.message : String(err)}`,
                );
                return 0;
              }),
            ),
          ),
      );
      return recorded.reduce((sum, n) => sum + n, 0);
    },
  };
}
