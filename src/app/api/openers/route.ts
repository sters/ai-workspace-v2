import { listOpeners, setOpeners } from "@/lib/db/settings-lists";
import { openersSchema } from "@/lib/schemas";
import { parseBody } from "@/lib/validate";

export async function GET() {
  return Response.json({ openers: listOpeners() });
}

export async function PUT(request: Request) {
  const parsed = parseBody(openersSchema, await request.json().catch(() => ({})));
  if (!parsed.success) return parsed.response;
  setOpeners(parsed.data.openers);
  return Response.json({ openers: listOpeners() });
}
