import { listStoredPullRequests } from "@/lib/db/pr-watch";
import { listWorkspaceRepos } from "@/lib/workspace/git";
import { getCachedRepoPullRequest } from "@/lib/workspace/pr-cache";

/**
 * Each worktree's PR review threads from its last recorded read — no `gh`
 * call. `?refresh=1` reads the PRs over `gh` first, which records them.
 */
export async function GET(request: Request, { params }: { params: Promise<{ name: string }> }) {
  try {
    const name = decodeURIComponent((await params).name);
    if (name.includes("..") || name.includes("/") || name.includes("\\")) {
      return Response.json({ error: "Invalid workspace name" }, { status: 400 });
    }
    const repos = await listWorkspaceRepos(name);
    if (new URL(request.url).searchParams.get("refresh") !== null) {
      await Promise.all(repos.map((repo) => getCachedRepoPullRequest(name, repo, { force: true })));
    }
    const stored = new Map(listStoredPullRequests(name).map((s) => [s.repoName, s.pr.threads]));
    return Response.json({
      repos: repos.map((repo) => ({ repoName: repo.repoName, threads: stored.get(repo.repoName) ?? [] })),
    });
  } catch (err) {
    return Response.json({ error: String(err) }, { status: 500 });
  }
}
