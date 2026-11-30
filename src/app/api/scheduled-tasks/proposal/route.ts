import { resolveScheduledTaskProposal } from "@/lib/db/scheduled-tasks";
import { scheduledTaskProposalSchema } from "@/lib/schemas";
import { parseBody } from "@/lib/validate";

/** Applies or dismisses the task's pending proposed update. */
export async function POST(request: Request) {
  const body = await request.json().catch(() => ({}));
  const parsed = parseBody(scheduledTaskProposalSchema, body);
  if (!parsed.success) return parsed.response;

  const task = resolveScheduledTaskProposal(parsed.data.id, parsed.data.apply);
  if (!task) return Response.json({ error: "No proposed update for this task" }, { status: 404 });
  return Response.json(task);
}
