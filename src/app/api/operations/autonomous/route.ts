import { resolveWorkspaceName } from "@/lib/config";
import { startOperationPipeline, ConcurrencyLimitError } from "@/lib/pipeline-manager";
import { buildAutonomousPipeline } from "@/lib/pipelines/autonomous";
import { autonomousSchema } from "@/lib/schemas";
import { parseBody, applyOperationDefaults } from "@/lib/validate";

export async function POST(request: Request) {
  const body = await request.json().catch(() => ({}));
  const parsed = parseBody(autonomousSchema, body);
  if (!parsed.success) return parsed.response;
  const data = applyOperationDefaults(parsed.data);

  const { startWith, description, instruction, draft, interactionLevel, maxLoops } = data;
  // Init chooses the repositories from the description, so there is nothing yet to narrow to.
  const repo = startWith === "init" ? undefined : data.repo;
  let workspace = data.workspace;

  if (startWith === "init") {
    if (!description || !description.trim()) {
      return Response.json(
        { error: "description is required for init autonomous" },
        { status: 400 },
      );
    }
  } else {
    if (!workspace || !workspace.trim()) {
      return Response.json(
        { error: "workspace is required for this autonomous mode" },
        { status: 400 },
      );
    }
    workspace = resolveWorkspaceName(workspace);
    // Empty repos are handled by the pipeline's "Ensure repositories" phase,
    // which tries to set them up from README before execute runs.
  }

  try {
    const phases = buildAutonomousPipeline({
      startWith,
      description: description?.trim(),
      workspace,
      instruction,
      draft,
      interactionLevel,
      repo,
      maxLoops: maxLoops ?? 3,
    });
    const operation = startOperationPipeline(
      "autonomous",
      startWith === "init" ? "" : workspace!,
      phases,
      undefined,
      {
        startWith,
        ...(description?.trim() && { description: description.trim() }),
        ...(interactionLevel && { interactionLevel }),
        ...(instruction && { instruction }),
        ...(draft != null && { draft: String(draft) }),
        ...(repo && { repo }),
        ...(maxLoops != null && { maxLoops: String(maxLoops) }),
      },
    );
    return Response.json(operation);
  } catch (err) {
    if (err instanceof ConcurrencyLimitError) {
      return Response.json({ error: err.message }, { status: 429 });
    }
    return Response.json({ error: String(err) }, { status: 500 });
  }
}
