import { deleteOperation, getOperationSummaries } from "@/lib/pipeline";
import { deleteStoredOperation } from "@/lib/operation-store";
import { operationClearSchema } from "@/lib/schemas";
import { parseBody } from "@/lib/validate";

export async function POST(request: Request) {
  const body = await request.json().catch(() => ({}));
  const parsed = parseBody(operationClearSchema, body);
  if (!parsed.success) return parsed.response;

  // Clearing its row would leave what it does from here on unrecorded.
  if (getOperationSummaries().some((op) => op.id === parsed.data.operationId && op.status === "running")) {
    return Response.json({ error: "Operation is still running" }, { status: 409 });
  }

  const memoryOk = deleteOperation(parsed.data.operationId);
  const diskOk = deleteStoredOperation(parsed.data.operationId);

  if (!memoryOk && !diskOk) {
    return Response.json({ error: "Operation not found" }, { status: 404 });
  }

  return Response.json({ ok: true });
}
