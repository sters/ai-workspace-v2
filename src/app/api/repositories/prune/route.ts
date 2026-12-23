import { repositoryPruneSchema } from "@/lib/schemas";
import { parseBody } from "@/lib/validate";
import {
  listRepositoryPruneCandidates,
  pruneRepositories,
} from "@/lib/workspace/repository-prune";

/**
 * Separate from `/api/repositories`, the repository picker's cached list: this
 * one runs `git worktree list` per clone to answer whether anything still uses
 * it, and nobody needs that to tick a box on a form.
 */
export async function GET() {
  try {
    return Response.json({ repositories: await listRepositoryPruneCandidates() });
  } catch (err) {
    return Response.json({ error: String(err) }, { status: 500 });
  }
}

export async function POST(request: Request) {
  const body = await request.json().catch(() => ({}));
  const parsed = parseBody(repositoryPruneSchema, body);
  if (!parsed.success) return parsed.response;

  try {
    return Response.json({ outcomes: await pruneRepositories(parsed.data.repositories) });
  } catch (err) {
    return Response.json({ error: String(err) }, { status: 500 });
  }
}
