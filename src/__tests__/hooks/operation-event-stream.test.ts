// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "bun:test";
import { openOperationEventStream } from "@/lib/api/operation-event-stream";

const event = (data: string, over: object = {}) => ({
  type: "output",
  operationId: "op-1",
  data,
  timestamp: "2026-01-01T00:00:00Z",
  ...over,
});
const sse = (...events: object[]) =>
  new Response(events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join(""), {
    headers: { "Content-Type": "text/event-stream" },
  });

function open() {
  const received: string[] = [];
  const handlers = {
    onConnecting: vi.fn(),
    onConnectedChange: vi.fn(),
    onEvents: vi.fn((batch: { data: string }[]) => void received.push(...batch.map((e) => e.data))),
    onNotFound: vi.fn(),
    onError: vi.fn(),
  };
  return { received, handlers, stream: openOperationEventStream("op-1", handlers) };
}

describe("openOperationEventStream", () => {
  beforeEach(() => void vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] }));
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("hands over streamed events and disconnects on the pipeline's own complete", async () => {
    const child = event("child", { type: "complete", childLabel: "a" });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => sse(event("one"), child, event("done", { type: "complete" }))),
    );
    const { received, handlers, stream } = open();
    await vi.advanceTimersByTimeAsync(0);
    await vi.waitUntil(() => handlers.onConnectedChange.mock.calls.length === 2);
    stream.close();
    expect(received).toEqual(["one", "child", "done"]);
    expect(handlers.onConnectedChange.mock.calls.map(([c]) => c).slice(0, 2)).toEqual([true, false]);
  });

  it("retries twice, then reports the error", async () => {
    const fetchMock = vi.fn(async () => new Response("no", { status: 500 }));
    vi.stubGlobal("fetch", fetchMock);
    const { handlers } = open();
    await vi.advanceTimersByTimeAsync(1000);
    expect(handlers.onError).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1000);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(handlers.onError).toHaveBeenCalledTimes(1);
  });

  it("does not reconnect once closed while a retry is waiting", async () => {
    const fetchMock = vi.fn(async () => new Response("no", { status: 500 }));
    vi.stubGlobal("fetch", fetchMock);
    const { stream } = open();
    await vi.advanceTimersByTimeAsync(10);
    stream.close();
    await vi.advanceTimersByTimeAsync(5000);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
