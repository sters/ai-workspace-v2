import { globScan } from "@/lib/fs";
import path from "node:path";
import { getWorkspaceDir, getOperationConfig } from "@/lib/config";
import { getReadme } from "@/lib/workspace/reader";
import { parseReadmeMeta, parseFollowUpActions } from "@/lib/parsers/readme";
import {
  parseTodoItems,
  groupTodoItemsWithParents,
  batchTodoGroups,
  renderTodoGroupsAsMarkdown,
} from "@/lib/parsers/todo";
import { listWorkspaceRepos, commitWorkspaceSnapshot } from "@/lib/workspace";
import {
  buildExecutorPrompt,
  buildBatchedExecutorPrompt,
  buildResearchFindingsRepoPrompt,
  buildResearchFindingsCrossRepoPrompt,
  buildResearchIntegrationPrompt,
  buildResearchFollowUpPrompt,
} from "@/lib/templates";
import { AIW_MCP_SERVER } from "@/lib/claude/aiw-mcp";
import { writeGrants } from "@/lib/claude/read-only-tools";
import { writeReportTemplates, writeResearchTemplates } from "@/lib/workspace";
import { ensureSystemPrompt } from "@/lib/workspace/prompts";
import { readRepoGuidance } from "@/lib/workspace/repo-guidance";
import { readRepoLessons } from "@/lib/lessons";
import { awaitToolchainPrewarm } from "@/lib/workspace/toolchain-prewarm";
import { triggerWorkspaceSuggestion } from "@/lib/suggest-workspace";
import { executePhaseBudgetMs } from "@/lib/pipeline/constants";
import { selectRepos } from "@/lib/workspace/select-repos";
import { STEP_TYPES } from "@/types/pipeline";
import type { PipelinePhase, PhaseFunctionContext } from "@/types/pipeline";
import type { WorkspaceRepo } from "@/types/workspace";

export async function buildExecutePipeline(input: {
  workspace: string;
  batchSize?: number;
  repository?: string;
  /** Narrows `repository`'s selection further to these worktrees — an autonomous cycle's unfinished set. */
  repositories?: readonly string[];
}): Promise<PipelinePhase[]> {
  const { workspace, repository } = input;
  const batchSize = input.batchSize ?? getOperationConfig("execute").batchSize;
  const readmeContent = (await getReadme(workspace)) ?? "";
  const meta = parseReadmeMeta(readmeContent);
  const allRepos = await listWorkspaceRepos(workspace);
  const repos = selectRepos(allRepos, { repository, repositories: input.repositories });
  const wsPath = path.join(getWorkspaceDir(), workspace);

  if (meta.taskType === "review") {
    return [];
  }

  const isResearch = meta.taskType === "research";

  if (isResearch) {
    // Idempotent: also covers workspaces created before these templates existed.
    await writeReportTemplates(wsPath);
    const reportDir = await writeResearchTemplates(wsPath);

    const repoInputs = repos.map((r) => ({
      repoPath: r.repoPath,
      repoName: r.repoName,
      worktreePath: r.worktreePath,
    }));

    return buildResearchPipeline({
      workspace,
      readmeContent,
      repos: repoInputs,
      wsPath,
      reportDir,
      sysPromptFiles: {
        findingsRepo: await ensureSystemPrompt(wsPath, "research-findings-repo"),
        findingsCrossRepo: await ensureSystemPrompt(wsPath, "research-findings-cross-repo"),
        integration: await ensureSystemPrompt(wsPath, "research-integration"),
      },
    });
  }

  const maxBatchesPerRepo = await estimateMaxBatches(repos, wsPath, batchSize);
  const timeoutMs = executePhaseBudgetMs(maxBatchesPerRepo, batchSize);

  return [
    {
      kind: "function",
      label: "Execute",
      timeoutMs,
      fn: async (ctx: PhaseFunctionContext) => {
        const result = await executeRepoLanes(ctx, {
          workspace,
          readmeContent,
          repos,
          wsPath,
          batchSize,
        });
        if (result) {
          triggerWorkspaceSuggestion(workspace, ctx.operationId, "execute");
        }
        return result;
      },
    },
  ];
}

interface ResearchPipelineInput {
  workspace: string;
  readmeContent: string;
  repos: WorkspaceRepo[];
  wsPath: string;
  reportDir: string;
  sysPromptFiles: {
    findingsRepo: string;
    findingsCrossRepo: string;
    integration: string;
  };
}

