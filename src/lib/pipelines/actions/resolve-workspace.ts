import { getOperation } from "@/lib/pipeline";

export function resolveWorkspace(operationId: string, fallback?: string): string {
  const op = getOperation(operationId);
  return op?.workspace || fallback || "";
}
