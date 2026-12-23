import { afterEach, beforeEach, expect, it, vi } from "bun:test";
import { advanceTimersByTimeAsync, stubGlobal, unstubAllGlobals } from "@/__tests__/helpers/mocks";
import { act, renderHook } from "@testing-library/react";
import { SWRConfig } from "swr";
import type { ReactNode } from "react";
import { useWorkspaceChanges } from "@/hooks/use-workspace";

const wrapper = ({ children }: { children: ReactNode }) => (
  <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>{children}</SWRConfig>
);

let clock = 0;
let readMs = 0;
const mockFetch = vi.fn(async () => {
  clock += readMs;
  return { ok: true, status: 200, json: async () => ({ repos: [] }) };
});

beforeEach(() => {
  mockFetch.mockClear();
  vi.useFakeTimers();
  vi.spyOn(performance, "now").mockImplementation(() => clock);
  stubGlobal("fetch", mockFetch);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  unstubAllGlobals();
});

async function readsAfter(ms: number, took: number): Promise<number> {
  readMs = took;
  const { unmount } = renderHook(() => useWorkspaceChanges("feat"), { wrapper });
  await act(() => advanceTimersByTimeAsync(1_000));
  mockFetch.mockClear();
  await act(() => advanceTimersByTimeAsync(ms, 1_000));
  const reads = mockFetch.mock.calls.length;
  unmount();
  return reads;
}

it("re-reads a quick listing on the usual interval and rests longer after a slow one", async () => {
  expect(await readsAfter(100_000, 50)).toBeGreaterThanOrEqual(4);
  // The first timer is set before any read has finished, so one read comes at the usual interval.
  expect(await readsAfter(100_000, 4_000)).toBeLessThanOrEqual(2);
});
