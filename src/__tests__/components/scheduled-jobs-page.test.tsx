import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "bun:test";
import { SWRConfig } from "swr";
import { stubGlobal } from "@/__tests__/helpers/mocks";
import type { ScheduledTask } from "@/types/scheduled-task";

vi.mock("@/lib/router/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  usePathname: () => "/scheduled-jobs",
  useSearchParams: () => new URLSearchParams(),
}));

const { default: ScheduledTasksPage } = await import("@/app/(tools)/scheduled-jobs/page");

function task(over: Partial<ScheduledTask>): ScheduledTask {
  return {
    id: 7,
    title: "Nightly report",
    request: "",
    kind: "workflow",
    prompt: "",
    steps: [{ kind: "prompt", run: "report", model: null, effort: null }],
    cron: "0 3 * * *",
    overlap: "skip",
    enabled: true,
    notify: true,
    builtin: null,
    nextRunAt: "2999-01-01T00:00:00.000Z",
    queued: false,
    lastRunAt: null,
    lastSucceededAt: null,
    lastExitCode: null,
    lastOutput: null,
    proposedUpdate: null,
    createdAt: "",
    updatedAt: "",
    ...over,
  };
}

const run = {
  id: "op-1",
  type: "scheduled-task",
  workspace: "scheduled-task-7",
  status: "running",
  startedAt: "2026-01-01T00:00:00.000Z",
};

let tasks: ScheduledTask[];
let runs: unknown[];
const mockFetch = vi.fn();

beforeEach(() => {
  tasks = [task({})];
  runs = [];
  mockFetch.mockReset();
  mockFetch.mockImplementation(async (url: string, init?: RequestInit) => {
    let body: unknown = [];
    if (url === "/api/scheduled-tasks") body = { tasks, models: [] };
    else if (url === "/api/scheduled-tasks/run" && init?.method === "POST") {
      runs = [run];
      body = run;
    } else if (url.startsWith("/api/operations?workspace=scheduled-task-7")) body = runs;
    return { ok: true, json: async () => body, text: async () => JSON.stringify(body) };
  });
  stubGlobal("fetch", mockFetch);
});

function renderPage() {
  return render(
    <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
      <ScheduledTasksPage />
    </SWRConfig>,
  );
}

const runPosts = () => mockFetch.mock.calls.filter(([url]) => url === "/api/scheduled-tasks/run").length;

describe("ScheduledTasksPage Run now", () => {
  it("shows the started run at once and refuses a second start while it runs", async () => {
    renderPage();
    const button = await screen.findByRole("button", { name: "Run now" });
    // One for the planning runs, one for this task's runs.
    await waitFor(() => expect(screen.getAllByText("No runs yet.")).toHaveLength(2));

    fireEvent.click(button);

    await waitFor(() => expect(screen.getAllByText("No runs yet.")).toHaveLength(1));
    const running = screen.getByRole("button", { name: /Run now/ });
    expect(running).toBeDisabled();
    expect(running.querySelector("[role=status]")).not.toBeNull();

    fireEvent.click(running);
    expect(runPosts()).toBe(1);
  });

  it("keeps a command task's button spinning until the worker picks it up", async () => {
    tasks = [task({ kind: "command", prompt: "echo hi", steps: [] })];
    mockFetch.mockImplementation(async (url: string, init?: RequestInit) => {
      if (url === "/api/scheduled-tasks/run" && init?.method === "POST")
        tasks = [{ ...tasks[0], nextRunAt: new Date().toISOString() }];
      const body =
        url === "/api/scheduled-tasks" ? { tasks, models: [] } : url.startsWith("/api/operations") ? [] : { ok: true };
      return { ok: true, json: async () => body, text: async () => JSON.stringify(body) };
    });
    renderPage();
    fireEvent.click(await screen.findByRole("button", { name: "Run now" }));

    await screen.findByText(/starts within a minute/);
    await waitFor(() =>
      expect(mockFetch.mock.calls.filter(([url]) => url === "/api/scheduled-tasks").length).toBeGreaterThan(1),
    );
    expect(screen.getByRole("button", { name: /Run now/ })).toBeDisabled();
  });
});
