/**
 * What each repository's HEAD was when a review ran, so the next review covers only what changed
 * since. Without it every cycle reviews the whole branch again and finds defects in code the run
 * never touched.
 *
 * Stored next to the review's markdown, not in SQLite, because review sessions are read from disk
 * (`listReviewSessions`).
 */

import { pathExists } from "@/lib/fs";
import { readdir } from "node:fs/promises";
import path from "node:path";
import { execArgs } from "./helpers";

export const BASELINE_FILENAME = "baseline.json";

export interface ReviewBaseline {
  /** HEAD sha per repo at review start, keyed by `repoName`. */
  heads: Record<string, string>;
}

function reviewsDirPath(wsPath: string): string {
  return path.join(wsPath, "artifacts", "reviews");
}

/** Resolve a worktree's current HEAD, or null when it isn't a readable repo. */
export async function captureRepoHead(worktreePath: string): Promise<string | null> {
  try {
    const sha = await execArgs(["git", "-C", worktreePath, "rev-parse", "HEAD"]);
    return sha.trim() || null;
  } catch {
    return null;
  }
}

export async function writeReviewBaseline(
  wsPath: string,
  reviewTimestamp: string,
  heads: Record<string, string>,
): Promise<void> {
  const file = path.join(reviewsDirPath(wsPath), reviewTimestamp, BASELINE_FILENAME);
  const baseline: ReviewBaseline = { heads };
  await Bun.write(file, JSON.stringify(baseline, null, 2));
}

/**
 * Newest baseline whose session timestamp the caller accepts.
 *
 * Session directory names are `YYYYMMDD-HHMMSS`, so lexical ordering is
 * chronological. One without a `SUMMARY.md` never finished, so what it started
 * on has not been reviewed. Returns null when no accepted session recorded one, which
 * makes a full-branch review the fallback rather than an error.
 */
async function findBaseline(
  wsPath: string,
  accept: (timestamp: string) => boolean,
): Promise<{ timestamp: string; heads: Record<string, string> } | null> {
  const reviewsDir = reviewsDirPath(wsPath);
  if (!(await pathExists(reviewsDir))) return null;

  let candidates: string[];
  try {
    candidates = (await readdir(reviewsDir, { withFileTypes: true }))
      .filter((e) => e.isDirectory() && accept(e.name))
      .map((e) => e.name)
      .sort((a, b) => b.localeCompare(a));
  } catch {
    return null;
  }

  for (const timestamp of candidates) {
    if (!(await pathExists(path.join(reviewsDir, timestamp, "SUMMARY.md")))) continue;
    const file = Bun.file(path.join(reviewsDir, timestamp, BASELINE_FILENAME));
    if (!(await file.exists())) continue;
    try {
      const parsed = JSON.parse(await file.text()) as ReviewBaseline;
      const heads = parsed?.heads;
      if (!heads || typeof heads !== "object") continue;
      const entries = Object.entries(heads).filter(([, sha]) => typeof sha === "string" && sha.trim() !== "");
      if (entries.length === 0) continue;
      return { timestamp, heads: Object.fromEntries(entries) };
    } catch {
      // Unreadable baseline — fall through to an older session rather than
      // giving up, since a full re-review is the expensive outcome here.
      continue;
    }
  }

  return null;
}

/**
 * Baseline of the session strictly older than `beforeTimestamp`.
 *
 * Strictly older matters: `prepareReviewDir` has already created the current
 * session's directory by the time this is read, so including it would make a
 * review its own baseline and leave an empty review target.
 */
export async function readPreviousReviewBaseline(
  wsPath: string,
  beforeTimestamp: string,
): Promise<{ timestamp: string; heads: Record<string, string> } | null> {
  return findBaseline(wsPath, (timestamp) => timestamp < beforeTimestamp);
}

/**
 * Baseline of the most recent session that recorded one — what the workspace
 * last actually reviewed. Read outside the pipeline, to tell whether a pull
 * request has moved since.
 */
export async function readLatestReviewBaseline(
  wsPath: string,
): Promise<{ timestamp: string; heads: Record<string, string> } | null> {
  return findBaseline(wsPath, () => true);
}