function buildResearchPipeline(input: ResearchPipelineInput): PipelinePhase[] {
  const { workspace, readmeContent, repos, wsPath, reportDir, sysPromptFiles } = input;

  const findingsChildren = repos.map((repo) => ({
    label: `Findings: ${repo.repoName}`,
    prompt: buildResearchFindingsRepoPrompt({
      workspaceName: workspace,
      readmeContent,
      repo,
      workspacePath: wsPath,
      reportDir,
    }),
    stepType: STEP_TYPES.RESEARCH,
    appendSystemPromptFile: sysPromptFiles.findingsRepo,
  }));
  if (repos.length > 1) {
    findingsChildren.push({
      label: "Findings: Cross-Repository",
      prompt: buildResearchFindingsCrossRepoPrompt({
        workspaceName: workspace,
        readmeContent,
        repos,
        workspacePath: wsPath,
        reportDir,
      }),
      stepType: STEP_TYPES.RESEARCH,
      appendSystemPromptFile: sysPromptFiles.findingsCrossRepo,
    });
  }
  const findingsPhase: PipelinePhase = {
    kind: "group",
    children: findingsChildren,
  };

  const integrationPhase: PipelinePhase = {
    kind: "function",
    label: "Integration",
    fn: async (ctx: PhaseFunctionContext) => {
      const glob = new Bun.Glob("*.md");
      const mdFiles = (await globScan(glob, reportDir)).sort();
      const allFiles = await Promise.all(
        mdFiles.map(async (f) => ({
          name: f,
          content: await Bun.file(path.join(reportDir, f)).text().catch(() => ""),
        })),
      );

      const prompt = buildResearchIntegrationPrompt({
        workspaceName: workspace,
        readmeContent,
        workspacePath: wsPath,
        reportDir,
        allFiles,
      });

      return ctx.runChild("Integration", prompt, {
        addDirs: [wsPath],
        stepType: STEP_TYPES.RESEARCH,
        appendSystemPromptFile: sysPromptFiles.integration,
      });
    },
  };

  const followUpPhase: PipelinePhase = {
    kind: "function",
    label: "Follow-up Actions",
    // The actions reach outside the workspace (e.g. post a message); a retry would repeat them.
    maxRetries: 0,
    fn: async (ctx: PhaseFunctionContext) => {
      // Integration rewrites the README, so read it as it stands now.
      const readme = (await getReadme(workspace)) ?? "";
      const followUpActions = parseFollowUpActions(readme);
      if (!followUpActions) {
        ctx.emitStatus("No follow-up actions in the README; skipping");
        return true;
      }
      return ctx.runChild(
        "Follow-up Actions",
        buildResearchFollowUpPrompt({ workspaceName: workspace, readmeContent: readme, workspacePath: wsPath, reportDir, followUpActions }),
        {
          addDirs: [wsPath],
          allowedTools: [...writeGrants([wsPath]), AIW_MCP_SERVER],
          aiwMcp: true,
          stepType: STEP_TYPES.RESEARCH,
        },
      );
    },
  };

  return [findingsPhase, integrationPhase, followUpPhase];
}

async function estimateMaxBatches(
  repos: WorkspaceRepo[],
  wsPath: string,
  batchSize: number,
): Promise<number> {
  let max = 1;
  for (const repo of repos) {
    const todoFile = Bun.file(path.join(wsPath, `TODO-${repo.repoName}.md`));
    if (!(await todoFile.exists())) continue;
    const content = await todoFile.text();
    const items = parseTodoItems(content);
    const groups = groupTodoItemsWithParents(items);
    const batches = batchTodoGroups(groups, batchSize);
    if (batches.length > max) max = batches.length;
  }
  return max;
}

interface LaneInput {
  workspace: string;
  readmeContent: string;
  repos: WorkspaceRepo[];
  wsPath: string;
  batchSize: number;
}

async function executeRepoLanes(
  ctx: PhaseFunctionContext,
  input: LaneInput,
): Promise<boolean> {
  const { workspace, readmeContent, repos, wsPath, batchSize } = input;

  await reportToolchainPrewarm(ctx, workspace, repos);

  const results = await Promise.all(
    repos.map((repo) =>
      executeRepoLane(ctx, {
        workspace,
        readmeContent,
        repo,
        wsPath,
        batchSize,
      }),
    ),
  );

  return results.every(Boolean);
}

/**
 * Wait for the toolchain prep the init pipeline started during planning, and say
 * what it did. Reported rather than enforced: the executor resolves its own
 * environment anyway, so a failed prep costs it the time this was meant to save
 * but never blocks the cycle. Empty for a standalone `execute` run, which had no
 * discovery phase ahead of it to start one.
 */
