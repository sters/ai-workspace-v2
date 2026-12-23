import path from "node:path";
import { getWorkspaceConfigDir } from "@/lib/config/workspace-dir";

/**
 * One writable directory per Slack thread, named in the conversation's prompt.
 *
 * The conversation runs at the ai-workspace root and only its system prompt keeps it
 * out of `workspace/` and `repositories/`. Without a named place, a request that
 * needs a file makes the model invent one, such as `workspace/<something>.yml`,
 * which the WebUI does not list and the prompt forbids deleting.
 *
 * Only the path is computed here; the model creates the directory when it needs it,
 * so a mention that writes nothing leaves nothing behind.
 */

/** Directory under `.ai-workspace/` holding all per-thread scratch space. */
export const SLACK_SCRATCH_DIRNAME = "slack-scratch";

/** Fallback directory name for a thread key with nothing usable in it. */
const FALLBACK_SEGMENT = "thread";

/** Absolute path to the root of the Slack conversation scratch space. */
export function getSlackScratchRoot(workspaceRoot: string): string {
  return path.join(getWorkspaceConfigDir(workspaceRoot), SLACK_SCRATCH_DIRNAME);
}

/**
 * Reduce a Slack thread key to a single safe path segment. The key is a Slack
 * timestamp in practice, but it is interpolated into a prompt the model then
 * uses as a path, so separators and `..` must not be able to name a directory
 * outside the scratch root.
 */
function toSegment(threadKey: string): string {
  const sanitized = threadKey.replace(/[^A-Za-z0-9._-]/g, "_");
  // A segment of dots only (`.`, `..`, …) still resolves outside the root.
  return /[A-Za-z0-9_-]/.test(sanitized) ? sanitized : FALLBACK_SEGMENT;
}

/**
 * Absolute path to the scratch directory for one Slack thread. The directory is
 * not created — the conversation creates it when it actually writes something.
 */
export function getSlackScratchDir(workspaceRoot: string, threadKey: string): string {
  return path.join(getSlackScratchRoot(workspaceRoot), toSegment(threadKey));
}
