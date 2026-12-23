import { getSelectableRepositories } from "@/lib/workspace/selectable-repositories";

export async function GET() {
  try {
    return Response.json({ repositories: await getSelectableRepositories() });
  } catch (err) {
    return Response.json({ error: String(err) }, { status: 500 });
  }
}
