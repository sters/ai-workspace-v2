/** The heading the picked repositories are listed under. */
export const SELECTED_REPOS_HEADING = "## Selected Repos";

/**
 * The description an init run is started with: what the user typed, plus the
 * repositories they ticked. The picks travel *inside the text* because
 * `init-readme` decides the workspace's repositories by extracting
 * `github.com/org/repo` paths from the description and from nothing else — a
 * separate field would reach no phase.
 *
 * A repository list is not a request, so a blank description stays blank: that
 * is what keeps the start buttons — which gate on a non-empty description —
 * disabled on ticks alone.
 */
export function withSelectedRepositories(description: string, repositories: string[]): string {
  const typed = description.trim();
  if (!typed || repositories.length === 0) return typed;

  const list = repositories.map((repo) => `- ${repo}`).join("\n");
  return `${typed}\n\n${SELECTED_REPOS_HEADING}\n${list}`;
}

/**
 * The description an init run is started with when it implements part of a
 * research workspace's results. The request stays first, so it is what
 * `init-readme` reads as the task; the summary follows in the text because the
 * request usually refers into it ("finding 1") and init reads nothing but the
 * description. The README's Initial Request keeps it all, so the planner sees
 * the summary too, and the path lets it open the per-repository reports.
 */
export function withResearchContext(
  request: string,
  source: { workspace: string; summary: string },
): string {
  const typed = request.trim();
  if (!typed) return typed;

  return `${typed}

## Source Research

The request above is the task: implement what it picks out of these research results, not more research. The summary below comes from the research workspace \`${source.workspace}\`; its per-repository reports are in \`../${source.workspace}/artifacts/research/\` from this workspace's directory.

${source.summary.trim()}`;
}
