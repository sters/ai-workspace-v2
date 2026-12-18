/**
 * What reviews and pull requests say about a file, shown inline in the Changes
 * tab's diff of it: the latest review's findings and the PR's open review
 * threads, each on the line it names.
 */

import type { DiffLine } from "@/lib/unified-diff";
import type { FindingSeverity, ReviewFinding } from "@/types/review-findings";
import type { PrReviewThread } from "@/types/pull-request";

export interface ChangeAnnotation {
  key: string;
  source: "review" | "pr";
  /** In the file, or null when it is about the whole file. */
  line: number | null;
  startLine: number | null;
  side: "RIGHT" | "LEFT";
  severity: FindingSeverity | null;
  heading: string;
  /** Markdown. */
  body: string;
  url: string | null;
}

export function fileAnnotations(
  sources: { findings: ReviewFinding[]; prThreads: { repoName: string; threads: PrReviewThread[] }[] },
  repo: { repoName: string },
  filePath: string,
): ChangeAnnotation[] {
  const fromReview = sources.findings
    .filter((f) => f.repoName === repo.repoName && f.path === filePath)
    .map(
      (f): ChangeAnnotation => ({
        key: `review:${f.id}`,
        source: "review",
        line: f.line,
        startLine: f.startLine,
        side: f.side,
        severity: f.severity,
        heading: f.title,
        body: f.suggestion ? `${f.body}\n\n\`\`\`\n${f.suggestion}\n\`\`\`` : f.body,
        url: null,
      }),
    );
  const fromPr = sources.prThreads
    .filter((r) => r.repoName === repo.repoName)
    .flatMap((r) => r.threads)
    .filter((t) => t.kind === "review-thread" && !t.isResolved && t.path === filePath && t.comments.length > 0)
    .map(
      (t): ChangeAnnotation => ({
        key: `pr:${t.id}`,
        source: "pr",
        line: t.line,
        startLine: null,
        // The thread read carries no side, and most threads are on the new code.
        side: "RIGHT",
        severity: null,
        heading: t.comments[0].author,
        body: t.comments.map((c, i) => (i === 0 ? c.body : `**${c.author}**: ${c.body}`)).join("\n\n"),
        url: t.comments[0].url,
      }),
    );
  return [...fromReview, ...fromPr];
}

/**
 * The editor lines (1-based) an annotation sits on, or `null` when its line is
 * not in the diff: file-wide, outside every hunk, or written against an older
 * version of the file whose lines have since moved out of it.
 */
export function anchorAnnotation(
  diffLines: DiffLine[],
  annotation: Pick<ChangeAnnotation, "line" | "startLine" | "side">,
): { fromLine: number; toLine: number } | null {
  const editorLine = (n: number) => {
    const i = diffLines.findIndex((l) => (annotation.side === "LEFT" ? l.oldLine : l.newLine) === n);
    return i < 0 ? null : i + 1;
  };
  if (annotation.line === null) return null;
  const toLine = editorLine(annotation.line);
  if (toLine === null) return null;
  const fromLine = annotation.startLine === null ? null : editorLine(annotation.startLine);
  return { fromLine: fromLine !== null && fromLine <= toLine ? fromLine : toLine, toLine };
}
