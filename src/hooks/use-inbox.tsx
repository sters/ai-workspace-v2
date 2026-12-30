import useSWR, { useSWRConfig } from "swr";
import { fetcher, postJson } from "@/lib/api";
import type { InboxGap, InboxItem } from "@/types/inbox";

export interface InboxListItem extends InboxItem {
  drafting: boolean;
  draftFailed: boolean;
}

export interface InboxResponse {
  items: InboxListItem[];
  gaps: InboxGap[];
  slack: { collecting: boolean; canReply: boolean; reactions: string[] };
}

const REFRESH_MS = 10_000;
const COUNT_URL = "/api/inbox/count";

export function inboxUrl(opts: { workspace?: string; includeDone?: boolean }): string {
  const params = new URLSearchParams();
  if (opts.workspace) params.set("workspace", opts.workspace);
  if (opts.includeDone) params.set("includeDone", "1");
  const query = params.toString();
  return `/api/inbox${query ? `?${query}` : ""}`;
}

/** The inbox, or one workspace's part of it; polls faster while a draft is being written. */
export function useInbox(opts: { workspace?: string; includeDone?: boolean } = {}) {
  const { mutate: mutateCache } = useSWRConfig();
  const { data, error, isLoading, mutate } = useSWR<InboxResponse>(inboxUrl(opts), fetcher, {
    refreshInterval: (latest) => (latest?.items?.some((i) => i.drafting) ? 3_000 : REFRESH_MS),
    // The sidebar's count is on a slower interval of its own.
    onSuccess: () => void mutateCache(COUNT_URL),
  });
  return { data, error, isLoading, mutate };
}

export function useInboxOpenCount(): number {
  const { data } = useSWR<{ open: number }>(COUNT_URL, fetcher, { refreshInterval: 60_000 });
  return data?.open ?? 0;
}

/** Errors come back as the API's JSON body; this takes its `error` text. */
export function apiError(res: { ok: false; error: string }): string {
  try {
    const parsed = JSON.parse(res.error) as { error?: unknown };
    return typeof parsed.error === "string" ? parsed.error : res.error;
  } catch {
    return res.error;
  }
}

export { postJson };
