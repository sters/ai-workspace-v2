/**
 * The repository picker's list, kept in memory so a read never waits on git.
 *
 * Listing runs a git command per clone, which takes seconds while the server
 * is busy running agents. The web server refreshes it on startup and every
 * `REFRESH_INTERVAL_MS`, and drops it whenever this process adds or deletes a
 * clone; a clone made by hand outside aiw shows up on the next refresh.
 */

import type { SelectableRepository } from "@/types/workspace";
import { listSelectableRepositories } from "./quick-create";

export const REFRESH_INTERVAL_MS = 5 * 60_000;

const g = globalThis as unknown as {
  __aiwSelectableRepos?: { list?: SelectableRepository[]; generation: number };
};
const state = (g.__aiwSelectableRepos ??= { generation: 0 });

export async function refreshSelectableRepositories(): Promise<SelectableRepository[]> {
  const generation = state.generation;
  const list = await listSelectableRepositories();
  // A listing that started before an invalidation may predate the clone that caused it.
  if (generation === state.generation) state.list = list;
  return list;
}

export async function getSelectableRepositories(): Promise<SelectableRepository[]> {
  return state.list ?? refreshSelectableRepositories();
}

/** Call after a clone is added or deleted under `repositories/`. */
export function invalidateSelectableRepositories(): void {
  state.generation++;
  state.list = undefined;
  refreshSelectableRepositories().catch((err) => console.warn("[repositories] refresh failed:", err));
}

export function startSelectableRepositoriesRefresh(): void {
  const refresh = () => {
    refreshSelectableRepositories().catch((err) => console.warn("[repositories] refresh failed:", err));
  };
  refresh();
  setInterval(refresh, REFRESH_INTERVAL_MS);
}
