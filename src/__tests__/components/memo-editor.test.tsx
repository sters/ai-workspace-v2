// @vitest-environment happy-dom
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "bun:test";
import { SWRConfig } from "swr";

vi.mock("@/components/shared/content/monaco-editor-lazy", () => ({
  MonacoEditorLazy: (props: { defaultValue?: string; onChange: (value: string) => void }) => (
    <textarea aria-label="memo" defaultValue={props.defaultValue} onChange={(e) => props.onChange(e.target.value)} />
  ),
}));
vi.mock("@/hooks/use-start-and-navigate", () => ({ useStartAndNavigate: () => vi.fn() }));

import { MemoEditor } from "@/components/workspace/memo-editor";

let stored: string;
let status: { get: number; post: number };
const posted = vi.fn();
let cache: Map<string, never>;

/** The page with the memo tab shown or not; the app's SWR cache outlives the tab. */
function open(name: string) {
  const page = (shown: boolean) => (
    <SWRConfig value={{ provider: () => cache, dedupingInterval: 0, shouldRetryOnError: false }}>
      {shown && <MemoEditor workspaceName={name} workspacePath={`/ws/${name}`} />}
    </SWRConfig>
  );
  const { rerender } = render(page(true));
  return { show: () => rerender(page(true)), leave: () => rerender(page(false)) };
}
const editor = async () => (await screen.findByLabelText("memo")) as HTMLTextAreaElement;

beforeEach(() => {
  stored = "saved text";
  status = { get: 200, post: 200 };
  cache = new Map();
  posted.mockReset();
  vi.stubGlobal("fetch", async (_url: string, init?: RequestInit) => {
    if (init?.method !== "POST") return Response.json({ content: stored }, { status: status.get });
    const { content } = JSON.parse(String(init.body));
    posted(content);
    if (status.post === 200) stored = content;
    return Response.json({ ok: true }, { status: status.post });
  });
  // The save as the page is left: refused, so what was typed stays unsaved.
  vi.stubGlobal("navigator", Object.assign(navigator, { sendBeacon: () => false }));
  vi.useFakeTimers({ shouldAdvanceTime: true } as never);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const autoSave = () => act(async () => void vi.advanceTimersByTime(60_000));

describe("MemoEditor", () => {
  it("offers no editor when the memo could not be read, so nothing replaces it", async () => {
    status.get = 500;
    open("a");
    expect(await screen.findByText("Could not load the memo.")).toBeInTheDocument();
    expect(screen.queryByLabelText("memo")).toBeNull();
  });

  it("saves again after a refused save, and says the first one failed", async () => {
    open("b");
    fireEvent.change(await editor(), { target: { value: "new" } });
    status.post = 500;
    await autoSave();
    expect(await screen.findByText(/could not save/i)).toBeInTheDocument();
    status.post = 200;
    await autoSave();
    await waitFor(() => expect(stored).toBe("new"));
    await autoSave();
    expect(posted).toHaveBeenCalledTimes(2);
  });

  it("opens on the file as it is now, or on what was typed and never saved", async () => {
    const tab = open("c");
    await editor();
    tab.leave();
    stored = "changed elsewhere";
    tab.show();
    expect((await editor()).value).toBe("changed elsewhere");

    fireEvent.change(await editor(), { target: { value: "typed" } });
    tab.leave();
    tab.show();
    expect((await editor()).value).toBe("typed");
    await autoSave();
    await waitFor(() => expect(stored).toBe("typed"));
  });
});
