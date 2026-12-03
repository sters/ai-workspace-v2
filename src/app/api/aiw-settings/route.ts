import { pathExists } from "@/lib/fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { parse as parseYaml } from "yaml";
import { getConfigFilePath, _resetConfig } from "@/lib/config";
import { aiwSettingsSchema } from "@/lib/schemas";
import { parseBody } from "@/lib/validate";

export async function GET() {
  try {
    const filePath = getConfigFilePath();
    const exists = await pathExists(filePath);
    let content: string | null = null;
    if (exists) {
      content = await readFile(filePath, "utf-8");
    }
    return Response.json({
      filePath,
      exists,
      content,
    });
  } catch (err) {
    return Response.json({ error: String(err) }, { status: 500 });
  }
}

export async function POST(request: Request) {
  try {
    const body = await request.json().catch(() => ({}));
    const parsed = parseBody(aiwSettingsSchema, body);
    if (!parsed.success) return parsed.response;
    const { content } = parsed.data;

    // Validate YAML syntax.
    if (content.trim()) {
      let yamlParsed: unknown;
      try {
        yamlParsed = parseYaml(content);
      } catch (err) {
        return Response.json(
          { error: `Invalid YAML: ${err instanceof Error ? err.message : String(err)}` },
          { status: 400 },
        );
      }
      if (yamlParsed !== null && typeof yamlParsed !== "object") {
        return Response.json(
          { error: "Config must be a YAML mapping (object), not a scalar or array" },
          { status: 400 },
        );
      }
    }

    const filePath = getConfigFilePath();
    const dir = path.dirname(filePath);
    await mkdir(dir, { recursive: true });

    await writeFile(filePath, content, "utf-8");

    // Invalidate cached config so the app picks up changes immediately
    _resetConfig();

    return Response.json({ ok: true });
  } catch (err) {
    return Response.json({ error: String(err) }, { status: 500 });
  }
}
