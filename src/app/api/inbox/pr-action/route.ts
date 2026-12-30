import path from "node:path";
import { POST as startAutonomous } from "@/app/api/operations/autonomous/route";
import { POST as startCheck } from "@/app/api/operations/check-pr-triage/route";
import { POST as startValidate } from "@/app/api/operations/validate-pr-comments/route";
import { getWorkspaceDir } from "@/lib/config";
import { dismissInboxCiReasons, getInboxItem, markInboxEntriesInProgress } from "@/lib/db/inbox";
import { findRunningOpsByWorkspace } from "@/lib/pipeline/store";
import { pickTriageTargets, toTriageThread } from "@/lib/pr-triage";
import { openTriageComments } from "@/lib/pr-watcher/suggestions";
import { inboxPrActionSchema } from "@/lib/schemas";
import { buildTriagePrCommentsInstruction } from "@/lib/templates/prompts/triage-pr-comments";
import { parseBody } from "@/lib/validate";
import { fetchPrCheckFailureLogs } from "@/lib/workspace/pr-check-logs";
import { readPrValidations } from "@/lib/workspace/pr-validations";
import { listWorkspacePullRequests } from "@/lib/workspace/pr-threads";

function post(handler: (request: Request) => Promise<Response>, body: unknown): Promise<Response> {
  return handler(new Request("http://localhost/", { method: "POST", body: JSON.stringify(body) }));
}

/**
 * The PR item's open comments, acted on from the inbox as the Pull Requests tab
 * does: `check` asks the triage judge whether they still need anything,
 * `validate` judges each against the code, and `triage` starts one autonomous
 * run on them and the failing CI, putting those comments in progress. Refused
 * while an operation runs on the workspace, since each reads its worktrees.
 */
export async function POST(request: Request) {
  const parsed = parseBody(inboxPrActionSchema, await request.json().catch(() => ({})));
  if (!parsed.success) return parsed.response;
  const { itemId, action } = parsed.data;
  const item = getInboxItem(itemId);
  const workspace = item?.source === "pr" ? item.workspace : null;
  if (!item || !workspace) return Response.json({ error: "No such PR item" }, { status: 404 });
  if (findRunningOpsByWorkspace(workspace).length > 0) {
    return Response.json({ error: "An operation is running on this workspace" }, { status: 409 });
  }

  const commentUrls = openTriageComments(item.entries).map((e) => e.url!);
  if (action === "check") return post(startCheck, { workspace });
  if (action === "validate") {
    if (commentUrls.length === 0) return Response.json({ error: "No open comments to validate" }, { status: 409 });
    return post(startValidate, { workspace, commentUrls });
  }

  const { pullRequests } = await listWorkspacePullRequests(workspace);
  const targets = pickTriageTargets(pullRequests, {
    commentUrls,
    failingRepos: item.reasons.filter((r) => r.kind === "ci-failing").map((r) => r.repoName),
  });
  if (targets.threads.length === 0 && targets.checks.length === 0) {
    return Response.json({ error: "Nothing open on the pull requests to triage" }, { status: 409 });
  }

  const logs = targets.checks.length
    ? await fetchPrCheckFailureLogs({
        workspace,
        checks: targets.checks.map(({ pr, check }) => ({ repoName: pr.repoName, name: check.name, url: check.url })),
      })
    : [];
  const { validations } = await readPrValidations(path.join(getWorkspaceDir(), workspace));
  const repos = new Set([...targets.threads, ...targets.checks].map((t) => t.pr.repoName));

  const res = await post(startAutonomous, {
    workspace,
    startWith: "update-todo",
    instruction: buildTriagePrCommentsInstruction({
      threads: targets.threads.map(({ pr, thread }) => toTriageThread(pr, thread)),
      ciFailures: logs.map((log, i) => ({ ...log, prUrl: targets.checks[i].pr.url })),
      validations,
    }),
    interactionLevel: "low",
    ...(repos.size === 1 && { repo: [...repos][0] }),
  });
  if (!res.ok) return res;
  const operation = (await res.json()) as { id: string };
  markInboxEntriesInProgress(
    item.id,
    targets.threads.flatMap(({ thread }) => thread.comments.map((c) => c.url)),
    operation.id,
  );
  if (targets.checks.length > 0) {
    const repoNames = [...new Set(targets.checks.map(({ pr }) => pr.repoName))];
    dismissInboxCiReasons(item.id, repoNames);
  }
  return Response.json(operation);
}
