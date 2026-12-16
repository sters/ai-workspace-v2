import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { describe, expect, it, vi, beforeEach } from "bun:test";
import { stubGlobal } from "@/__tests__/helpers/mocks";

vi.mock("@/lib/router/link", () => ({
  default: ({ href, children }: { href: string; children: React.ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}));

import { ResearchViewer } from "@/components/workspace/research-viewer";

const fetchMock = vi.fn();
const SUMMARY = "## Findings\n\n1. Cache misses on /orders in github.com/acme/api";

beforeEach(() => {
  fetchMock.mockReset().mockResolvedValue({ ok: true, json: async () => ({ id: "op-1" }) });
  stubGlobal("fetch", fetchMock);
});

function request(value: string) {
  fireEvent.change(screen.getByLabelText(/implement from these results/i), { target: { value } });
}

describe("ResearchViewer implement form", () => {
  it("starts autonomous init with the request and the research summary", async () => {
    render(<ResearchViewer workspaceName="research-cache" summary={SUMMARY} files={[]} />);
    request("調査結果1についてworkspaceつくって実装して");
    fireEvent.click(screen.getByRole("button", { name: /start autonomous/i }));

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("/api/operations/autonomous");
    const body = JSON.parse(init.body as string);
    expect(body.startWith).toBe("init");
    expect(body.description.startsWith("調査結果1についてworkspaceつくって実装して")).toBe(true);
    expect(body.description).toContain(SUMMARY);
    await screen.findByText(/started/i);
  });

  it("keeps the request and shows the reason when the server refuses", async () => {
    fetchMock.mockResolvedValue({
      ok: false,
      status: 429,
      text: async () => JSON.stringify({ error: "Too many operations" }),
    });
    render(<ResearchViewer workspaceName="research-cache" summary={SUMMARY} files={[]} />);
    request("Implement finding 1");
    fireEvent.click(screen.getByRole("button", { name: /start autonomous/i }));

    await screen.findByText(/too many operations/i);
    expect((screen.getByLabelText(/implement from these results/i) as HTMLTextAreaElement).value).toBe(
      "Implement finding 1",
    );
  });
});
