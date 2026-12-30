// @vitest-environment happy-dom
import { act, render, screen, fireEvent, waitFor } from "@testing-library/react";
import { describe, expect, it, vi, beforeEach } from "bun:test";

const mockStartAndNavigate = vi.fn();
const mockUseRunningOperations = vi.fn();

vi.mock("@/hooks/use-running-operations", () => ({
  useRunningOperations: () => mockUseRunningOperations(),
}));

vi.mock("@/hooks/use-start-and-navigate", () => ({
  useStartAndNavigate: () => mockStartAndNavigate,
}));

import { ReadmeUpdater } from "@/components/workspace/readme-updater";

function setRunning(opts: { workspaceRunning?: boolean; updateReadmeRunning?: boolean }) {
  mockUseRunningOperations.mockReturnValue({
    isWorkspaceRunning: () => Boolean(opts.workspaceRunning),
    isWorkspaceTypeRunning: (_ws: string, type: string) =>
      type === "update-readme" ? Boolean(opts.updateReadmeRunning) : false,
  });
}

beforeEach(() => {
  mockStartAndNavigate.mockReset();
});

describe("ReadmeUpdater", () => {
  it("submits with interject=true when in interject mode", () => {
    setRunning({ workspaceRunning: true });
    render(<ReadmeUpdater workspaceName="ws" workspacePath="/ws/ws" />);

    fireEvent.change(screen.getByRole("textbox"), { target: { value: "tighten objective" } });
    fireEvent.click(screen.getByRole("button", { name: /interject \+ restart/i }));

    expect(mockStartAndNavigate).toHaveBeenCalledWith(
      "update-readme",
      expect.objectContaining({
        workspace: "/ws/ws",
        instruction: "tighten objective",
        interject: "true",
      }),
    );
  });

  it("starts autonomous after the update when nothing is running", () => {
    setRunning({});
    render(<ReadmeUpdater workspaceName="ws" workspacePath="/ws/ws" />);

    fireEvent.change(screen.getByRole("textbox"), { target: { value: "add risks" } });
    fireEvent.click(screen.getByRole("button", { name: /start autonomous/i }));

    const call = mockStartAndNavigate.mock.calls[0];
    expect(call[0]).toBe("update-readme");
    expect(call[1].interject).toBeUndefined();
    expect(call[1].startAutonomous).toBe("true");
    expect(call[1].instruction).toBe("add risks");
  });

  it("keeps what was typed when the operation is refused, and clears it once one started", async () => {
    setRunning({});
    render(<ReadmeUpdater workspaceName="ws" workspacePath="/ws/ws" />);
    const box = screen.getByRole("textbox") as HTMLTextAreaElement;
    const submit = () => fireEvent.click(screen.getByRole("button", { name: /start autonomous/i }));
    fireEvent.change(box, { target: { value: "add risks" } });

    mockStartAndNavigate.mockResolvedValueOnce(null);
    submit();
    await act(async () => {});
    expect(box.value).toBe("add risks");

    mockStartAndNavigate.mockResolvedValueOnce("op-1");
    submit();
    await waitFor(() => expect(box.value).toBe(""));
  });

  it("offers updating the README alone, leaving the follow-up to the judge", () => {
    setRunning({});
    render(<ReadmeUpdater workspaceName="ws" workspacePath="/ws/ws" />);

    fireEvent.change(screen.getByRole("textbox"), { target: { value: "add risks" } });
    fireEvent.click(screen.getByRole("button", { name: /more options/i }));
    fireEvent.click(screen.getByText("Update README only"));

    const call = mockStartAndNavigate.mock.calls[0];
    expect(call[0]).toBe("update-readme");
    expect(call[1].startAutonomous).toBeUndefined();
    expect(call[1].instruction).toBe("add risks");
  });

  it("disables the form when an update-readme is already running", () => {
    setRunning({ updateReadmeRunning: true });
    render(<ReadmeUpdater workspaceName="ws" workspacePath="/ws/ws" />);
    expect(screen.getByRole("textbox")).toBeDisabled();
  });
});
