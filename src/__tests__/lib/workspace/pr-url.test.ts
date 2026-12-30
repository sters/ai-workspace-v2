import { describe, expect, it, vi, beforeEach } from "bun:test";

import { extractPrUrls } from "@/lib/workspace/pr-url";
import type { PrUrlInfo } from "@/lib/workspace/pr-url";

vi.mock("@/lib/workspace/helpers", async (importOriginal) => {
  const mod = await importOriginal<typeof import("@/lib/workspace/helpers")>();
  return {
    ...mod,
    execArgs: vi.fn(),
  };
});

describe("extractPrUrls", () => {
  it("extracts a single PR URL", async () => {
    const text = "Please review https://github.com/acme/widgets/pull/42";
    const result = extractPrUrls(text);
    expect(result).toEqual([
      {
        url: "https://github.com/acme/widgets/pull/42",
        owner: "acme",
        repo: "widgets",
        repoPath: "github.com/acme/widgets",
        prNumber: 42,
      },
    ]);
  });

  it("extracts multiple PR URLs", async () => {
    const text = [
      "Frontend: https://github.com/acme/widgets/pull/10",
      "Backend: https://github.com/acme/gadgets/pull/20",
    ].join("\n");
    const result = extractPrUrls(text);
    expect(result).toHaveLength(2);
    expect(result[0].repoPath).toBe("github.com/acme/widgets");
    expect(result[0].prNumber).toBe(10);
    expect(result[1].repoPath).toBe("github.com/acme/gadgets");
    expect(result[1].prNumber).toBe(20);
  });

  it("returns empty array when no PR URLs", async () => {
    expect(extractPrUrls("just some text")).toEqual([]);
    expect(extractPrUrls("")).toEqual([]);
  });

  it("ignores GitHub issue URLs", async () => {
    const text = "See https://github.com/acme/widgets/issues/42";
    expect(extractPrUrls(text)).toEqual([]);
  });

  it("ignores non-GitHub URLs", async () => {
    const text = "See https://gitlab.com/acme/widgets/merge_requests/42";
    expect(extractPrUrls(text)).toEqual([]);
  });

  it("deduplicates same PR URL appearing multiple times", async () => {
    const text = ["https://github.com/acme/widgets/pull/42", "same PR: https://github.com/acme/widgets/pull/42"].join(
      "\n",
    );
    const result = extractPrUrls(text);
    expect(result).toHaveLength(1);
  });
});

describe("resolvePrBranch", () => {
  const mockPrUrl: PrUrlInfo = {
    url: "https://github.com/acme/widgets/pull/42",
    owner: "acme",
    repo: "widgets",
    repoPath: "github.com/acme/widgets",
    prNumber: 42,
  };

  let mockExec: ReturnType<typeof vi.fn>;

  beforeEach(async () => {
    const helpers = await import("@/lib/workspace/helpers");
    mockExec = helpers.execArgs as ReturnType<typeof vi.fn>;
    mockExec.mockReset();
  });

  it("returns head and base branch info", async () => {
    const { resolvePrBranch } = await import("@/lib/workspace/pr-url");
    mockExec.mockReturnValue(
      JSON.stringify({
        headRefName: "feature/new-widget",
        baseRefName: "main",
        headRepositoryOwner: { login: "acme" },
        title: "Add the widget",
        body: "It renders.",
      }),
    );

    const result = await resolvePrBranch(mockPrUrl);
    expect(result).toEqual({
      headBranch: "feature/new-widget",
      baseBranch: "main",
      repoPath: "github.com/acme/widgets",
      prUrl: "https://github.com/acme/widgets/pull/42",
      isFork: false,
      title: "Add the widget",
      body: "It renders.",
    });
  });

  it("does not take the owner's capitalization for a fork", async () => {
    const { resolvePrBranch } = await import("@/lib/workspace/pr-url");
    mockExec.mockReturnValue(
      JSON.stringify({ headRefName: "b", baseRefName: "main", headRepositoryOwner: { login: "Acme" } }),
    );
    expect((await resolvePrBranch(mockPrUrl)).isFork).toBe(false);
  });

  it("detects fork PRs", async () => {
    const { resolvePrBranch } = await import("@/lib/workspace/pr-url");
    mockExec.mockReturnValue(
      JSON.stringify({
        headRefName: "fork-branch",
        baseRefName: "main",
        headRepositoryOwner: { login: "contributor" },
      }),
    );

    const result = await resolvePrBranch(mockPrUrl);
    expect(result.isFork).toBe(true);
    expect(result.headBranch).toBe("fork-branch");
  });
});
