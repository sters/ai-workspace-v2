import { workspacePrThreads } from "@/lib/pr-watcher";
import { getCachedRepoPullRequest } from "@/lib/workspace/pr-cache";

/**
 * Each worktree's PR review threads as the PR watcher last recorded them —
 * no `gh` call. `?refresh=1` reads the PRs first (past the PR tab's cache,
 * which it refills) and records what changed, as a watcher pass would.
 */
export async function GET(request: Request, { params }: { params: Promise<{ name: string }> }) {
  try {
    const name = decodeURIComponent((await params).name);
    if (name.includes("..") || name.includes("/") || name.includes("\\")) {
      return Response.json({ error: "Invalid workspace name" }, { status: 400 });
    }
    const refresh = new URL(request.url).searchParams.get("refresh") !== null;
    const repos = await workspacePrThreads(name, {
      refresh,
      read: (repo) => getCachedRepoPullRequest(name, repo, { force: true }),
    });
    return Response.json({ repos });
  } catch (err) {
    return Response.json({ error: String(err) }, { status: 500 });
  }
}
