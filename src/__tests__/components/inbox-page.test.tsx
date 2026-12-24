import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "bun:test";
import { SWRConfig } from "swr";
import { stubGlobal } from "@/__tests__/helpers/mocks";
import type { InboxListItem } from "@/hooks/use-inbox";

vi.mock("@/lib/router/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  usePathname: () => "/inbox",
  useSearchParams: () => new URLSearchParams(),
}));

const { default: InboxPage } = await import("@/app/(tools)/inbox/page");

function item(id: number, over: Partial<InboxListItem>): InboxListItem {
  return {
    id,
    source: "slack",
    key: String(id),
    section: "personal",
    workspace: null,
    title: `#chan-${id}`,
    url: null,
    meta: {},
    reasons: [],
    reasonsDismissedAt: null,
    draft: null,
    draftOperationId: null,
    updatedAt: "",
    status: "open",
    drafting: false,
    draftFailed: false,
    entries: [],
    ...over,
  };
}

const mockFetch = vi.fn();

beforeEach(() => {
  mockFetch.mockReset();
  mockFetch.mockImplementation(async (url: string) => ({
    ok: true,
    json: async () => ({
      items: [item(1, { title: "#orders" }), item(2, { source: "pr", title: "feature-users" })],
      gaps: [],
      slack: { collecting: true, canReply: true },
    }),
    url,
  }));
  stubGlobal("fetch", mockFetch);
});

function renderPage() {
  return render(
    <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
      <InboxPage />
    </SWRConfig>,
  );
}

describe("InboxPage", () => {
  it("narrows the list by search and by category", async () => {
    renderPage();
    await waitFor(() => expect(screen.getByText("#orders")).toBeInTheDocument());

    fireEvent.change(screen.getByRole("searchbox", { name: "Search" }), { target: { value: "users" } });
    expect(screen.queryByText("#orders")).toBeNull();
    expect(screen.getByText("feature-users")).toBeInTheDocument();

    fireEvent.change(screen.getByRole("searchbox", { name: "Search" }), { target: { value: "" } });
    fireEvent.click(screen.getByRole("button", { name: "PR" }));
    expect(screen.getByText("#orders")).toBeInTheDocument();
    expect(screen.queryByText("feature-users")).toBeNull();
  });

  it("fetches the closed items only once DONE is chosen", async () => {
    renderPage();
    await waitFor(() => expect(mockFetch.mock.calls.some(([url]) => url === "/api/inbox")).toBe(true));
    expect(mockFetch.mock.calls.some(([url]) => String(url).includes("includeDone"))).toBe(false);

    fireEvent.click(screen.getByRole("button", { name: "DONE" }));
    await waitFor(() => expect(mockFetch.mock.calls.some(([url]) => url === "/api/inbox?includeDone=1")).toBe(true));
  });
});
