/**
 * Run a child process without blocking the event loop.
 *
 * The web server, the chat server and the Slack bot are each one JavaScript
 * thread, so a `spawnSync` in any request path stops every other request, SSE
 * stream and timer in that process until the child exits. Server code spawns
 * through this instead.
 */

import { getCleanEnv } from "../env";

export interface ProcessResult {
  exitCode: number;
  success: boolean;
  stdout: string;
  stderr: string;
}

export interface RunProcessOptions {
  cwd?: string;
  env?: Record<string, string | undefined>;
  /** Written to the child's stdin, which is closed afterwards. */
  stdin?: string;
  /** Kill the child after this long; it then resolves with a non-zero exit. */
  timeoutMs?: number;
  /** Stops the child, and what it started, when aborted; it then resolves with a non-zero exit. */
  signal?: AbortSignal;
}

/**
 * Git prints a path with a non-ASCII byte as a quoted octal string, which no
 * longer names the file when the output is used as a path or a pathspec. The
 * setting rides on the environment, so it covers every git command, including
 * one inside a shell string.
 */
function withPlainGitPaths(env: Record<string, string | undefined>): Record<string, string | undefined> {
  const index = Number(env.GIT_CONFIG_COUNT ?? 0);
  if (!Number.isInteger(index) || index < 0) return env;
  return {
    ...env,
    GIT_CONFIG_COUNT: String(index + 1),
    [`GIT_CONFIG_KEY_${index}`]: "core.quotePath",
    [`GIT_CONFIG_VALUE_${index}`]: "false",
  };
}

/**
 * Throws only when the process cannot be started at all (a missing binary or
 * cwd); a non-zero exit is reported in the result.
 */
export async function runProcess(argv: string[], opts: RunProcessOptions = {}): Promise<ProcessResult> {
  const proc = Bun.spawn(argv, {
    cwd: opts.cwd,
    env: withPlainGitPaths(opts.env ?? getCleanEnv()),
    stdin: opts.stdin === undefined ? "ignore" : new TextEncoder().encode(opts.stdin),
    stdout: "pipe",
    stderr: "pipe",
    timeout: opts.timeoutMs,
    // A process group of its own, so an abort reaches what a shell started.
    detached: opts.signal !== undefined,
  });
  const stop = () => {
    try {
      process.kill(-proc.pid, "SIGTERM");
    } catch {
      proc.kill();
    }
  };
  if (opts.signal?.aborted) stop();
  else opts.signal?.addEventListener("abort", stop, { once: true });
  // Both pipes are drained concurrently: a child that fills one while the
  // other is being awaited would block forever.
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  opts.signal?.removeEventListener("abort", stop);
  return { exitCode, success: exitCode === 0, stdout, stderr };
}
