import type { SpawnResult } from "@/types/pty";
import { spawnClaude } from "./cli";

/** Spawn `claude auth <subcommand>` via spawnClaude with piped stdio. */
export function spawnClaudeAuth(subcommand: string): SpawnResult {
  return spawnClaude({ args: ["auth", subcommand] }) as SpawnResult;
}

/**
 * Check current auth status via `claude auth status`.
 * Returns the trimmed stdout output.
 */
export async function checkAuthStatus(): Promise<string> {
  const proc = spawnClaudeAuth("status");

  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);

  if (exitCode !== 0) {
    throw new Error(stderr.trim() || `Exit code ${exitCode}`);
  }
  return stdout.trim();
}
