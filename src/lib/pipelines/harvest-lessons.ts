/**
 * `harvest-lessons` — distill one workspace's outcome into candidate lessons
 * for each of its repositories, then fold the lessons of those repositories
 * that say one practice into one. Started on archive, or by hand. It never
 * changes a worktree; a candidate is approved only by recurring across
 * workspaces (`applyDistilledLessons`), the rest wait in Repo Lessons.
 */

import {
  applyDistilledLessons,
  getHarvestedMaterialHash,
  listLessons,
  recordLessonFindings,
  saveHarvestedMaterialHash,
} from "@/lib/db/repo-lessons";
import { LESSON_SECTION_CAP, consolidationMerges, lessonRepoKey, writeLessonsFile } from "@/lib/lessons";
import { gatherLessonMaterial, hasLessonSignal, lessonMaterialHash, type LessonMaterial } from "@/lib/lessons/material";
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

/** `skipUnchanged` leaves out repositories whose material is what the last harvest already distilled. */
export function buildHarvestLessonsPipeline(
  workspace: string,
  opts: { skipUnchanged?: boolean } = {},
): PipelinePhase[] {
  /** Clone key → repository name, for the repositories whose distillation was applied in this run. */
  const distilled = new Map<string, string>();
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
        const lines: string[] = [];
        for (const repo of repos) {
          ctx.emitStatus(`[${repo.repoName}] Gathering PR, commits and findings...`);
          const material = await gatherLessonMaterial(workspace, repo, await lessonRepoKey(repo));
          recordLessonFindings(material.repoKey, workspace, material.findings);
          if (!hasLessonSignal(material)) continue;
          if (
            opts.skipUnchanged &&
            getHarvestedMaterialHash(workspace, repo.repoName) === lessonMaterialHash(material)
          ) {
            lines.push(`[${repo.repoName}] unchanged since the last harvest; skipped`);
            continue;
          }
          materials.push(material);
        }
        if (materials.length === 0 && lines.length > 0) {
          ctx.emitResult(lines.join("\n"));
          return true;
        }
        if (materials.length === 0) {
          ctx.emitResult("Nothing to learn from: no review comments, follow-up commits, rejected PR or findings.");
          return true;
        }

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
              saveHarvestedMaterialHash(workspace, material.repoName, lessonMaterialHash(material));
              distilled.set(material.repoKey, material.repoName);
              lines.push(
                `[${material.repoName}] ${r.added} new candidate(s), ${r.reinforced} reinforced, ${r.challenged} challenged, ${r.dropped} dropped, ${r.approved} approved as recurring`,
              );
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
        const lines: string[] = [];
        const children: GroupChild[] = [];
        for (const [repoKey, repoName] of distilled) {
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
              lines.push(
                `[${repoName}] ${r.added} merged lesson(s), ${r.dropped} dropped, ${r.approved} approved as recurring`,
              );
            },
          });
        }
        if (children.length === 0) {
          ctx.emitResult("No repository distilled in this run has two lessons in one section to compare.");
          return true;
        }
        ctx.emitStatus(
          `Consolidating lessons of ${children.length} repositor${children.length === 1 ? "y" : "ies"}...`,
        );
        const results = await ctx.runChildGroup(children);
        for (const repoKey of distilled.keys()) await writeLessonsFile(repoKey);
        ctx.emitResult(lines.join("\n") || "No output.");
        return results.every(Boolean);
      },
    },
  ];
}
