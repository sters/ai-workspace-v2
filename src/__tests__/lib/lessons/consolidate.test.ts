import { describe, expect, it } from "bun:test";
import { consolidationMerges } from "@/lib/lessons";
import { buildLessonConsolidatorPrompt } from "@/lib/templates/prompts/lesson-distiller";
import type { DistilledLesson, RepoLesson } from "@/types/repo-lessons";

function lesson(id: string, section: RepoLesson["section"], status: RepoLesson["status"] = "candidate"): RepoLesson {
  return {
    id,
    repoKey: "github.com/acme/widgets",
    section,
    text: `text ${id}`,
    status,
    evidence: [],
    challenges: [],
    replaces: [],
    sourceWorkspace: "ws-1",
    createdAt: "",
    updatedAt: "",
  };
}

function merge(targetIds: string[], section: DistilledLesson["section"] = "implementation"): DistilledLesson {
  return { action: "merge", section, text: "merged", targetIds, evidence: [] };
}

describe("consolidationMerges", () => {
  const lessons = [lesson("a", "implementation"), lesson("b", "implementation", "approved"), lesson("r", "review")];

  it("keeps a merge of two or more lessons of its own section", () => {
    expect(consolidationMerges(lessons, [merge(["a", "b"])])).toHaveLength(1);
  });

  // Consolidation reads no new material, so a rewrite of one lesson, a new one or
  // a reinforce would be an unsupported claim rather than a consolidation.
  it("drops everything that is not a merge of several lessons", () => {
    const out = consolidationMerges(lessons, [
      merge(["a"]),
      merge(["a", "a"]),
      { action: "new", section: "implementation", text: "x", targetIds: [], evidence: [] },
      { action: "reinforce", section: "implementation", text: "", targetIds: ["a"], evidence: [] },
    ]);
    expect(out).toEqual([]);
  });

  it("drops a merge that spans sections or names a lesson not in the list", () => {
    expect(consolidationMerges(lessons, [merge(["a", "r"]), merge(["a", "missing"])])).toEqual([]);
  });

  it("drops a merge filed under a section other than its targets'", () => {
    expect(consolidationMerges(lessons, [merge(["a", "b"], "review")])).toEqual([]);
  });
});

describe("buildLessonConsolidatorPrompt", () => {
  const prompt = buildLessonConsolidatorPrompt({
    repoKey: "github.com/acme/widgets",
    approved: [lesson("b", "implementation", "approved")],
    candidates: [lesson("a", "implementation")],
    rejected: [lesson("x", "review", "rejected")],
  });

  it("lists every live and rejected lesson with its id", () => {
    expect(prompt).toContain("`a`");
    expect(prompt).toContain("`b`");
    expect(prompt).toContain("`x`");
  });

  // A merge whose evidence spans two workspaces is approved on its own, so an
  // over-broad one replaces specific lessons with advice nobody can act on.
  it("merges only lessons that prescribe the same action, keeping the repository's names", () => {
    expect(prompt).toMatch(/same action/i);
    expect(prompt).toMatch(/file|symbol/i);
    expect(prompt).toMatch(/share only a topic/i);
  });
});
