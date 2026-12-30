import type { OperationListItem, OperationType } from "@/types/operation";

/**
 * Operations a Retry cannot start again from what was recorded: their inputs
 * name less than the request held, or nothing starts them over HTTP.
 */
const NOT_REPLAYABLE: ReadonlySet<OperationType> = new Set<OperationType>([
  "delete",
  "slack-chat",
  "post-review-findings",
  "validate-pr-comments",
  "scheduled-task",
  "draft-inbox-reply",
  "init-from-pr",
  "plan-verification",
]);

/** Operations that take their `repo` input as `repository`. */
const TAKES_REPOSITORY: ReadonlySet<OperationType> = new Set<OperationType>(["execute", "review", "create-pr"]);
const PRUNES: ReadonlySet<OperationType> = new Set<OperationType>(["workspace-prune", "operation-prune"]);

/** The request that runs `operation` again as it was, or null when it cannot be. */
export function retryRequest(
  operation: Pick<OperationListItem, "type" | "workspace" | "inputs">,
): Record<string, string> | null {
  const { type, workspace, inputs = {} } = operation;
  if (NOT_REPLAYABLE.has(type)) return null;
  // One recorded before its scope was would run with the defaults, and delete by them.
  if (PRUNES.has(type)) return inputs.days ? inputs : null;
  if (type === "mcp-auth") return { serverName: workspace.replace(/^mcp:/, ""), ...inputs };
  return {
    workspace,
    ...inputs,
    ...(TAKES_REPOSITORY.has(type) && inputs.repo && { repository: inputs.repo }),
    // An autonomous run started from init has its workspace once init created it;
    // replaying init would create another.
    ...(type === "autonomous" && inputs.startWith === "init" && workspace && { startWith: "execute" }),
  };
}
