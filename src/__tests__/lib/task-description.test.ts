import { describe, expect, it } from "bun:test";
import {
  SELECTED_REPOS_HEADING,
  withResearchContext,
  withSelectedRepositories,
} from "@/lib/task-description";

describe("withSelectedRepositories", () => {
  it("appends the ticked repositories as one list under the heading", () => {
    expect(
      withSelectedRepositories("Add retry logic", [
        "github.com/acme/web",
        "github.com/acme/api",
      ]),
    ).toBe(
      `Add retry logic\n\n${SELECTED_REPOS_HEADING}\n- github.com/acme/web\n- github.com/acme/api`,
    );
  });

  it("leaves a description with nothing ticked exactly as it was typed", () => {
    expect(withSelectedRepositories("Add retry logic", [])).toBe("Add retry logic");
  });

  it("does not turn a blank description into a request made of repositories", () => {
    // The start buttons are disabled on an empty description, and a repository
    // list is not something to start a run from.
    expect(withSelectedRepositories("   \n ", ["github.com/acme/web"])).toBe("");
  });

  it("keeps the typed description's own blank lines but not its trailing ones", () => {
    expect(withSelectedRepositories("line one\n\nline two\n\n", ["github.com/acme/web"])).toBe(
      `line one\n\nline two\n\n${SELECTED_REPOS_HEADING}\n- github.com/acme/web`,
    );
  });
});

describe("withResearchContext", () => {
  const summary = "## Findings\n\n1. Cache misses on /orders\n2. N+1 query in users list";

  it("keeps the request first and carries the research summary verbatim beneath it", () => {
    const out = withResearchContext("調査結果1を実装して", { workspace: "research-cache", summary });
    expect(out.startsWith("調査結果1を実装して\n\n")).toBe(true);
    expect(out).toContain(summary);
  });

  // Agents run from their own workspace directory, a sibling of the source's.
  it("points at the source workspace's other reports by their path from the new workspace's directory", () => {
    const out = withResearchContext("Implement finding 2", { workspace: "research-cache", summary });
    expect(out).toContain("`../research-cache/artifacts/research/`");
  });

  it("does not turn a blank request into one made of the research", () => {
    expect(withResearchContext("  \n", { workspace: "research-cache", summary })).toBe("");
  });
});
