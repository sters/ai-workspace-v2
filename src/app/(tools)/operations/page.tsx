import Link from "@/lib/router/link";
import { useCallback } from "react";
import useSWR from "swr";
import type { OperationListItem } from "@/types/operation";
import type { ChatSessionInfo } from "@/types/chat";
import { OperationSummary, useNow } from "@/components/operation/operation-summary";
import { Button, buttonVariants } from "@/components/shared/buttons/button";
import { Card } from "@/components/shared/containers/card";
import { PageHeader } from "@/components/shared/feedback/page-header";
import { StatusText } from "@/components/shared/feedback/status-text";
import { fetcher, killOperation, killChatSession } from "@/lib/api";
import { useDocumentTitle } from "@/hooks/use-document-title";
import { useRouter, useSearchParams } from "@/lib/router/navigation";
import { CheckboxDropdown } from "@/components/shared/menus/checkbox-dropdown";

function viewHref(op: OperationListItem): string {
  return `/operations/${encodeURIComponent(op.id)}`;
}

const COMPLETED_LIMIT = 50;

/**
 * The page's filter, kept in the URL as the API's own parameters. `type` and
 * `outcome` are comma-separated lists (the router keeps one value per key):
 * absent is all, empty is none.
 */
const FILTER_KEYS = ["type", "outcome", "q"] as const;
type FilterKey = (typeof FILTER_KEYS)[number];

function listParam(params: URLSearchParams, key: FilterKey): string[] | null {
  const raw = params.get(key);
  return raw === null ? null : raw.split(",").filter(Boolean);
}

const OUTCOME_OPTIONS = [
  { value: "completed", label: "Completed" },
  { value: "failed", label: "Failed" },
];

function Filters({ value, types, onChange }: { value: URLSearchParams; types: string[]; onChange: (key: FilterKey, v: string[] | null) => void }) {
  return (
    <div className="mb-4 flex flex-wrap items-center gap-2">
      <CheckboxDropdown
        label="Type"
        allLabel="All types"
        options={types.map((t) => ({ value: t, label: t }))}
        selected={listParam(value, "type")}
        onChange={(v) => onChange("type", v)}
      />
      <CheckboxDropdown
        label="Outcome"
        allLabel="Any outcome"
        options={OUTCOME_OPTIONS}
        selected={listParam(value, "outcome")}
        onChange={(v) => onChange("outcome", v)}
      />
      <input
        aria-label="Workspace"
        value={value.get("q") ?? ""}
        onChange={(e) => onChange("q", e.target.value ? [e.target.value] : null)}
        placeholder="Workspace"
        className="min-w-0 flex-1 rounded-md border bg-background px-2 py-1.5 text-sm sm:max-w-xs"
      />
    </div>
  );
}