async function reportToolchainPrewarm(
  ctx: PhaseFunctionContext,
  workspace: string,
  repos: WorkspaceRepo[],
): Promise<void> {
  const results = await awaitToolchainPrewarm(
    workspace,
    repos.map((r) => r.repoName),
  );
  for (const result of results) {
    const totalMs = result.steps.reduce((sum, s) => sum + s.durationMs, 0);
    if (result.ok) {
      ctx.emitStatus(
        `[${result.repoName}] Toolchain prepared during planning (${result.steps.length} command(s), ${Math.round(totalMs / 1000)}s)`,
      );
      continue;
    }
    const failed = result.steps[result.steps.length - 1];
    ctx.emitStatus(
      `[${result.repoName}] Toolchain prep failed at \`${failed?.command ?? "?"}\`` +
        ` (exit ${failed?.exitCode ?? "n/a"}) — the executor will resolve the toolchain itself`,
    );
  }
}

interface SingleLaneInput {
  workspace: string;
  readmeContent: string;
  repo: WorkspaceRepo;
  wsPath: string;
  batchSize: number;
}

async function executeRepoLane(
  ctx: PhaseFunctionContext,
  input: SingleLaneInput,
): Promise<boolean> {
  const { workspace, readmeContent, repo, wsPath, batchSize } = input;

  const todoFileName = `TODO-${repo.repoName}.md`;
  const todoFilePath = path.join(wsPath, todoFileName);
  const todoFile = Bun.file(todoFilePath);
  const todoContent = (await todoFile.exists()) ? await todoFile.text() : "";

  const items = parseTodoItems(todoContent);
  const groups = groupTodoItemsWithParents(items);
  const batches = batchTodoGroups(groups, batchSize);

  if (batches.length === 0) {
    ctx.emitStatus(
      `[${repo.repoName}] No actionable TODO items — skipping execute`,
    );
    return true;
  }

  // Fits in one batch (batchSize or fewer actionable top-level items) → single
  // call over the whole TODO file, with no per-batch focus instruction and no
  // re-read between batches to resume from.
  const repoGuidance = (await readRepoGuidance(wsPath, repo.repoName))?.implementation;
  const repoLessons = await readRepoLessons(repo, "implementation");

  if (batches.length === 1) {
    ctx.emitStatus(`[${repo.repoName}] Executing (no batching needed)`);
    const prompt = buildExecutorPrompt({
      workspaceName: workspace,
      repoPath: repo.repoPath,
      repoName: repo.repoName,
      readmeContent,
      todoContent,
      worktreePath: repo.worktreePath,
      workspacePath: wsPath,
      repoGuidance,
      repoLessons,
    });
    return ctx.runChild(repo.repoName, prompt, {
      addDirs: [wsPath, repo.worktreePath],
      stepType: STEP_TYPES.EXECUTE,
      appendSystemPromptFile: await ensureSystemPrompt(wsPath, "executor"),
    });
  }

  const totalBatches = batches.length;

  for (let i = 0; i < totalBatches; i++) {
    // Re-read TODO file before each batch (it may have been updated)
    const currentTodoFile = Bun.file(todoFilePath);
    const currentTodoContent = (await currentTodoFile.exists())
      ? await currentTodoFile.text()
      : "";

    const currentItems = parseTodoItems(currentTodoContent);
    const currentGroups = groupTodoItemsWithParents(currentItems);
    const remainingBatches = batchTodoGroups(currentGroups, batchSize);

    if (remainingBatches.length === 0) {
      ctx.emitStatus(
        `[${repo.repoName}] All items completed after batch ${i}/${totalBatches}`,
      );
      break;
    }

    const currentBatch = remainingBatches[0];
    const batchContent = renderTodoGroupsAsMarkdown(currentBatch);
    const completedItems = currentGroups.filter((g) => g.parent.status === "completed");
    const completedSummary =
      completedItems.length > 0
        ? completedItems.map((g) => `- [x] ${g.parent.text}`).join("\n")
        : undefined;

    ctx.emitStatus(
      `[${repo.repoName}] Executing batch ${i + 1}/${totalBatches}`,
    );

    const prompt = buildBatchedExecutorPrompt({
      workspaceName: workspace,
      repoPath: repo.repoPath,
      repoName: repo.repoName,
      readmeContent,
      todoContent: currentTodoContent,
      worktreePath: repo.worktreePath,
      workspacePath: wsPath,
      repoGuidance,
      repoLessons,
      batchIndex: i,
      totalBatches,
      batchTodoContent: batchContent,
      completedSummary,
    });

    const success = await ctx.runChild(
      `${repo.repoName} [batch ${i + 1}/${totalBatches}]`,
      prompt,
      { addDirs: [wsPath, repo.worktreePath], stepType: STEP_TYPES.EXECUTE, appendSystemPromptFile: await ensureSystemPrompt(wsPath, "executor") },
    );

    if (!success) {
      ctx.emitStatus(
        `[${repo.repoName}] Batch ${i + 1}/${totalBatches} failed`,
      );
      return false;
    }

    await commitWorkspaceSnapshot(
      workspace,
      `Batch ${i + 1}/${totalBatches} completed for ${repo.repoName}`,
    );
  }

  return true;
}
