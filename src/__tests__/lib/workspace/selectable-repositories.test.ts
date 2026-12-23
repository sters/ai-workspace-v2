import { describe, it, expect, vi, beforeEach } from "bun:test";
import * as actualQuickCreate from "@/lib/workspace/quick-create";
import type { SelectableRepository } from "@/types/workspace";

const realQuickCreate = { ...actualQuickCreate };
const mockList = vi.fn<() => Promise<SelectableRepository[]>>();

vi.mock("@/lib/workspace/quick-create", () => ({
  ...realQuickCreate,
  listSelectableRepositories: () => mockList(),
}));

const {
  getSelectableRepositories,
  invalidateSelectableRepositories,
  refreshSelectableRepositories,
} = await import("@/lib/workspace/selectable-repositories");

function repo(repoPath: string): SelectableRepository {
  return { repoPath, repoName: repoPath.split("/").pop()!, baseBranch: "main" };
}

function deferred<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => { resolve = r; });
  return { promise, resolve };
}

describe("selectable repositories cache", () => {
  beforeEach(() => {
    mockList.mockReset();
    invalidateSelectableRepositories();
    mockList.mockReset();
  });

  it("answers later reads from the cache without listing again", async () => {
    mockList.mockResolvedValue([repo("github.com/acme/web")]);
    await getSelectableRepositories();
    mockList.mockResolvedValue([repo("github.com/acme/api")]);

    expect(await getSelectableRepositories()).toEqual([repo("github.com/acme/web")]);
    expect(mockList).toHaveBeenCalledTimes(1);
  });

  it("serves what a background refresh found", async () => {
    mockList.mockResolvedValue([repo("github.com/acme/web")]);
    await getSelectableRepositories();
    mockList.mockResolvedValue([repo("github.com/acme/web"), repo("github.com/acme/api")]);

    await refreshSelectableRepositories();

    expect((await getSelectableRepositories()).map((r) => r.repoPath))
      .toEqual(["github.com/acme/web", "github.com/acme/api"]);
  });

  it("does not keep a listing that started before a clone landed", async () => {
    const stale = deferred<SelectableRepository[]>();
    mockList.mockReturnValueOnce(stale.promise);
    const inFlight = refreshSelectableRepositories();

    mockList.mockResolvedValue([repo("github.com/acme/web"), repo("github.com/acme/new")]);
    invalidateSelectableRepositories();
    stale.resolve([repo("github.com/acme/web")]);
    await inFlight;

    expect((await getSelectableRepositories()).map((r) => r.repoPath))
      .toEqual(["github.com/acme/web", "github.com/acme/new"]);
  });
});
