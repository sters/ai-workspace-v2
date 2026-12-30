import path from "node:path";
import type { AcceptanceCriterion, WorkspaceMeta } from "@/types/workspace";

export interface RepoConstraint {
  label: string;
  command: string;
  /** Run instead of a scoped `command` when its scope cannot be resolved (`constraint-scope.ts`). */
  fullCommand?: string;
}

export interface RepoConstraints {
  repoName: string;
  constraints: RepoConstraint[];
}

/**
 * Read README.md from a workspace path and parse its metadata.
 * Returns both the raw content and the parsed meta.
 */
export async function readWorkspaceReadme(wsPath: string): Promise<{ content: string; meta: WorkspaceMeta }> {
  const content = await Bun.file(path.join(wsPath, "README.md")).text();
  return { content, meta: parseReadmeMeta(content) };
}

/**
 * Convert `github.com/org/repo:alias` into the worktree-directory form
 * `github.com/org/repo___alias` so it matches what `setupRepository`
 * persists and what `listWorkspaceRepos` walks. Paths without `:` are
 * returned unchanged.
 */
export function normalizeRepoPath(raw: string): string {
  const colon = raw.indexOf(":");
  if (colon < 0) return raw;
  return `${raw.slice(0, colon)}___${raw.slice(colon + 1)}`;
}

/**
 * Inverse of `normalizeRepoPath` — rewrite the first `___` back to `:` so
 * the path can be passed to `setupRepository`, which parses `:alias`.
 */
export function denormalizeRepoPath(normalized: string): string {
  const idx = normalized.indexOf("___");
  if (idx < 0) return normalized;
  return `${normalized.slice(0, idx)}:${normalized.slice(idx + 3)}`;
}

export function parseReadmeMeta(content: string): WorkspaceMeta {
  const titleMatch = content.match(/^#\s+Task:\s+(.+)$/m);
  const taskTypeMatch = content.match(/\*\*Task Type\*\*:\s*(\S+)/);
  const ticketIdMatch = content.match(/\*\*Ticket ID\*\*:\s*(\S+)/);
  const dateMatch = content.match(/\*\*Date\*\*:\s*(\S+)/);

  const repositories: WorkspaceMeta["repositories"] = [];
  const repoPattern = /- \*\*([^*]+?)\*\*:\s*`([^`]+)`\s*\(base:\s*`([^`]+)`\)/g;
  let match;
  while ((match = repoPattern.exec(content)) !== null) {
    repositories.push({
      alias: match[1].trim(),
      path: normalizeRepoPath(match[2].trim()),
      baseBranch: match[3],
    });
  }

  return {
    title: titleMatch?.[1] ?? "Untitled",
    taskType: taskTypeMatch?.[1] ?? "unknown",
    ticketId: ticketIdMatch?.[1] ?? "",
    date: dateMatch?.[1] ?? "",
    repositories,
  };
}

/**
 * The `## <heading>` line of the contract. The request is kept verbatim above
 * the contract sections and may be a ticket with headings of the same name, so
 * the last one counts.
 */
export function findReadmeHeading(content: string, heading: string): RegExpExecArray | null {
  return [...content.matchAll(new RegExp(`^##[ \\t]+${heading}[ \\t]*$`, "gm"))].at(-1) ?? null;
}

/** The body of `## <heading>` up to the next `##` / `#` heading, or null when the README has no such section. */
function readmeSection(content: string, heading: string): string | null {
  const startMatch = findReadmeHeading(content, heading);
  if (!startMatch) return null;
  const startIdx = startMatch.index + startMatch[0].length;
  const endMatch = content.slice(startIdx).match(/\n## |\n# /);
  return endMatch ? content.slice(startIdx, startIdx + endMatch.index!) : content.slice(startIdx);
}

/**
 * A research workspace's `## Follow-up Actions`: what the request asks to be done once the research
 * is written (e.g. post the report somewhere). Empty when the section is absent or holds only comments.
 */
export function parseFollowUpActions(content: string): string {
  return (readmeSection(content, "Follow-up Actions") ?? "").replace(/<!--[\s\S]*?-->/g, "").trim();
}

/**
 * Extract the `## Acceptance Criteria` checklist. Each item is a checkbox
 * optionally tagged `(auto)` or `(manual)`; untagged items default to `auto`
 * (held to evidence) so a malformed README never silently lets work pass.
 */
export function parseAcceptanceCriteria(content: string): AcceptanceCriterion[] {
  const section = readmeSection(content, "Acceptance Criteria");
  if (section === null) return [];

  const itemPattern = /^\s*[-*]\s*\[([ xX~!])\]\s*(?:\((auto|manual)\)\s*)?(.*?)\s*$/gm;
  const results: AcceptanceCriterion[] = [];
  let match;
  while ((match = itemPattern.exec(section)) !== null) {
    const checked = match[1].toLowerCase() === "x";
    const kind = match[2] === "manual" ? "manual" : "auto";
    const text = match[3].trim();
    if (text) results.push({ text, kind, checked });
  }
  return results;
}

/** The checklist as agents are given it: one `- [ ] (auto|manual) text` line per criterion. */
export function renderAcceptanceCriteria(readmeContent: string): string {
  return parseAcceptanceCriteria(readmeContent)
    .map((c) => `- [${c.checked ? "x" : " "}] (${c.kind}) ${c.text}`)
    .join("\n");
}

/**
 * The `- <Label>: \`<command>\`` lines of one repository's constraint block,
 * each optionally followed by ` (full: \`<command>\`)`.
 */
export function parseConstraintLines(block: string): RepoConstraint[] {
  const constraintPattern = /^\s*-\s+(\w[^:`\n]*?):\s*`([^`]+)`(?:\s*\(full:\s*`([^`]+)`\))?/gm;
  const constraints: RepoConstraint[] = [];
  let match;
  while ((match = constraintPattern.exec(block)) !== null) {
    constraints.push({
      label: match[1].trim(),
      command: match[2],
      ...(match[3] ? { fullCommand: match[3] } : {}),
    });
  }
  return constraints;
}

export function parseConstraints(content: string): RepoConstraints[] {
  const section = readmeSection(content, "Repository Constraints");
  if (section === null) return [];

  const repoBlocks = section.split(/^### /m).slice(1); // skip text before first ###

  const results: RepoConstraints[] = [];

  for (const block of repoBlocks) {
    const repoName = block.split("\n")[0].trim();
    if (!repoName) continue;

    const constraints = parseConstraintLines(block);
    if (constraints.length > 0) {
      results.push({ repoName, constraints });
    }
  }

  return results;
}
