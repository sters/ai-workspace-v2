import { useEffect, useRef, useReducer, useState } from "react";
import type { OperationEvent } from "@/types/operation";
import { openOperationEventStream, type OperationEventStream } from "@/lib/api/operation-event-stream";

type EventAction = { type: "append"; events: OperationEvent[] } | { type: "clear" };

function eventsReducer(state: OperationEvent[], action: EventAction): OperationEvent[] {
  if (action.type === "clear") return [];
  return state.concat(action.events);
}

export function useSSE(operationId: string | null) {
  const [events, dispatch] = useReducer(eventsReducer, []);
  const [connected, setConnected] = useState(false);
  const [error, setError] = useState(false);
  const [notFound, setNotFound] = useState(false);
  const streamRef = useRef<OperationEventStream | null>(null);

  useEffect(() => {
    if (!operationId) return;

    const stream = openOperationEventStream(operationId, {
      onConnecting: () => {
        // The server replays all events on every connection.
        dispatch({ type: "clear" });
        setError(false);
        setNotFound(false);
      },
      onConnectedChange: setConnected,
      onEvents: (batch) => dispatch({ type: "append", events: batch }),
      onNotFound: () => setNotFound(true),
      onError: () => setError(true),
    });
    streamRef.current = stream;
    return () => stream.close();
  }, [operationId]);

  const clear = () => {
    dispatch({ type: "clear" });
    streamRef.current?.discardPending();
    setError(false);
    setNotFound(false);
  };

  return { events, connected, error, notFound, clear };
}
