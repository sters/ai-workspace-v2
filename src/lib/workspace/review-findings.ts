/**
 * The structured findings a code reviewer writes next to its markdown report
 * (`FINDINGS-<org>_<repo>.json` in the review directory). They let a person select findings and
 * post them on the PR, which needs a stable id and a `path`/`line` per finding. Every other phase
 * reads the markdown report.
 *
 * Parsing is fail-soft: a review with a broken findings file still renders, it just cannot be
 * posted from.
 */

import path from "node:path";
import { getWorkspaceDir } from "@/lib/config";
import { readFindingGroundings } from "./finding-groundings";
import { parseDiffHunks, readPrDiff, resolveAnchor } from "./diff-anchors";
import type { DiffHunks } from "./diff-anchors";
import { readFindingsTargetPr, readPostedState } from "./pr-review-comments";
import { listWorkspaceRepos } from "./git";
import { getReviewSessions } from "./reader";
import { repoReportStem } from "./review-report-names";
import type {
  FindingConfidence,
  FindingSeverity,
  RepoReviewFindings,
  ReviewFinding,
  ReviewFindingsResult,
} from "@/types/review-findings";

const SEVERITIES: readonly FindingSeverity[] = ["critical", "warning", "suggestion"];
const CONFIDENCES: readonly FindingConfidence[] = ["high", "medium", "low"];

/** The findings file for one repository's review, next to its `REVIEW-*.md`. */
export function findingsFileName(repoPath: string, repoName: string): string {
  return `FINDINGS-${repoReportStem(repoPath, repoName)}.json`;
}

export function findingsFilePath(reviewDir: string, repoPath: string, repoName: string): string {
  return path.join(reviewDir, findingsFileName(repoPath, repoName));
}

/**
 * A finding's identity: where it is and what it says.
 *
 * Only the body's **first line** contributes, because that is the part which
 * reaches the posted comment unchanged — the human may edit the rest before
 * sending, and an id that moved when they did would re-offer a finding already
 * on the PR.
 */
export function findingId(repoName: string, filePath: string, line: number | null, side: string, body: string): string {
  const firstLine = body.split("\n")[0]?.trim() ?? "";
  return new Bun.CryptoHasher("sha256")
    .update([repoName, filePath, line ?? "", side, firstLine].join("\0"))
    .digest("hex")
    .slice(0, 12);
}

function str(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

/** A usable 1-based file position, or null. */
function lineNumber(value: unknown): number | null {
  const n = typeof value === "string" ? Number(value) : value;
  if (typeof n !== "number" || !Number.isInteger(n) || n < 1) return null;
  return n;
}

function severity(value: unknown): FindingSeverity {
  const raw = str(value).toLowerCase();
  // Unknown falls to `suggestion`, which renders but stays unchecked by default.
  // Guessing `warning` would pre-tick a comment onto someone else's PR on the
  // strength of a label nothing here recognised.
  return SEVERITIES.find((s) => raw.startsWith(s)) ?? "suggestion";
}

function confidence(value: unknown): FindingConfidence {
  const raw = str(value).toLowerCase();
  // Same rule the autonomous gate applies to a review report: an absent
  // annotation counts as medium.
  return CONFIDENCES.find((c) => raw === c) ?? "medium";
}

function normalize(raw: unknown, repoName: string): ReviewFinding | null {
  if (typeof raw !== "object" || raw === null) return null;
  const entry = raw as Record<string, unknown>;

  const filePath = str(entry.path);
  if (filePath === "") return null;

  const title = str(entry.title);
  const body = typeof entry.body === "string" ? entry.body.trim() : "";
  // Either field can stand in for the other; a finding with neither says nothing
  // and would post as an empty comment.
  const resolvedBody = body !== "" ? body : title;
  const resolvedTitle = title !== "" ? title : (body.split("\n")[0]?.trim() ?? "");
  if (resolvedBody === "" || resolvedTitle === "") return null;

  const line = lineNumber(entry.line);
  const side = str(entry.side).toUpperCase() === "LEFT" ? "LEFT" : "RIGHT";
  // Replacement source, so the first line keeps its indentation.
  const suggestion =
    typeof entry.suggestion === "string" ? entry.suggestion.replace(/^(?:[ \t]*\r?\n)+/, "").trimEnd() : "";

  return {
    id: findingId(repoName, filePath, line, side, resolvedBody),
    repoName,
    path: filePath,
    line,
    startLine: lineNumber(entry.startLine),
    side,
    severity: severity(entry.severity),
    confidence: confidence(entry.confidence),
    title: resolvedTitle,
    body: resolvedBody,
    suggestion: suggestion === "" ? null : suggestion,
  };
}

/**
 * Findings out of one file's contents.
 *
 * `repoName` comes from the caller because the filename is what ties a findings
 * file to a worktree; a `repoName` inside the JSON is the model's copy of that
 * and can disagree with it.
 */
export function parseFindingsFile(raw: string, repoName: string): ReviewFinding[] {
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    return [];
  }

  const list = Array.isArray(json)
    ? json
    : typeof json === "object" && json !== null
      ? (json as { findings?: unknown }).findings
      : undefined;
  if (!Array.isArray(list)) return [];

  const byId = new Map<string, ReviewFinding>();
  for (const entry of list) {
    const finding = normalize(entry, repoName);
    if (finding) byId.set(finding.id, finding);
  }
  return [...byId.values()];
}

