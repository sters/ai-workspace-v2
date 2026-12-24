import type { ManagedOperation } from "./types";

export const operations = new Map<string, ManagedOperation>();
export const interjectsInFlight = new Set<string>();

export function nextId(): string {
  return crypto.randomUUID();
}

export function findRunningOpsByWorkspace(workspace: string): ManagedOperation[] {
  return [...operations.values()].filter(
    (managed) => managed.operation.workspace === workspace && managed.operation.status === "running",
  );
}
