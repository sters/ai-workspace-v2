import { describe, it, expect } from "bun:test";
import { anchorAnnotation, fileAnnotations, type ChangeAnnotation } from "@/lib/change-annotations";
import { mapHunkLines } from "@/lib/unified-diff";
import type { ReviewFinding } from "@/types/review-findings";
import type { PrReviewThread } from "@/types/pull-request";

const repo = { repoName: "web" };

const finding: ReviewFinding = {
  id: "f1",
  repoName: "web",
  path: "src/a.ts",
  line: 12,
  startLine: null,
  side: "RIGHT",
  severity: "warning",
  confidence: "high",
  title: "Unchecked null",
  body: "`user` can be null here.",
  suggestion: null,
};

const thread: PrReviewThread = {
  id: "PRRT_1",
  kind: "review-thread",
  isResolved: false,
  isOutdated: false,
  path: "src/a.ts",
  line: 11,
  comments: [
    { url: "https://github.com/acme/web/pull/1#discussion_r1", author: "alice", body: "Rename this?", createdAt: "" },
    { url: "https://github.com/acme/web/pull/1#discussion_r2", author: "bob", body: "Agreed.", createdAt: "" },
  ],
};

function pr(threads: PrReviewThread[], repoName = repo.repoName) {
  return { repoName, threads };
}

describe("fileAnnotations", () => {
  it("keeps only this repository's findings and threads on this file", () => {
    const got = fileAnnotations(
      {
        findings: [finding, { ...finding, id: "f2", path: "src/b.ts" }, { ...finding, id: "f3", repoName: "api" }],
        prThreads: [pr([thread, { ...thread, id: "PRRT_2", path: "src/b.ts" }]), pr([thread], "api")],
      },
      repo,
      "src/a.ts",
    );
    expect(got.map((a) => a.key)).toEqual(["review:f1", "pr:PRRT_1"]);
  });

  it("leaves out settled threads and comments anchored to no file", () => {
    const got = fileAnnotations(
      {
        findings: [],
        prThreads: [
          pr([
            { ...thread, id: "resolved", isResolved: true },
            { ...thread, id: "conversation", kind: "comment", path: null, line: null },
          ]),
        ],
      },
      repo,
      "src/a.ts",
    );
    expect(got).toEqual([]);
  });

  it("carries the whole conversation of a thread, linked to its first comment", () => {
    const [a] = fileAnnotations({ findings: [], prThreads: [pr([thread])] }, repo, "src/a.ts");
    expect(a.url).toBe(thread.comments[0].url);
    expect(a.body).toContain("Rename this?");
    expect(a.body).toContain("**bob**");
  });
});

describe("anchorAnnotation", () => {
  // Editor lines: 1 hunk, 2 ctx(10/10), 3 del(11), 4 add(11), 5 add(12), 6 ctx(12/13)
  const lines = mapHunkLines("@@ -10,3 +10,4 @@\n ctx\n-old\n+new\n+more\n tail");
  const at = (a: Partial<ChangeAnnotation>) =>
    anchorAnnotation(lines, { line: null, startLine: null, side: "RIGHT", ...a } as ChangeAnnotation);

  it("places a line on the side it is numbered on", () => {
    expect(at({ line: 12 })).toEqual({ fromLine: 5, toLine: 5 });
    expect(at({ line: 11, side: "LEFT" })).toEqual({ fromLine: 3, toLine: 3 });
  });

  it("marks the whole range a finding gives", () => {
    expect(at({ startLine: 10, line: 12 })).toEqual({ fromLine: 2, toLine: 5 });
  });

  it("marks only the last line when the range starts outside the diff", () => {
    expect(at({ startLine: 3, line: 12 })).toEqual({ fromLine: 5, toLine: 5 });
  });

  it("does not place a file-wide annotation or a line outside every hunk", () => {
    expect(at({ line: null })).toBeNull();
    expect(at({ line: 40 })).toBeNull();
  });
});
