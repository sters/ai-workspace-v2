import useSWR from "swr";
import type { Opener } from "@/types/opener";
import { showToast } from "@/components/shared/feedback/toast";

interface OpenersResponse {
  openers: Opener[];
}

/** Fetch /api/openers and extract the server's error body on failure. */
async function fetchOpeners(url: string): Promise<OpenersResponse> {
  const res = await fetch(url);
  if (!res.ok) {
    const body = (await res.json().catch(() => null)) as { error?: string } | null;
    throw new Error(body?.error ?? `Failed to load openers (HTTP ${res.status})`);
  }
  return (await res.json()) as OpenersResponse;
}

/**
 * Fetch the openers (editor / terminal / etc., Settings → Openers) used to
 * populate the workspace "Open in..." dropdown. On failure, surfaces the
 * server's error message via a toast.
 */
export function useOpeners() {
  const { data, error, isLoading } = useSWR<OpenersResponse, Error>(
    "/api/openers",
    fetchOpeners,
    {
      onError: (err) => showToast(err.message, "error"),
      shouldRetryOnError: false,
    },
  );
  return {
    openers: data?.openers ?? [],
    isLoading,
    error,
  };
}
