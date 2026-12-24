import type { OperationEvent } from "@/types/operation";
import { operationEventSchema } from "@/lib/runtime-schemas";

const MAX_RETRIES = 2;
const RETRY_DELAY_MS = 1000;

export interface OperationEventStreamHandlers {
  /** Before each connection, reconnections included. */
  onConnecting: () => void;
  onConnectedChange: (connected: boolean) => void;
  /** Streamed events arrive in one batch per animation frame. */
  onEvents: (events: OperationEvent[]) => void;
  onNotFound: () => void;
  /** The retries are used up. */
  onError: () => void;
}

export interface OperationEventStream {
  /** Disconnects, handing over what is still batched. */
  close: () => void;
  /** Drops what is batched but not handed over yet. */
  discardPending: () => void;
}

/** Follows an operation's events: a stream while it runs, one JSON list once it is done. */
export function openOperationEventStream(
  operationId: string,
  handlers: OperationEventStreamHandlers,
): OperationEventStream {
  let batch: OperationEvent[] = [];
  let frame = 0;
  let retryCount = 0;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  let controller = new AbortController();

  const discardPending = () => {
    batch = [];
    if (frame) cancelAnimationFrame(frame);
    frame = 0;
  };
  const flush = () => {
    const events = batch;
    discardPending();
    if (events.length > 0) handlers.onEvents(events);
  };

  /** Returns once the operation completed or the server closed the stream. */
  async function readStream(body: ReadableStream<Uint8Array>): Promise<void> {
    const reader = body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    while (true) {
      const { done, value } = await reader.read();
      if (done) return;

      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split("\n");
      buffer = lines.pop() ?? "";

      for (const line of lines) {
        if (!line.startsWith("data: ")) continue;
        try {
          const parsed = operationEventSchema.safeParse(JSON.parse(line.slice(6)));
          if (!parsed.success) continue;
          const event = parsed.data as OperationEvent;
          batch.push(event);
          frame ||= requestAnimationFrame(flush);
          // Child completes carry a childLabel; only the pipeline's own ends the stream.
          if (event.type === "complete" && !event.childLabel) return;
        } catch (err) {
          console.warn("[use-sse] parse error:", line, err);
        }
      }
    }
  }

  async function connect(): Promise<void> {
    discardPending();
    handlers.onConnecting();
    controller = new AbortController();
    const { signal } = controller;
    try {
      const res = await fetch(`/api/events?operationId=${encodeURIComponent(operationId)}`, { signal });
      if (res.status === 404) {
        handlers.onNotFound();
        return;
      }
      if (!res.ok || !res.body) throw new Error(`SSE failed: ${res.status}`);

      if ((res.headers.get("Content-Type") ?? "").includes("application/json")) {
        handlers.onEvents((await res.json()) as OperationEvent[]);
        handlers.onConnectedChange(false);
        return;
      }

      handlers.onConnectedChange(true);
      retryCount = 0;
      await readStream(res.body);
      handlers.onConnectedChange(false);
    } catch {
      if (signal.aborted) return;
      handlers.onConnectedChange(false);
      if (retryCount < MAX_RETRIES) {
        retryCount++;
        retryTimer = setTimeout(() => void connect(), RETRY_DELAY_MS);
      } else {
        handlers.onError();
      }
    }
  }

  void connect();

  return {
    close: () => {
      clearTimeout(retryTimer);
      controller.abort();
      handlers.onConnectedChange(false);
      flush();
    },
    discardPending,
  };
}
