import { randomUUID } from "node:crypto";
import { getDb } from "./connection";
import type { DistilledLesson, LessonEvidence, LessonSection, LessonStatus, RepoLesson } from "@/types/repo-lessons";

interface LessonRow {
  id: string;
  repo_key: string;
  section: string;
  text: string;
  status: string;
  evidence_json: string;
  challenges_json: string;
  replaces_json: string;
  source_workspace: string;
  created_at: string;
  updated_at: string;
}

function parseArray<T>(raw: string): T[] {
  try {
    const value: unknown = JSON.parse(raw);
    return Array.isArray(value) ? (value as T[]) : [];
  } catch {
    return [];
  }
}

function toLesson(row: LessonRow): RepoLesson {
  return {
    id: row.id,
    repoKey: row.repo_key,
    section: row.section as LessonSection,
    text: row.text,
    status: row.status as LessonStatus,
    evidence: parseArray<LessonEvidence>(row.evidence_json),
    challenges: parseArray<LessonEvidence>(row.challenges_json),
    replaces: parseArray<string>(row.replaces_json),
    sourceWorkspace: row.source_workspace,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

const NOW = "strftime('%Y-%m-%dT%H:%M:%fZ', 'now')";

export function insertLesson(input: {
  repoKey: string;
  section: LessonSection;
  text: string;
  sourceWorkspace: string;
  evidence: LessonEvidence[];
  replaces?: string[];
}): string {
  const id = randomUUID();
  getDb()
    .query(
      `INSERT INTO repo_lessons (id, repo_key, section, text, status, evidence_json, replaces_json, source_workspace)
       VALUES (?, ?, ?, ?, 'candidate', ?, ?, ?)`,
    )
    .run(
      id,
      input.repoKey,
      input.section,
      input.text,
      JSON.stringify(input.evidence),
      JSON.stringify(input.replaces ?? []),
      input.sourceWorkspace,
    );
  return id;
}

export function getLesson(id: string): RepoLesson | null {
  const row = getDb().query("SELECT * FROM repo_lessons WHERE id = ?").get(id) as LessonRow | null;
  return row ? toLesson(row) : null;
}

export function listLessons(filter: { repoKey?: string; status?: LessonStatus } = {}): RepoLesson[] {
  const rows = getDb()
    .query(
      `SELECT * FROM repo_lessons
       WHERE ($repoKey IS NULL OR repo_key = $repoKey) AND ($status IS NULL OR status = $status)
       ORDER BY repo_key, section, created_at`,
    )
    .all({ $repoKey: filter.repoKey ?? null, $status: filter.status ?? null }) as LessonRow[];
  return rows.map(toLesson);
}

/** Lessons waiting for a person: candidates, and approved lessons something has challenged. */
export function countLessonsAwaitingReview(): { candidates: number; disputed: number } {
  return getDb()
    .query(
      `SELECT COUNT(*) FILTER (WHERE status = 'candidate') AS candidates,
              COUNT(*) FILTER (WHERE status = 'approved' AND challenges_json != '[]') AS disputed
       FROM repo_lessons`,
    )
    .get() as { candidates: number; disputed: number };
}

/** Approving a merge supersedes the lessons it replaces, in the same transaction. */
export function setLessonStatus(id: string, status: LessonStatus): RepoLesson | null {
  const db = getDb();
  db.transaction(() => {
    db.query(`UPDATE repo_lessons SET status = ?, updated_at = ${NOW} WHERE id = ?`).run(status, id);
    const lesson = getLesson(id);
    if (status !== "approved" || !lesson) return;
    for (const replaced of lesson.replaces) {
      db.query(
        `UPDATE repo_lessons SET status = 'superseded', updated_at = ${NOW} WHERE id = ? AND repo_key = ? AND status = 'approved'`,
      ).run(replaced, lesson.repoKey);
    }
  })();
  return getLesson(id);
}

/** Rewriting a lesson answers its challenges, so they are cleared with it. */
export function updateLessonText(id: string, text: string): RepoLesson | null {
  getDb()
    .query(`UPDATE repo_lessons SET text = ?, challenges_json = '[]', updated_at = ${NOW} WHERE id = ?`)
    .run(text, id);
  return getLesson(id);
}

export function dismissLessonChallenges(id: string): RepoLesson | null {
  getDb().query(`UPDATE repo_lessons SET challenges_json = '[]', updated_at = ${NOW} WHERE id = ?`).run(id);
  return getLesson(id);
}

function addEvidence(lesson: RepoLesson, evidence: LessonEvidence[]): void {
  getDb()
    .query(`UPDATE repo_lessons SET evidence_json = ?, updated_at = ${NOW} WHERE id = ?`)
    .run(JSON.stringify([...lesson.evidence, ...evidence]), lesson.id);
}

function addChallenges(lesson: RepoLesson, challenges: LessonEvidence[]): void {
  getDb()
    .query(`UPDATE repo_lessons SET challenges_json = ?, updated_at = ${NOW} WHERE id = ?`)
    .run(JSON.stringify([...lesson.challenges, ...challenges]), lesson.id);
}

/** Lowercase letters and digits only, so punctuation and case drift still match. */
function wordingKey(text: string): string {
  return text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
}

/** A candidate that this many distinct workspaces have produced evidence for is approved without a person. */
const AUTO_APPROVE_WORKSPACES = 2;

/**
 * Apply one distillation of one repository. The model's dedup judgement is
 * enforced here rather than trusted: a rejected lesson never comes back, by id
 * or by wording, and a "new" lesson worded like a live one is folded into it.
 * Candidates that have recurred across workspaces are then approved.
 */
export function applyDistilledLessons(
  repoKey: string,
  workspace: string,
  distilled: DistilledLesson[],
): { added: number; reinforced: number; challenged: number; dropped: number; approved: number } {
  const result = { added: 0, reinforced: 0, challenged: 0, dropped: 0, approved: 0 };
  const db = getDb();
  db.transaction(() => {
    for (const d of distilled) {
      const existing = listLessons({ repoKey });
      const byId = new Map(existing.map((l) => [l.id, l]));
      const evidence = d.evidence.map((e) => ({ workspace, ...e }));
      const live = (l: RepoLesson | undefined) => l && (l.status === "approved" || l.status === "candidate");

      if (d.action === "challenge") {
        const target = byId.get(d.targetIds[0] ?? "");
        if (target?.status !== "approved" || evidence.length === 0) {
          result.dropped++;
          continue;
        }
        addChallenges(target, evidence);
        result.challenged++;
        continue;
      }

      if (d.action === "reinforce") {
        const target = byId.get(d.targetIds[0] ?? "");
        if (!live(target)) {
          result.dropped++;
          continue;
        }
        addEvidence(target!, evidence);
        result.reinforced++;
        continue;
      }

      const key = wordingKey(d.text);
      if (!key) {
        result.dropped++;
        continue;
      }
      const sameWording = existing.filter((l) => wordingKey(l.text) === key);
      if (sameWording.some((l) => l.status === "rejected")) {
        result.dropped++;
        continue;
      }
      const targets = d.action === "merge" ? d.targetIds.map((id) => byId.get(id)) : [];
      const liveMatch = sameWording.find((l) => live(l) && !targets.includes(l));
      if (liveMatch) {
        addEvidence(liveMatch, evidence);
        result.reinforced++;
        continue;
      }

      if (d.action === "merge" && (targets.length < 1 || !targets.every(live))) {
        result.dropped++;
        continue;
      }
      // No person has approved a candidate yet, so a merge replaces it now; approved targets wait for the merge's approval.
      const candidates = targets.filter((t) => t!.status === "candidate");
      for (const c of candidates) {
        db.query(`UPDATE repo_lessons SET status = 'superseded', updated_at = ${NOW} WHERE id = ?`).run(c!.id);
      }

      insertLesson({
        repoKey,
        section: d.section,
        text: d.text.trim(),
        sourceWorkspace: workspace,
        evidence: [...targets.flatMap((t) => t!.evidence), ...evidence],
        replaces: targets.filter((t) => t!.status === "approved").map((t) => t!.id),
      });
      result.added++;
    }

    for (const c of listLessons({ repoKey, status: "candidate" })) {
      if (new Set(c.evidence.map((e) => e.workspace)).size < AUTO_APPROVE_WORKSPACES) continue;
      setLessonStatus(c.id, "approved");
      result.approved++;
    }
  })();
  return result;
}

export interface LessonFinding {
  workspace: string;
  summary: string;
  kind: string;
}

/** Record a workspace's review findings for one repository, so later workspaces can see what recurs. */
export function recordLessonFindings(
  repoKey: string,
  workspace: string,
  findings: { summary: string; kind: string }[],
): void {
  const db = getDb();
  const insert = db.query(
    "INSERT OR IGNORE INTO lesson_findings (repo_key, workspace, summary, kind) VALUES (?, ?, ?, ?)",
  );
  db.transaction(() => {
    for (const f of findings) insert.run(repoKey, workspace, f.summary, f.kind);
  })();
}

export function listPriorLessonFindings(repoKey: string, excludeWorkspace: string, limit: number): LessonFinding[] {
  return getDb()
    .query(
      `SELECT workspace, summary, kind FROM lesson_findings
       WHERE repo_key = ? AND workspace != ? ORDER BY rowid DESC LIMIT ?`,
    )
    .all(repoKey, excludeWorkspace, limit) as LessonFinding[];
}

/** The hash of the material last distilled for one repository of a workspace. */
export function getHarvestedMaterialHash(workspace: string, repoName: string): string | null {
  const row = getDb()
    .query("SELECT material_hash FROM lesson_harvests WHERE workspace = ? AND repo_name = ?")
    .get(workspace, repoName) as { material_hash: string } | null;
  return row?.material_hash ?? null;
}

export function saveHarvestedMaterialHash(workspace: string, repoName: string, hash: string): void {
  getDb()
    .query("INSERT OR REPLACE INTO lesson_harvests (workspace, repo_name, material_hash) VALUES (?, ?, ?)")
    .run(workspace, repoName, hash);
}
