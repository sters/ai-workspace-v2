import { pathExists } from "@/lib/fs";
import { getConfigFilePath, _resetConfig } from "@/lib/config";
import { aiwSettingsSchema } from "@/lib/schemas";
import { parseBody } from "@/lib/validate";

export async function GET() {
  try {
    const filePath = getConfigFilePath();
    const exists = await pathExists(filePath);
    let content: string | null = null;
    if (exists) {
      content = await Bun.file(filePath).text();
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

    if (content.trim()) {
      let yamlParsed: unknown;
      try {
        yamlParsed = Bun.YAML.parse(content);
      } catch (err) {
        return Response.json(
          { error: `Invalid YAML: ${err instanceof Error ? err.message : String(err)}` },
          { status: 400 },
        );
      }
      if (yamlParsed !== null && (typeof yamlParsed !== "object" || Array.isArray(yamlParsed))) {
        return Response.json(
          { error: "Config must be a YAML mapping (object), not a scalar or array" },
          { status: 400 },
        );
      }
    }

    const filePath = getConfigFilePath();
    await Bun.write(filePath, content);

    // Invalidate cached config so the app picks up changes immediately
    _resetConfig();

    return Response.json({ ok: true });
  } catch (err) {
    return Response.json({ error: String(err) }, { status: 500 });
  }
}
