import { readFile, realpath, rename, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const g = globalThis as unknown as { __aiwTrustWrites?: Promise<unknown> };

/**
 * Record `dir` as trusted in Claude Code's user config, as accepting its trust
 * dialog there would. Claude Code keys the trust of a worktree by its main
 * clone, so trusting a clone covers every worktree cut from it.
 *
 * Writes are chained so concurrent calls do not drop each other's entry. A
 * Claude process rewriting the file between this read and rename still wins;
 * the entry is then written again on the next call.
 */
export function trustDirectory(
  dir: string,
  claudeJsonPath = path.join(os.homedir(), ".claude.json"),
): Promise<void> {
  const write = (g.__aiwTrustWrites ?? Promise.resolve())
    .catch(() => {})
    .then(() => writeTrust(dir, claudeJsonPath));
  g.__aiwTrustWrites = write;
  return write;
}

async function writeTrust(dir: string, claudeJsonPath: string): Promise<void> {
  const key = await realpath(dir);
  const config = JSON.parse(await readFile(claudeJsonPath, "utf-8"));
  const entry = config.projects?.[key];
  if (entry?.hasTrustDialogAccepted === true) return;
  config.projects = { ...config.projects, [key]: { ...entry, hasTrustDialogAccepted: true } };
  const tmp = `${claudeJsonPath}.aiw-${process.pid}.tmp`;
  await writeFile(tmp, JSON.stringify(config, null, 2));
  await rename(tmp, claudeJsonPath);
}
