import { pathExists } from "@/lib/fs";
import path from "node:path";
import { getWorkspaceDir } from "@/lib/config";
import { memoSaveSchema } from "@/lib/schemas";
import { parseBody } from "@/lib/validate";

function getMemoPath(name: string): string {
  return path.join(getWorkspaceDir(), name, "artifacts", "memo.md");
}

export async function GET(_request: Request, { params }: { params: Promise<{ name: string }> }) {
  const { name: rawName } = await params;
  const name = decodeURIComponent(rawName);
  if (name.includes("..") || name.includes("/") || name.includes("\\")) {
    return Response.json({ error: "Invalid workspace name" }, { status: 400 });
  }

  const memoPath = getMemoPath(name);
  const content = (await pathExists(memoPath)) ? await Bun.file(memoPath).text() : "";

  return Response.json({ content });
}

export async function POST(request: Request, { params }: { params: Promise<{ name: string }> }) {
  const { name: rawName } = await params;
  const name = decodeURIComponent(rawName);
  if (name.includes("..") || name.includes("/") || name.includes("\\")) {
    return Response.json({ error: "Invalid workspace name" }, { status: 400 });
  }

  const body = await request.json().catch(() => ({}));
  const parsed = parseBody(memoSaveSchema, body);
  if (!parsed.success) return parsed.response;

  const memoPath = getMemoPath(name);
  await Bun.write(memoPath, parsed.data.content);

  return Response.json({ ok: true });
}
