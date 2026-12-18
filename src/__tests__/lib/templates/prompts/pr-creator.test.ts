import { describe, it, expect } from "bun:test";
import {
  getPRCreatorSystemPrompt,
  buildPRCreatorPrompt,
} from "@/lib/templates/prompts/pr-creator";
import { PR_REVIEW_THREADS_HEADING } from "@/lib/parsers/todo";
import { NO_WORKSPACE_REFERENCES } from "@/lib/templates/prompts/shared";
import type { PRCreatorInput } from "@/types/prompts";

const baseInput: PRCreatorInput = {
  workspaceName: "ws",
  repoPath: "/repos/my-repo",
  repoName: "my-repo",
  baseBranch: "main",
  worktreePath: "/repos/my-repo/worktrees/ws",
  readmeContent: "# README",
  repoChanges: "Branch: feat/x",
  draft: true,
};

describe("getPRCreatorSystemPrompt", () => {
  const prompt = getPRCreatorSystemPrompt();

  // "Keep everything else unchanged" left a reverted file and a result taken on
  // an older commit in bodies that reviewers then had to correct.
  it("corrects what the current diff contradicts even in sections it otherwise keeps", () => {
    expect(prompt).toMatch(/contradict[^\n]*even in a section you otherwise keep/i);
    expect(prompt).toMatch(/commit it was taken on/i);
  });

  it("describes replying to and resolving addressed review threads", () => {
    expect(prompt).toContain(PR_REVIEW_THREADS_HEADING);
    expect(prompt).toContain("addPullRequestReviewThreadReply");
    expect(prompt).toContain("resolveReviewThread");
  });

  // A conversation comment or review summary has no thread: it is answered with a
  // PR comment and settled by hiding it as resolved, the closest GitHub offers.
  it("answers a recorded conversation comment and hides it as resolved", () => {
    expect(prompt).toContain("gh pr comment");
    expect(prompt).toContain("minimizeComment");
    expect(prompt).toContain("classifier:RESOLVED");
    expect(prompt.indexOf("gh pr comment")).toBeLessThan(prompt.indexOf("minimizeComment"));
  });

  // One review summary often yields several TODO items, hence several rows with the
  // same Thread ID; answering row by row posts a reply per suggestion.
  it("answers each Thread ID once per run, covering its finished rows", () => {
    expect(prompt).toContain("Group the rows by `Thread ID`");
    expect(prompt).toContain("post one reply covering exactly those items");
  });

  // Finished items are answered before the rest are done, so the thread stays
  // open and a later run must not answer the same items again.
  it("leaves a partly answered thread open and skips items already answered", () => {
    expect(prompt).toContain("Leave out items an earlier run already answered");
    expect(prompt).toContain("While any item is still incomplete, leave it unresolved");
  });

  // The reply names a commit, so it must not be posted before that commit is on
  // the remote — nor at all if the push failed.
  it("orders the reply after a successful push", () => {
    expect(prompt).toContain("only after the push has succeeded");
    expect(prompt).toContain("If the push failed");
    const pushIdx = prompt.indexOf("only after the push has succeeded");
    const replyIdx = prompt.indexOf("addPullRequestReviewThreadReply");
    expect(pushIdx).toBeLessThan(replyIdx);
  });

  // Describing two shapes for a repo with no PR template makes the section set
  // come out different on every run.
  it("gives the no-template case one fixed body shape", () => {
    expect(prompt).toContain("## Related Resources");
    expect(prompt).not.toContain(`"Related issues" section`);
    expect(prompt).not.toContain("use a standard format");
  });

  // The body is written under the description bar, so the rule has to be next to
  // it rather than somewhere above the git mechanics.
  it("states it alongside the description bar", () => {
    expect(prompt.indexOf("### PR Description: An Overview, Not a Walkthrough")).toBeLessThan(
      prompt.indexOf(NO_WORKSPACE_REFERENCES),
    );
  });
});

const titleSectionOf = (prompt: string) => {
  const start = prompt.indexOf("## PR Title");
  const end = prompt.indexOf("\n## ", start + 1);
  return prompt.slice(start, end === -1 ? undefined : end);
};

describe("buildPRCreatorPrompt", () => {
  it("omits the review-thread section when there is no record", () => {
    const prompt = buildPRCreatorPrompt(baseInput);
    expect(prompt).not.toContain(PR_REVIEW_THREADS_HEADING);
  });

  it("asks for a title composed from this PR's diff when none is given", () => {
    const prompt = buildPRCreatorPrompt(baseInput);
    expect(prompt).toContain("## PR Title");
    expect(prompt).not.toContain("verbatim");
  });

  it("renders the given title as the mandated title", () => {
    const prompt = buildPRCreatorPrompt({ ...baseInput, givenTitle: "Tweak the search query" });
    expect(prompt).toContain("## PR Title");
    expect(prompt).toContain("Tweak the search query");
    expect(prompt).toContain("verbatim");
  });

  it("has a composed title open with the ticket", () => {
    const prompt = buildPRCreatorPrompt({ ...baseInput, ticketRef: "ABC-123" });
    expect(prompt).toContain("`[ABC-123] `");
  });

  // The examples are what the agent copies the shape from, so they carry the
  // workspace's own ticket rather than a placeholder it might copy literally.
  it("shows example titles in the `[ticket] title` shape with this task's ticket", () => {
    const section = titleSectionOf(buildPRCreatorPrompt({ ...baseInput, ticketRef: "ABC-123" }));
    const examples = section.match(/^- `.*`$/gm) ?? [];
    expect(examples.length).toBeGreaterThanOrEqual(2);
    for (const example of examples) expect(example).toMatch(/^- `\[ABC-123\] [A-Z]/);
  });

  it("shows example titles without a bracket when there is no ticket", () => {
    const section = titleSectionOf(buildPRCreatorPrompt(baseInput));
    const examples = section.match(/^- `.*`$/gm) ?? [];
    expect(examples.length).toBeGreaterThanOrEqual(2);
    for (const example of examples) expect(example).not.toContain("[");
  });

  it("asks a composed title to tell itself apart from sibling worktrees' PRs", () => {
    const prompt = buildPRCreatorPrompt({ ...baseInput, sameRepoSiblings: ["my-repo___admin"] });
    expect(prompt).toContain("my-repo___admin");
  });

  it("has no title section when updating an existing PR", () => {
    const prompt = buildPRCreatorPrompt({
      ...baseInput,
      existingPR: { url: "u", title: "t", body: "b" },
    });
    expect(prompt).not.toContain("## PR Title");
  });

  it("says nothing about siblings when updating an existing PR", () => {
    const prompt = buildPRCreatorPrompt({
      ...baseInput,
      existingPR: { url: "u", title: "t", body: "b" },
      sameRepoSiblings: ["my-repo___admin"],
    });
    expect(prompt).not.toContain("my-repo___admin");
  });

  it("renders the recorded threads and the TODO file path", () => {
    const prompt = buildPRCreatorPrompt({
      ...baseInput,
      prReviewThreads: "| PRRT_abc | url | Nil check | **[handler.go]** Add nil check |",
      todoFilePath: "/ws/ws/TODO-my-repo.md",
    });
    expect(prompt).toContain(`## ${PR_REVIEW_THREADS_HEADING}`);
    expect(prompt).toContain("PRRT_abc");
    expect(prompt).toContain("/ws/ws/TODO-my-repo.md");
  });
});
