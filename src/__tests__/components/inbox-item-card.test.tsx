import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "bun:test";
import { stubGlobal } from "@/__tests__/helpers/mocks";
import { peekChatHandoff } from "@/lib/chat-handoff";
import type { InboxListItem } from "@/hooks/use-inbox";

const mockPush = vi.fn();
vi.mock("@/lib/router/navigation", () => ({
  useRouter: () => ({ push: mockPush, replace: vi.fn() }),
  usePathname: () => "/inbox",
  useSearchParams: () => new URLSearchParams(),
}));

const { InboxItemCard } = await import("@/components/inbox/inbox-item-card");

const mockFetch = vi.fn();
const onChanged = vi.fn();

function item(over: Partial<InboxListItem> = {}): InboxListItem {
  return {
    id: 7,
    source: "slack",
    key: "C1:100.0",
    section: "personal",
    workspace: null,
    title: "#general",
    url: "https://acme.slack.com/archives/C1/p1000",
    meta: { channel: "C1", channelType: "channel" },
    reasons: [],
    reasonsDismissedAt: null,
    draft: null,
    draftOperationId: null,
    updatedAt: "",
    status: "open",
    drafting: false,
    draftFailed: false,
    entries: [
      {
        id: 1,
        key: "100.0",
        author: "U2",
        authorName: "alice",
        body: "can you review the cache change?",
        url: null,
        occurredAt: "2026-12-01T00:00:00.000Z",
        state: "open",
        settledBy: null,
        note: null,
        operationId: null,
      },
    ],
    ...over,
  };
}

function bodyOf(url: string) {
  const call = mockFetch.mock.calls.find(([u]) => u === url);
  return call ? JSON.parse(call[1].body) : undefined;
}

beforeEach(() => {
  mockPush.mockReset();
  onChanged.mockReset();
  mockFetch.mockReset();
  mockFetch.mockResolvedValue({ ok: true, json: async () => ({ workspace: "made-ws" }) });
  stubGlobal("fetch", mockFetch);
  sessionStorage.clear();
});