export default function OperationsPage() {
  useDocumentTitle("Operations");
  const router = useRouter();
  const searchParams = useSearchParams();
  const filter = new URLSearchParams();
  for (const key of FILTER_KEYS) {
    const v = searchParams.get(key);
    if (v !== null && (v !== "" || key !== "q")) filter.set(key, v);
  }
  const filterQuery = filter.toString();
  const filtering = filterQuery !== "";
  const setFilter = (key: FilterKey, values: string[] | null) => {
    const next = new URLSearchParams(filter);
    if (values === null) next.delete(key);
    else next.set(key, values.join(","));
    const query = next.toString();
    router.replace(query ? `/operations?${query}` : "/operations", { scroll: false });
  };

  const { data: types } = useSWR<string[]>("/api/operations/types", fetcher);

  const { data, error, isLoading, mutate } = useSWR<OperationListItem[]>(
    `/api/operations?status=running${filtering ? `&${filterQuery}` : ""}`,
    fetcher,
    { refreshInterval: 10000 }
  );

  const { data: completedData, mutate: mutateCompleted } = useSWR<OperationListItem[]>(
    `/api/operations?status=completed&limit=${COMPLETED_LIMIT}${filtering ? `&${filterQuery}` : ""}`,
    fetcher,
    { refreshInterval: 30000 }
  );

  const { data: chatSessions, mutate: mutateChatSessions } = useSWR<ChatSessionInfo[]>(
    "/api/chat-sessions",
    fetcher,
    { refreshInterval: 10000 }
  );

  const running = data ?? [];
  const completed = completedData ?? [];
  const activeChats = chatSessions ?? [];
  const now = useNow(running.length > 0 || activeChats.length > 0 ? 1000 : 0);
  const kill = useCallback(
    async (operationId: string) => {
      await killOperation(operationId);
      mutate();
      mutateCompleted();
    },
    [mutate, mutateCompleted]
  );

  const killChat = useCallback(
    async (sessionId: string) => {
      await killChatSession(sessionId);
      mutateChatSessions();
    },
    [mutateChatSessions]
  );

  const refresh = useCallback(() => {
    mutate();
    mutateCompleted();
  }, [mutate, mutateCompleted]);

  const nothing =
    !isLoading &&
    !error &&
    running.length === 0 &&
    completed.length === 0 &&
    activeChats.length === 0;

  return (
    <div>
      <PageHeader
        title="Operations"
        description="Running and recent operations across workspaces."
        onRefresh={refresh}
      />

      <Filters value={filter} types={types ?? []} onChange={setFilter} />

      {isLoading && <StatusText>Loading...</StatusText>}
      {error && (
        <StatusText variant="error">Failed to fetch operations.</StatusText>
      )}

      {nothing && <StatusText>{filtering ? "No operations match the filter." : "No operations."}</StatusText>}

      {running.length > 0 && (
        <div className="grid gap-3">
          {running.map((op) => (
            <Card
              key={op.id}
              className="flex items-center justify-between"
            >
              <OperationSummary operation={op} now={now} />
              <div className="flex shrink-0 items-center gap-2">
                <Link href={viewHref(op)} className={buttonVariants("outline-muted")}>
                  View
                </Link>
                <Button variant="destructive-sm" onClick={() => kill(op.id)}>
                  Cancel
                </Button>
              </div>
            </Card>
          ))}
        </div>
      )}

      {completed.length > 0 && (
        <>
          {running.length > 0 && <hr className="my-6 border-border" />}
          <h2 className="mb-3 text-lg font-semibold">Recent Operations</h2>
          <div className="grid gap-3">
            {completed.map((op) => (
              <Card
                key={op.id}
                className="flex items-center justify-between"
              >
                <OperationSummary operation={op} now={now} />
                <div className="flex shrink-0 items-center gap-2">
                  <Link href={viewHref(op)} className={buttonVariants("outline-muted")}>
                  View
                </Link>
                </div>
              </Card>
            ))}
          </div>
        </>
      )}

      {activeChats.length > 0 && (
        <>
          {(running.length > 0 || completed.length > 0) && <hr className="my-6 border-border" />}
          <h2 className="mb-3 text-lg font-semibold">Active Chat Sessions</h2>
          <div className="grid gap-3">
            {activeChats.map((chat) => (
              <Card
                key={chat.id}
                className="flex items-center justify-between"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <span className="font-semibold">chat</span>
                    <span className="text-sm text-muted-foreground">
                      {chat.workspaceId}
                    </span>
                  </div>
                  <div className="mt-1 text-xs text-muted-foreground">
                    Started {new Date(chat.startedAt).toLocaleString()}
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  <Link
                    href={`/workspace/${encodeURIComponent(chat.workspaceId)}/chat`}
                    className={buttonVariants("outline-muted")}
                  >
                    View
                  </Link>
                  <Button variant="destructive-sm" onClick={() => killChat(chat.id)}>
                    Stop
                  </Button>
                </div>
              </Card>
            ))}
          </div>
        </>
      )}
    </div>
  );
}
