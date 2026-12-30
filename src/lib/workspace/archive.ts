/**
 * Archiving a workspace, shared by the UI route and the MCP tool.
 *
 * An archived workspace is not watched, so archiving with open PRs requires the caller
 * to ask for them to be closed. They are closed, their branches deleted, and the close
 * recorded as aiw's own so lesson distillation does not read it as a rejection. Lessons
 * are then harvested from the result, skipping repositories an earlier archive already
 * harvested in the same state.
 *
 * A review or research workspace opens no PR of its own, so the PR on its branch
 * neither blocks archiving nor is closed.
 */

import path from "node:path";

import { archiveWorkspace } from "@/lib/db/archives";
import { closeWorkspaceInbox } from "@/lib/db/inbox";
import { getPrSnapshot, savePrObservation } from "@/lib/db/pr-watch";
import { startOperationPipeline } from "@/lib/pipeline";
import { buildHarvestLessonsPipeline } from "@/lib/pipelines/harvest-lessons";
import { observePr } from "@/lib/pr-watcher/observe";
import { readWorkspaceReadme } from "@/lib/parsers/readme";
import { getWorkspaceDir } from "@/lib/config";
import { execArgs } from "./helpers";
import { listWorkspacePullRequests } from "./pr-threads";
import { runGit } from "./git-exec";
import type { PullRequestProblem, WorkspacePullRequest } from "@/types/pull-request";

export interface OpenPullRequest {
  repoName: string;
  url: string;
  title: string;
}

export class OpenPullRequestsError extends Error {
  constructor(readonly pullRequests: OpenPullRequest[]) {
    super(`Workspace has ${pullRequests.length} open pull request(s); pass closeOpenPrs to close them and archive.`);
  }
}

const TASK_TYPES_WITHOUT_OWN_PRS = new Set(["review", "research"]);

export interface ArchiveDeps {
  taskType: (workspace: string) => Promise<string>;
  listPullRequests: (
    workspace: string,
  ) => Promise<{ pullRequests: WorkspacePullRequest[]; problems: PullRequestProblem[] }>;
  closePullRequest: (pr: WorkspacePullRequest) => Promise<void>;
  deleteBranch: (pr: WorkspacePullRequest) => Promise<void>;
  startHarvest: (workspace: string) => string;
}

const defaultDeps: ArchiveDeps = {
  taskType: async (workspace) =>
    (await readWorkspaceReadme(path.join(getWorkspaceDir(), workspace)).catch(() => null))?.meta.taskType ?? "",
  listPullRequests: listWorkspacePullRequests,
  closePullRequest: async (pr) => {
    await execArgs(["gh", "pr", "close", pr.url], { cwd: pr.worktreePath });
  },
  deleteBranch: async (pr) => {
    const res = await runGit(["push", "origin", "--delete", pr.headRefName], pr.worktreePath);
    if (!res.ok) throw new Error(res.out);
  },
  startHarvest: (workspace) =>
    startOperationPipeline(
      "harvest-lessons",
      workspace,
      buildHarvestLessonsPipeline(workspace, { skipUnchanged: true }),
    ).id,
};

export interface ArchiveResult {
  closed: string[];
  warnings: string[];
  /** The harvest operation's id, or why none started. */
  harvest: { operationId: string } | { error: string };
}

function recordClosedByArchive(workspace: string, pr: WorkspacePullRequest): void {
  const now = new Date().toISOString();
  const { snapshot, events } = observePr(getPrSnapshot(workspace, pr.repoName), pr, workspace, now);
  savePrObservation({ ...snapshot, state: "CLOSED" }, [
    ...events,
    {
      workspace,
      repoName: pr.repoName,
      prUrl: pr.url,
      kind: "closed-by-archive",
      author: null,
      body: "Closed by aiw when the workspace was archived",
      url: pr.url,
      occurredAt: now,
    },
  ]);
}

export async function archiveWorkspaceWithPrs(
  workspace: string,
  opts: { closeOpenPrs?: boolean },
  deps: ArchiveDeps = defaultDeps,
): Promise<ArchiveResult> {
  const { pullRequests, problems } = TASK_TYPES_WITHOUT_OWN_PRS.has(await deps.taskType(workspace))
    ? { pullRequests: [], problems: [] }
    : await deps.listPullRequests(workspace);
  const open = pullRequests.filter((pr) => pr.state === "OPEN");
  if (open.length > 0 && !opts.closeOpenPrs) {
    throw new OpenPullRequestsError(open.map((pr) => ({ repoName: pr.repoName, url: pr.url, title: pr.title })));
  }

  const closed: string[] = [];
  // Archiving goes ahead, since a repository without a readable remote could
  // otherwise never be archived, but an open PR there is not one we can see.
  const warnings = problems
    .filter((p) => !pullRequests.some((pr) => pr.repoName === p.repoName) && !/no pull requests found/i.test(p.reason))
    .map((p) => `${p.repoName}: could not check for an open pull request: ${p.reason}`);
  for (const pr of open) {
    // A close that fails leaves the workspace unarchived, so the PR stays watched.
    await deps.closePullRequest(pr);
    recordClosedByArchive(workspace, pr);
    closed.push(pr.url);
    try {
      await deps.deleteBranch(pr);
    } catch (err) {
      warnings.push(
        `${pr.repoName}: could not delete branch ${pr.headRefName}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  archiveWorkspace(workspace);
  closeWorkspaceInbox(workspace);

  let harvest: ArchiveResult["harvest"];
  try {
    harvest = { operationId: deps.startHarvest(workspace) };
  } catch (err) {
    harvest = { error: err instanceof Error ? err.message : String(err) };
  }
  return { closed, warnings, harvest };
}
