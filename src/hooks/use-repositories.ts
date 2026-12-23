import useSWR from "swr";
import { fetcher } from "@/lib/api";
import type { SelectableRepository } from "@/types/workspace";

interface RepositoriesResponse {
  repositories: SelectableRepository[];
}

/**
 * The cloned repositories under `repositories/`, served from the server's
 * in-memory list (`selectable-repositories.ts`), which it keeps current itself.
 */
export function useRepositories() {
  const { data, error, isLoading, mutate } = useSWR<RepositoriesResponse>(
    "/api/repositories",
    fetcher,
  );

  return {
    repositories: data?.repositories ?? [],
    isLoading,
    error,
    refresh: mutate,
  };
}
