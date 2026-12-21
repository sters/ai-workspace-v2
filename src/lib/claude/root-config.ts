import { mkdir, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { getResolvedWorkspaceRoot, getWorkspaceConfigDir } from "../config";
import { pathExists } from "../fs";

/**
 * Flags that hand the workspace root's `.claude/settings*.json` and
 * `.mcp.json` to a CLI started from another directory, which reads those files
 * only from its own cwd. Both flags add to what the CLI reads there: lists
 * merge, and a single value set in the root wins.
 *
 * `--mcp-config` takes every value up to the next flag, so callers place
 * another flag after these.
 */
export async function rootConfigArgs(cwd: string): Promise<string[]> {
  const root = getResolvedWorkspaceRoot();
  if (path.resolve(cwd) === path.resolve(root)) return [];
  const mcp = path.join(root, ".mcp.json");
  const [settings, hasMcp] = await Promise.all([rootSettingsFile(root), pathExists(mcp)]);
  return [
    ...(hasMcp ? ["--mcp-config", mcp] : []),
    ...(settings ? ["--settings", settings] : []),
  ];
}

/** The CLI reads only the last `--settings`, so a root with both files gets them merged into one. */
async function rootSettingsFile(root: string): Promise<string | null> {
  const shared = path.join(root, ".claude", "settings.json");
  const local = path.join(root, ".claude", "settings.local.json");
  const [hasShared, hasLocal] = await Promise.all([pathExists(shared), pathExists(local)]);
  if (!hasShared || !hasLocal) return hasLocal ? local : hasShared ? shared : null;

  let merged: unknown;
  try {
    merged = mergeSettings(await Bun.file(shared).json(), await Bun.file(local).json());
  } catch {
    return local;
  }
  const dir = getWorkspaceConfigDir(root);
  await mkdir(dir, { recursive: true });
  const out = path.join(dir, "root-claude-settings.json");
  const tmp = `${out}.${process.pid}.${crypto.randomUUID()}.tmp`;
  await writeFile(tmp, JSON.stringify(merged, null, 2), { mode: 0o600 });
  await rename(tmp, out);
  return out;
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function mergeSettings(base: unknown, over: unknown): unknown {
  if (Array.isArray(base) && Array.isArray(over)) {
    return [...new Map([...base, ...over].map((v) => [JSON.stringify(v), v])).values()];
  }
  if (isObject(base) && isObject(over)) {
    const out: Record<string, unknown> = { ...base };
    for (const [k, v] of Object.entries(over)) out[k] = k in base ? mergeSettings(base[k], v) : v;
    return out;
  }
  return over;
}
