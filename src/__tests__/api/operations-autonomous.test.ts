import { describe, it, expect, vi, beforeEach } from "bun:test";

const mockStartOperationPipeline = vi.fn();
const mockBuildAutonomousPipeline = vi.fn(() => [{ kind: "single" }]);
class ConcurrencyLimitError extends Error {}

vi.mock("@/lib/pipeline-manager", () => ({
  startOperationPipeline: (...a: unknown[]) => mockStartOperationPipeline(...a),
  ConcurrencyLimitError,
}));

vi.mock("@/lib/config", () => ({
  resolveWorkspaceName: (name: string) => name,
  getConfig: () => ({ operations: { defaultInteractionLevel: "mid" } }),
  getWorkspaceDir: () => "/ws",
}));

vi.mock("@/lib/pipelines/autonomous", () => ({
  buildAutonomousPipeline: (...a: unknown[]) => mockBuildAutonomousPipeline(...a),
}));

async function postAutonomous(body: Record<string, unknown>) {
  const { POST } = await import("@/app/api/operations/autonomous/route");
  return POST(
    new Request("http://localhost:3741/api/operations/autonomous", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
  );
}

beforeEach(() => {
  mockStartOperationPipeline.mockReset().mockReturnValue({ id: "op" });
  mockBuildAutonomousPipeline.mockClear();
});

describe("POST /api/operations/autonomous", () => {
  // Init picks the repositories from the description; a filter guessed before
  // the workspace exists would only narrow the cycles to the wrong set.
  it("drops repo when starting from init, from the pipeline and the recorded inputs", async () => {
    const res = await postAutonomous({ startWith: "init", description: "Investigate the alert", repo: "acme/api" });

    expect(res.status).toBe(200);
    expect(mockBuildAutonomousPipeline.mock.calls[0][0]).toMatchObject({ repo: undefined });
    expect(mockStartOperationPipeline.mock.calls[0][4]).not.toHaveProperty("repo");
  });

  it("keeps repo for a run on an existing workspace", async () => {
    await postAutonomous({ startWith: "execute", workspace: "ws-a", repo: "github.com/acme/api" });

    expect(mockBuildAutonomousPipeline.mock.calls[0][0]).toMatchObject({ repo: "github.com/acme/api" });
    expect(mockStartOperationPipeline.mock.calls[0][4]).toMatchObject({ repo: "github.com/acme/api" });
  });
});