/** Findings for one repository of a review session, or `[]` when it wrote none. */
export async function readRepoFindings(
  reviewDir: string,
  repoPath: string,
  repoName: string,
): Promise<ReviewFinding[]> {
  const file = Bun.file(findingsFilePath(reviewDir, repoPath, repoName));
  try {
    if (!(await file.exists())) return [];
    return parseFindingsFile(await file.text(), repoName);
  } catch {
    return [];
  }
}

/**
 * The newest review session's findings as its reviewers wrote them: local files
 * only, without the PR lookups `loadReviewFindings` makes to decide posting.
 */
export async function readLatestReviewFindings(
  workspace: string,
): Promise<{ timestamp: string | null; findings: ReviewFinding[] }> {
  const timestamp = (await getReviewSessions(workspace))[0]?.timestamp ?? null;
  if (!timestamp) return { timestamp: null, findings: [] };
  const reviewDir = reviewDirPath(workspace, timestamp);
  const repos = await listWorkspaceRepos(workspace);
  const perRepo = await Promise.all(repos.map((r) => readRepoFindings(reviewDir, r.repoPath, r.repoName)));
  return { timestamp, findings: perRepo.flat() };
}

export function reviewDirPath(workspace: string, timestamp: string): string {
  return path.join(getWorkspaceDir(), workspace, "artifacts", "reviews", timestamp);
}

/**
 * One repository's findings, resolved against the PR they would be posted to.
 *
 * The anchor and the already-posted flag are computed **here**, before a human
 * picks, rather than at post time: a selection that comes back as four successes
 * and two rejections is the experience this whole path exists to avoid. A
 * repository with no findings skips the `gh` calls entirely — nothing can be
 * posted from it, so there is nothing to look up.
 */
async function loadRepoFindings(
  reviewDir: string,
  repo: { repoName: string; repoPath: string; worktreePath: string },
): Promise<RepoReviewFindings> {
  const findings = await readRepoFindings(reviewDir, repo.repoPath, repo.repoName);
  if (findings.length === 0) {
    return { repoName: repo.repoName, findings: [], pr: null, problem: null };
  }

  const { pr, problem } = await readFindingsTargetPr(repo);
  if (!pr) {
    // Keep the findings visible: the review is still worth reading, and the tab
    // says why nothing can be posted.
    return {
      repoName: repo.repoName,
      findings: findings.map((f) => ({ ...f, anchor: "pr-body", anchorReason: null, posted: false })),
      pr: null,
      problem,
    };
  }

  const problems: string[] = [];

  let hunks: DiffHunks = new Map();
  try {
    hunks = parseDiffHunks(await readPrDiff(repo.worktreePath, pr.baseRefName));
  } catch (err) {
    // Without the diff nothing can be placed inline. Say so rather than offering
    // anchors that would be rejected.
    problems.push(
      `Could not read the PR diff, so no finding can be anchored to a line: ${
        err instanceof Error ? err.message : String(err)
      }`,
    );
  }

  const posted = await readPostedState(pr, repo.worktreePath);
  if (posted.problem) problems.push(posted.problem);
  pr.hasPendingReview = posted.pendingReviewId !== null;

  return {
    repoName: repo.repoName,
    findings: findings.map((finding) => ({
      ...finding,
      ...resolveAnchor(finding, hunks),
      posted: posted.postedIds.has(finding.id),
    })),
    pr,
    problem: problems.length > 0 ? problems.join(" ") : null,
  };
}

/**
 * Every repository's findings for one review session.
 *
 * Repositories are read concurrently: each costs three `gh` round trips and a
 * `git diff`, and they are independent.
 */
export async function loadReviewFindings(workspace: string, timestamp: string): Promise<ReviewFindingsResult> {
  const reviewDir = reviewDirPath(workspace, timestamp);
  const repos = await listWorkspaceRepos(workspace);
  const [results, groundings] = await Promise.all([
    Promise.all(repos.map((repo) => loadRepoFindings(reviewDir, repo))),
    // What a previous post decided, so a dropped finding shows its reason rather
    // than being offered again as though nothing had happened.
    readFindingGroundings(path.join(getWorkspaceDir(), workspace)),
  ]);
  return { timestamp, repos: results, groundings: groundings.groundings };
}
