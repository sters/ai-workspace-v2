import { getDb, markAllSessionsExited } from "@/lib/db";
import { syncManagedHooks } from "@/lib/claude/hooks/sync";
import { failStaleOperations } from "@/lib/pipeline";
import { startSelectableRepositoriesRefresh } from "@/lib/workspace/selectable-repositories";

export async function runWebServerStartup(): Promise<void> {
  getDb();
  // Chat sessions recorded as live belong to a previous process.
  markAllSessionsExited();
  await syncManagedHooks().catch((err) => console.warn("[hooks] sync failed:", err));
  // Interrupted operations are settled, never resumed: their phases cannot
  // continue, and running them again repeats side effects.
  failStaleOperations();
  startSelectableRepositoriesRefresh();
}
