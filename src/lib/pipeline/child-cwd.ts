import path from "node:path";
import { getWorkspaceDir } from "@/lib/config";
import { pathExists } from "@/lib/fs";
import type { ManagedOperation } from "./types";

/**
 * A child runs from its operation's workspace directory, so what it may read
 * and write without asking is that workspace rather than the whole root. An
 * operation filed under a label instead (scheduled tasks, Slack turns) keeps
 * the CLI default, the root.
 */
export async function childCwd(managed: ManagedOperation, explicit: string | undefined): Promise<string | undefined> {
  if (explicit) return explicit;
  const workspace = managed.operation.workspace;
  if (!workspace) return undefined;
  const dir = path.join(getWorkspaceDir(), path.basename(workspace));
  return (await pathExists(dir)) ? dir : undefined;
}
