import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "bun:test";
import { OperationCard } from "@/components/workspace/operation-card";
import type {
  OperationEvent,
  OperationListItem,
  OperationResultSummary,
} from "@/types/operation";

let sseEvents: OperationEvent[] = [];
vi.mock("@/hooks/use-sse", () => ({
  useSSE: () => ({ events: sseEvents, connected: false }),
}));

function resultEvent(content: string, childLabel: string): OperationEvent {
  return {
    type: "output",
    operationId: "op-1",
    timestamp: "2026-09-23T00:00:00.000Z",
    data: JSON.stringify({ type: "result", subtype: "success", result: content }),
    childLabel,
    phaseIndex: 3,
  };
}

function renderCard(
  resultSummary: OperationResultSummary,
  events: OperationEvent[] = [],
) {
  sseEvents = events;
  const operation: OperationListItem = {
    id: "op-1",
    type: "create-pr",
    workspace: "ws",
    status: "completed",
    startedAt: "2026-09-23T00:00:00.000Z",
    completedAt: "2026-09-23T00:05:00.000Z",
    resultSummary,
  };
  render(
    <OperationCard
      operation={operation}
      onStartOperation={vi.fn()}
      onCancel={vi.fn()}
    />,
  );
}

describe("OperationCard results", () => {
  it("shows every repository's result, labelled", () => {
    renderCard({
      content: "opened PR for repo-b",
      results: [
        { label: "repo-a", content: "opened PR for repo-a" },
        { label: "repo-b", content: "opened PR for repo-b" },
      ],
    });

    expect(screen.getByText("opened PR for repo-a")).toBeInTheDocument();
    expect(screen.getByText("opened PR for repo-b")).toBeInTheDocument();
    expect(screen.getByText("repo-a")).toBeInTheDocument();
    expect(screen.getByText("repo-b")).toBeInTheDocument();
  });

  // An older summary can hold only the headline; the loaded stream has every
  // child's.
  it("prefers the event stream over a headline-only summary", () => {
    renderCard({ content: "opened PR for repo-b" }, [
      resultEvent("opened PR for repo-a", "repo-a"),
      resultEvent("opened PR for repo-b", "repo-b"),
    ]);

    expect(screen.getByText("opened PR for repo-a")).toBeInTheDocument();
    expect(screen.getByText("opened PR for repo-b")).toBeInTheDocument();
  });

  it("falls back to the summary when no events are loaded", () => {
    renderCard({ content: "collected the reviews" });

    expect(screen.getByText("collected the reviews")).toBeInTheDocument();
  });
});

describe("OperationCard retry", () => {
  function clickRetry(operation: Partial<OperationListItem>) {
    sseEvents = [];
    const onStartOperation = vi.fn(async () => {});
    render(
      <OperationCard
        operation={{
          id: "op-1",
          type: "autonomous",
          workspace: "",
          status: "failed",
          startedAt: "2026-09-23T00:00:00.000Z",
          ...operation,
        }}
        onStartOperation={onStartOperation}
        onCancel={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    return onStartOperation.mock.calls[0];
  }

  const initInputs = { startWith: "init", description: "add login", interactionLevel: "mid" };

  it("continues an autonomous run in the workspace its init created", () => {
    expect(clickRetry({ workspace: "add-login-20260923", inputs: initInputs })).toEqual([
      "autonomous",
      { workspace: "add-login-20260923", ...initInputs, startWith: "execute" },
    ]);
  });

  it("starts over when the init never created a workspace", () => {
    expect(clickRetry({ inputs: initInputs })).toEqual([
      "autonomous",
      { workspace: "", ...initInputs },
    ]);
  });
});
