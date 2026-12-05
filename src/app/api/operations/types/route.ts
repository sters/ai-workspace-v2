import { listOperationTypes } from "@/lib/db";

export function GET() {
  return Response.json(listOperationTypes());
}
