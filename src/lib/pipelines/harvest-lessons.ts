/**
 * `harvest-lessons` — distill one workspace's outcome into candidate lessons
 * for each of its repositories, then fold the lessons of those repositories
 * that say one practice into one. Started on archive, or by hand. It never
 * changes a worktree; a candidate is approved only by recurring across
 * workspaces (`applyDistilledLessons`), the rest wait in Repo Lessons.
 */

import { applyDistilledLessons, listLessons, recordLessonFindings } from "@/lib/db/repo-lessons";
import { LESSON_SECTION_CAP, consolidationMerges, lessonRepoKey, writeLessonsFile } from "@/lib/lessons";
import { gatherLessonMaterial, hasLessonSignal, type LessonMaterial } from "@/lib/lessons/material";
import {
  buildLessonConsolidatorPrompt,
  buildLessonDistillerPrompt,
  LESSON_DISTILLATION_SCHEMA,
} from "@/lib/templates/prompts/lesson-distiller";
import { getReadme } from "@/lib/workspace/reader";
import { listWorkspaceRepos } from "@/lib/workspace/git";
import { runtimeDistilledLessonsSchema } from "@/lib/runtime-schemas";
import { STEP_TYPES, type GroupChild, type PipelinePhase } from "@/types/pipeline";
import type { LessonSection } from "@/types/repo-lessons";

const README_EXCERPT_CHARS = 3000;

export function buildHarvestLessonsPipeline(workspace: string): PipelinePhase[] {
  return [
    {
      kind: "function",
      label: "Distill lessons",
      timeoutMs: 30 * 60 * 1000,
      maxRetries: 0,
      fn: async (ctx) => {
        const repos = await listWorkspaceRepos(workspace);
        if (repos.length === 0) {
          ctx.emitResult("No repositories in this workspace.");
          return true;
        }
        const readme = ((await getReadme(workspace)) ?? "").slice(0, README_EXCERPT_CHARS);

        const materials: LessonMaterial[] = [];
        for (const repo of repos) {
          ctx.emitStatus(`[${repo.repoName}] Gathering PR, commits and findings...`);
          const material = await gatherLessonMaterial(workspace, repo, await lessonRepoKey(repo));
          recordLessonFindings(material.repoKey, workspace, material.findings);
          if (hasLessonSignal(material)) materials.push(material);
        }
        if (materials.length === 0) {
          ctx.emitResult("Nothing to learn from: no review comments, follow-up commits, rejected PR or findings.");
          return true;
        }

        const lines: string[] = [];
        const children: GroupChild[] = materials.map((material) => {
          const lessons = listLessons({ repoKey: material.repoKey });
          const approved = lessons.filter((l) => l.status === "approved");
          const fullSections = (["implementation", "review"] as LessonSection[]).filter(
            (s) => approved.filter((l) => l.section === s).length >= LESSON_SECTION_CAP,
          );
          return {
            label: material.repoName,
            stepType: STEP_TYPES.DISTILL_LESSONS,
            skipAskUserQuestion: true,
            allowedTools: ["Read"],
            jsonSchema: LESSON_DISTILLATION_SCHEMA as unknown as Record<string, unknown>,
            prompt: buildLessonDistillerPrompt({
              workspaceName: workspace,
              readmeExcerpt: readme,
              material,
              approved,
              candidates: lessons.filter((l) => l.status === "candidate"),
              rejected: lessons.filter((l) => l.status === "rejected"),
              fullSections,
            }),
            onResultText: (text) => {
              let parsed;
              try {
                parsed = runtimeDistilledLessonsSchema.safeParse(JSON.parse(text));
              } catch {
                parsed = null;
              }
              if (!parsed?.success) {
                lines.push(`[${material.repoName}] unreadable output; nothing applied`);
                return;
              }
              const r = applyDistilledLessons(material.repoKey, workspace, parsed.data.lessons);
              lines.push(`[${material.repoName}] ${r.added} new candidate(s), ${r.reinforced} reinforced, ${r.challenged} challenged, ${r.dropped} dropped, ${r.approved} approved as recurring`);
            },
          };
        });

        ctx.emitStatus(`Distilling ${children.length} repositor${children.length === 1 ? "y" : "ies"}...`);
        const results = await ctx.runChildGroup(children);
        for (const material of materials) await writeLessonsFile(material.repoKey);
        ctx.emitResult(lines.join("\n") || "No output.");
        return results.every(Boolean);
      },
    },
    {
      kind: "function",
      label: "Consolidate lessons",
      timeoutMs: 20 * 60 * 1000,
      maxRetries: 0,
      fn: async (ctx) => {
        const repoKeys = new Map<string, string>();
        for (const repo of await listWorkspaceRepos(workspace)) {
          repoKeys.set(await lessonRepoKey(repo), repo.repoName);
        }
        const lines: string[] = [];
        const children: GroupChild[] = [];
        for (const [repoKey, repoName] of repoKeys) {
          const lessons = listLessons({ repoKey });
          const live = lessons.filter((l) => l.status === "approved" || l.status === "candidate");
          const comparable = (["implementation", "review"] as LessonSection[]).some(
            (section) => live.filter((l) => l.section === section).length >= 2,
          );
          if (!comparable) continue;
          children.push({
            label: repoName,
            stepType: STEP_TYPES.DISTILL_LESSONS,
            skipAskUserQuestion: true,
            allowedTools: ["Read"],
            jsonSchema: LESSON_DISTILLATION_SCHEMA as unknown as Record<string, unknown>,
            prompt: buildLessonConsolidatorPrompt({
              repoKey,
              approved: live.filter((l) => l.status === "approved"),
              candidates: live.filter((l) => l.status === "candidate"),
              rejected: lessons.filter((l) => l.status === "rejected"),
            }),
            onResultText: (text) => {
              let parsed;
              try {
                parsed = runtimeDistilledLessonsSchema.safeParse(JSON.parse(text));
              } catch {
                parsed = null;
              }
              if (!parsed?.success) {
                lines.push(`[${repoName}] unreadable output; nothing merged`);
                return;
              }
              const r = applyDistilledLessons(repoKey, workspace, consolidationMerges(live, parsed.data.lessons));
              lines.push(`[${repoName}] ${r.added} merged lesson(s), ${r.dropped} dropped, ${r.approved} approved as recurring`);
            },
          });
        }
        if (children.length === 0) {
          ctx.emitResult("No repository has two lessons in one section to compare.");
          return true;
        }
        ctx.emitStatus(`Consolidating lessons of ${children.length} repositor${children.length === 1 ? "y" : "ies"}...`);
        const results = await ctx.runChildGroup(children);
        for (const repoKey of repoKeys.keys()) await writeLessonsFile(repoKey);
        ctx.emitResult(lines.join("\n") || "No output.");
        return results.every(Boolean);
      },
    },
  ];
}
