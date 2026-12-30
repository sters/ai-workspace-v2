/**
 * Workspace directory and branch naming.
 *
 * No node imports: the quick-create form previews these names in the browser. A
 * name with nothing ASCII in it becomes `sanitizeSlug`'s `workspace` fallback.
 */

/**
 * Convert any input string to a filesystem-safe ASCII slug.
 * - Replaces non-ASCII characters, spaces, and special chars with hyphens
 * - Collapses multiple hyphens
 * - Trims hyphens from start/end
 * - Lowercases everything
 * - Truncates to maxLength (default 50)
 * - Falls back to "workspace" if result is empty (e.g., pure non-ASCII input)
 */
export function sanitizeSlug(input: string, maxLength = 50): string {
  let slug = input
    .toLowerCase()
    .replace(/[^a-z0-9-]/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-+|-+$/g, "");

  if (slug.length > maxLength) {
    slug = slug.slice(0, maxLength).replace(/-+$/, "");
  }

  return slug || "workspace";
}

/**
 * Cap on a name derived from the note. It becomes the README's `# Task:`
 * heading, the same 70 characters `init-readme` is held to.
 */
export const DERIVED_NAME_MAX_CHARS = 70;

/**
 * The name a quick create ends up with: what the caller typed, or the note's first
 * line. Only the derived name is capped in length. Returns `""` when neither was
 * given; the caller refuses that.
 */
export function quickWorkspaceName(name: string, note: string): string {
  const typed = name.trim();
  if (typed) return typed;

  const firstLine = note
    .split("\n")
    .map((line) => line.trim())
    .find(Boolean);
  if (!firstLine) return "";

  return firstLine.replace(/\s+/g, " ").slice(0, DERIVED_NAME_MAX_CHARS);
}

/** The `YYYYMMDD` stamp both workspace directories and branches carry. */
export function dateStamp(date: Date): string {
  return date.toISOString().slice(0, 10).replace(/-/g, "");
}

/**
 * The workspace directory name, before any collision suffix. A ticket id
 * already present in the name is stripped from the slug rather than repeated,
 * since it becomes its own segment.
 */
export function workspaceDirName(input: {
  taskType: string;
  /** Raw name or task description — slugged here. */
  name: string;
  ticketId?: string;
  dateStamp: string;
}): string {
  let slug = sanitizeSlug(input.name);
  // One path segment, whatever the tracker writes: GitHub's is `org/repo#123`.
  const ticketId = input.ticketId?.replace(/[^A-Za-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "");

  if (ticketId) {
    const tLower = ticketId.toLowerCase();
    slug = slug
      .replace(new RegExp(`^${tLower}-`), "")
      .replace(new RegExp(`-${tLower}-`, "g"), "-")
      .replace(new RegExp(`-${tLower}$`), "");
    if (slug === tLower) slug = "";
    slug = slug.replace(/^-+|-+$/g, "");
    if (!slug) slug = "workspace";
    return `${input.taskType}-${ticketId}-${slug}-${input.dateStamp}`;
  }

  return `${input.taskType}-${slug}-${input.dateStamp}`;
}

/**
 * The branch name for a repository's worktree, derived from the workspace name
 * — which is the only input every caller has in common, so the workspace name
 * is re-parsed here rather than the naming inputs being threaded through.
 * `fallbackDateStamp` is used when the name carries no date suffix.
 */
export function deriveBranchName(workspaceName: string, repoAlias: string, fallbackDateStamp: string): string {
  const parts = workspaceName.split("-");
  const taskType = parts[0];
  const date = workspaceName.match(/(\d{8})$/)?.[1] ?? fallbackDateStamp;

  let ticketId = "";
  let description: string;
  if (parts.length > 1 && /^[A-Z]+[-]?\d+$/i.test(parts[1])) {
    ticketId = parts[1];
    description = workspaceName
      .replace(new RegExp(`^${taskType}-${ticketId}-`), "")
      .replace(new RegExp(`-${date}$`), "");
  } else {
    description = workspaceName.replace(new RegExp(`^${taskType}-`), "").replace(new RegExp(`-${date}$`), "");
  }

  if (ticketId) {
    return repoAlias ? `${taskType}/${ticketId}-${description}-${repoAlias}` : `${taskType}/${ticketId}-${description}`;
  }
  return repoAlias ? `${taskType}/${description}-${repoAlias}` : `${taskType}/${description}-${date}`;
}