describe("InboxItemCard", () => {
  it("sends the edited draft as the person", async () => {
    render(<InboxItemCard item={item({ draft: "Looking now." })} canReply onChanged={onChanged} />);
    const box = screen.getByRole("textbox", { name: "Reply" });
    expect(box).toHaveValue("Looking now.");
    fireEvent.change(box, { target: { value: "Looking now, back in 10." } });
    fireEvent.click(screen.getByRole("button", { name: "Send as you" }));
    await waitFor(() => expect(onChanged).toHaveBeenCalled());
    expect(bodyOf("/api/inbox/reply")).toEqual({ itemId: 7, text: "Looking now, back in 10." });
  });

  it("stays closed after Close until a new draft arrives", () => {
    const { rerender } = render(
      <InboxItemCard item={item({ draft: "Looking now." })} canReply onChanged={onChanged} />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(screen.queryByRole("textbox", { name: "Reply" })).toBeNull();

    rerender(<InboxItemCard item={item({ draft: "Looking now." })} canReply onChanged={onChanged} />);
    expect(screen.queryByRole("textbox", { name: "Reply" })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Reply" }));
    expect(screen.getByRole("textbox", { name: "Reply" })).toHaveValue("Looking now.");
    fireEvent.click(screen.getByRole("button", { name: "Close" }));

    rerender(<InboxItemCard item={item({ draft: "Second take." })} canReply onChanged={onChanged} />);
    expect(screen.getByRole("textbox", { name: "Reply" })).toHaveValue("Second take.");
  });

  it("cannot send without a user token", () => {
    render(<InboxItemCard item={item({ draft: "Looking now." })} canReply={false} onChanged={onChanged} />);
    expect(screen.getByRole("button", { name: "Send as you" })).toBeDisabled();
  });

  it("reacts with a configured reaction to mark the item done", async () => {
    render(<InboxItemCard item={item()} canReply reactions={["white_check_mark", "pray"]} onChanged={onChanged} />);
    fireEvent.change(screen.getByRole("combobox", { name: "React as you and mark done" }), {
      target: { value: "pray" },
    });
    await waitFor(() => expect(bodyOf("/api/inbox/react")).toEqual({ itemId: 7, reaction: "pray" }));
  });

  it("offers no reaction without a user token", () => {
    render(<InboxItemCard item={item()} canReply={false} reactions={["white_check_mark"]} onChanged={onChanged} />);
    expect(screen.queryByRole("combobox", { name: /^React / })).toBeNull();
  });

  it("folds a long PR comment to its last lines until asked", () => {
    const body = Array.from({ length: 12 }, (_, i) => `line ${i + 1}`).join("\n");
    const pr = item({
      source: "pr",
      title: "acme/widgets#1",
      url: null,
      entries: [{ ...item().entries[0], body }],
    });
    const { container } = render(<InboxItemCard item={pr} canReply={false} onChanged={onChanged} />);
    const shown = () => container.querySelector("li p")?.textContent;
    expect(shown()).toBe(body.split("\n").slice(4).join("\n"));

    fireEvent.click(screen.getByRole("button", { name: "Show 4 earlier lines" }));
    expect(shown()).toBe(body);
    fireEvent.click(screen.getByRole("button", { name: "Fold earlier lines" }));
    expect(shown()).toBe(body.split("\n").slice(4).join("\n"));
  });

  it("marks the item done or dismissed", async () => {
    render(<InboxItemCard item={item()} canReply onChanged={onChanged} />);
    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    await waitFor(() => expect(bodyOf("/api/inbox/resolve")).toEqual({ itemId: 7, as: "dismissed" }));
  });

  it("creates a workspace before opening a chat on the conversation", async () => {
    render(<InboxItemCard item={item()} canReply onChanged={onChanged} />);
    fireEvent.click(screen.getByRole("button", { name: "Chat" }));
    await waitFor(() => expect(mockPush).toHaveBeenCalledWith("/workspace/made-ws/chat/interactive"));
    expect(bodyOf("/api/inbox/workspace")).toEqual({ itemId: 7 });
    expect(peekChatHandoff("made-ws")?.discussion).toContain("alice: can you review the cache change?");
  });

  it("opens the chat in the linked workspace without creating another", async () => {
    render(<InboxItemCard item={item({ workspace: "feat" })} canReply onChanged={onChanged} />);
    fireEvent.click(screen.getByRole("button", { name: "Chat" }));
    await waitFor(() => expect(mockPush).toHaveBeenCalledWith("/workspace/feat/chat/interactive"));
    expect(mockFetch).not.toHaveBeenCalled();
  });

  const prItem = (over: Partial<InboxListItem> = {}) =>
    item({
      source: "pr",
      section: "pr",
      key: "feat",
      workspace: "feat",
      title: "feat",
      url: "/workspace/feat/pull-requests",
      entries: [
        {
          id: 1,
          key: "u1",
          author: "reviewer",
          authorName: null,
          body: "This skips the unlock.",
          url: "u1",
          occurredAt: "2026-12-01T00:00:00.000Z",
          state: "open",
          settledBy: null,
          note: "Validated valid: wrap it in try/finally",
          operationId: null,
        },
      ],
      ...over,
    });

  it("offers check, validate and triage on a PR item, with its reasons and verdicts, but no Slack actions", () => {
    render(
      <InboxItemCard
        item={prItem({ reasons: [{ kind: "ci-failing", repoName: "widgets", since: null }] })}
        canReply
        onChanged={onChanged}
      />,
    );
    expect(screen.getByText("CI failing on widgets")).toBeInTheDocument();
    expect(screen.getByText("Validated valid: wrap it in try/finally")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Draft a reply" })).toBeNull();
    for (const name of ["Check if needed", "Validate", "Triage", "Done"]) {
      expect(screen.getByRole("button", { name })).toBeInTheDocument();
    }
  });

  it("starts a triage from the inbox and links the operation without leaving the page", async () => {
    mockFetch.mockResolvedValue({ ok: true, json: async () => ({ id: "op-1" }) });
    render(<InboxItemCard item={prItem()} canReply onChanged={onChanged} />);
    fireEvent.click(screen.getByRole("button", { name: "Triage" }));
    await waitFor(() => expect(bodyOf("/api/inbox/pr-action")).toEqual({ itemId: 7, action: "triage" }));
    expect(await screen.findByRole("link", { name: "Triage started" })).toHaveAttribute(
      "href",
      "/workspace/feat/operations?operationId=op-1",
    );
    expect(mockPush).not.toHaveBeenCalled();
  });

  it("offers only triage when nothing but failing CI is open", () => {
    render(
      <InboxItemCard
        item={prItem({ entries: [], reasons: [{ kind: "ci-failing", repoName: "widgets", since: null }] })}
        canReply
        onChanged={onChanged}
      />,
    );
    expect(screen.getByRole("button", { name: "Triage" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Validate" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Check if needed" })).toBeNull();
  });
});

describe("InboxItemCard labels", () => {
  it("leads with where the item comes from", () => {
    const { rerender } = render(<InboxItemCard item={item({ section: "broadcast" })} canReply onChanged={onChanged} />);
    expect(screen.getByText("Slack")).toBeInTheDocument();
    rerender(
      <InboxItemCard item={item({ source: "pr", section: "pr", title: "feat" })} canReply onChanged={onChanged} />,
    );
    expect(screen.getByText("PR")).toBeInTheDocument();
  });

  it("shows the item's status as TODO, InProgress or DONE", () => {
    const pr = (status: InboxListItem["status"]) => item({ source: "pr", section: "pr", title: "feat", status });
    const { rerender } = render(<InboxItemCard item={pr("open")} canReply onChanged={onChanged} />);
    expect(screen.getByText("TODO")).toBeInTheDocument();
    rerender(<InboxItemCard item={pr("in_progress")} canReply onChanged={onChanged} />);
    expect(screen.getByText("InProgress")).toBeInTheDocument();
    rerender(<InboxItemCard item={pr("done")} canReply onChanged={onChanged} />);
    expect(screen.getByText("DONE")).toBeInTheDocument();
  });

  it("shows a Slack message the way Slack does, with its links", () => {
    const entry = {
      ...item().entries[0],
      body: "<!here> see <https://example.com/doc|the doc> for <!subteam^S1|@foo-bar>",
    };
    render(<InboxItemCard item={item({ entries: [entry] })} canReply onChanged={onChanged} />);
    expect(screen.getByText(/@here see/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "the doc" })).toHaveAttribute("href", "https://example.com/doc");
    expect(screen.getByText(/for @foo-bar/)).toBeInTheDocument();
  });
});
