import { afterEach, beforeEach, describe, expect, it, vi } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { _resetConfig, _resetWorkspaceRoot, setWorkspaceRoot } from "@/lib/config";
import { _resetDb } from "@/lib/db";
import { buildHarvestLessonsPipeline } from "@/lib/pipelines/harvest-lessons";
import * as git from "@/lib/workspace/git";
import * as lessons from "@/lib/lessons";
import * as material from "@/lib/lessons/material";
import * as reader from "@/lib/workspace/reader";
import type { LessonMaterial } from "@/lib/lessons/material";
import type { GroupChild, PhaseFunctionContext } from "@/types/pipeline";
import type { WorkspaceRepo } from "@/types/workspace";

const REPO_KEY = "github.com/acme/widgets";
let current: LessonMaterial;

function lesson(text: string) {
  return { action: "new", section: "implementation", text, targetIds: [], evidence: [{ note: "n" }] };
}
const TWO_LESSONS = JSON.stringify({ lessons: [lesson("Do one thing"), lesson("Do another thing")] });

/** Runs every phase and returns how many model calls each made. */
async function harvest(opts: { skipUnchanged?: boolean }, answer = TWO_LESSONS): Promise<number[]> {
  const calls: number[] = [];
  for (const phase of buildHarvestLessonsPipeline("ws-1", opts)) {
    if (phase.kind !== "function") throw new Error("unexpected phase");
    let count = 0;
    await phase.fn({
      emitStatus: () => {},
      emitResult: () => {},
      runChildGroup: async (children: GroupChild[]) => {
        count += children.length;
        for (const c of children) await c.onResultText?.(answer);
        return children.map(() => true);
      },
    } as unknown as PhaseFunctionContext);
    calls.push(count);
  }
  return calls;
}

describe("harvest-lessons on unchanged material", () => {
  let root: string;

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "aiw-harvest-"));
    _resetDb();
    _resetConfig();
    _resetWorkspaceRoot();
    setWorkspaceRoot(root);
    vi.spyOn(git, "listWorkspaceRepos").mockResolvedValue([
      { repoName: "widgets", repoPath: REPO_KEY } as WorkspaceRepo,
    ]);
    vi.spyOn(reader, "getReadme").mockResolvedValue("");
    vi.spyOn(lessons, "lessonRepoKey").mockResolvedValue(REPO_KEY);
    vi.spyOn(lessons, "writeLessonsFile").mockResolvedValue(undefined as never);
    vi.spyOn(material, "gatherLessonMaterial").mockImplementation(async () => current);
    current = {
      repoKey: REPO_KEY,
      repoName: "widgets",
      pr: null,
      closedByArchive: false,
      events: [],
      humanCommits: [],
      findings: [{ kind: "review:major", summary: "Missing index" }],
      priorFindings: [],
    };
  });

  afterEach(() => {
    vi.restoreAllMocks();
    _resetDb();
    _resetConfig();
    _resetWorkspaceRoot();
    fs.rmSync(root, { recursive: true, force: true });
  });

  it("makes no model call in either phase when nothing changed", async () => {
    expect(await harvest({ skipUnchanged: true })).toEqual([1, 1]);
    expect(await harvest({ skipUnchanged: true })).toEqual([0, 0]);
  });

  it("distills again when asked for by hand", async () => {
    await harvest({ skipUnchanged: true });
    expect(await harvest({})).toEqual([1, 1]);
  });

  it("distills again after an unreadable answer", async () => {
    await harvest({ skipUnchanged: true }, "not json");
    expect((await harvest({ skipUnchanged: true }))[0]).toBe(1);
  });

  it("ignores other workspaces' findings but not this one's", async () => {
    await harvest({ skipUnchanged: true });
    current = { ...current, priorFindings: [{ workspace: "ws-2", kind: "review:major", summary: "Other" }] };
    expect((await harvest({ skipUnchanged: true }))[0]).toBe(0);
    current = { ...current, findings: [...current.findings, { kind: "review:minor", summary: "New one" }] };
    expect((await harvest({ skipUnchanged: true }))[0]).toBe(1);
  });
});
