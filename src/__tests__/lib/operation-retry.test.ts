import { describe, expect, it } from "bun:test";
import { createPrSchema, workspacePruneSchema } from "@/lib/schemas";
import { retryRequest } from "@/lib/operation-retry";

describe("retryRequest", () => {
  it("keeps a run on its one repository, and its draft choice", () => {
    const body = retryRequest({ type: "create-pr", workspace: "ws", inputs: { repo: "widgets", draft: "false" } });
    expect(createPrSchema.parse(body)).toMatchObject({ workspace: "ws", repository: "widgets", draft: false });
  });

  it("repeats a prune in its own scope, and not one whose scope was not recorded", () => {
    const inputs = { days: "30", archivedOnly: "false" };
    const body = retryRequest({ type: "workspace-prune", workspace: "prune-30d", inputs });
    expect(workspacePruneSchema.parse(body)).toEqual({ days: 30, archivedOnly: false });
    expect(retryRequest({ type: "workspace-prune", workspace: "prune-30d" })).toBeNull();
  });

  it("continues an autonomous run in the workspace its init created", () => {
    const inputs = { startWith: "init", description: "x" };
    expect(retryRequest({ type: "autonomous", workspace: "ws", inputs })?.startWith).toBe("execute");
    expect(retryRequest({ type: "autonomous", workspace: "", inputs })?.startWith).toBe("init");
  });

  it("offers nothing for an operation its inputs cannot start again", () => {
    expect(retryRequest({ type: "post-review-findings", workspace: "ws", inputs: { findingCount: "2" } })).toBeNull();
    expect(retryRequest({ type: "scheduled-task", workspace: "scheduled-task-1" })).toBeNull();
  });
});
