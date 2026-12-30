import { getCleanEnv } from "@/lib/env";

export interface ConstraintExecResult {
  label: string;
  command: string;
  /** The command actually run, when scope expansion or a full fallback made it differ from `command`. */
  ran?: string;
  exitCode: number | null;
  passed: boolean;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  durationMs: number;
  status: "PASS" | "FAIL" | "SKIPPED" | "PRE-EXISTING";
}

const DEFAULT_TIMEOUT_MS = 5 * 60 * 1000;
const DEFAULT_MAX_CHARS = 5000;
const RAN_MAX_CHARS = 500;

/** Keeps mostly the end: test runners and compilers print the failure and the summary last. */
function truncate(text: string, max: number): string {
  if (text.length <= max) return text;
  const head = Math.floor(max / 4);
  return `${text.slice(0, head)}\n... (truncated, ${text.length} chars total) ...\n${text.slice(text.length - (max - head))}`;
}

/** How long the output of a finished command is still waited for: a process it left running can hold the pipe open. */
const OUTPUT_GRACE_MS = 1_000;

/** Collects a stream as it arrives, so what came before a timeout is not lost. */
function collect(stream: ReadableStream<Uint8Array>): { text: () => string; done: Promise<void>; stop: () => void } {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let text = "";
  const done = (async () => {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) return;
      text += decoder.decode(chunk.value, { stream: true });
    }
  })().catch(() => {});
  return { text: () => text, done, stop: () => void reader.cancel().catch(() => {}) };
}

/**
 * Run one command to its end, its timeout or `signal`, whichever comes first.
 * It gets a process group of its own, so stopping it also stops what the shell
 * started. An aborted run reads as a failure with no exit code.
 */
export async function execConstraintCommand(
  command: string,
  opts: { cwd: string; timeoutMs?: number; maxChars?: number; signal?: AbortSignal },
): Promise<{
  exitCode: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  durationMs: number;
}> {
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const maxChars = opts.maxChars ?? DEFAULT_MAX_CHARS;

  const start = performance.now();
  const proc = Bun.spawn(["sh", "-c", command], {
    cwd: opts.cwd,
    stdout: "pipe",
    stderr: "pipe",
    env: getCleanEnv(),
    detached: true,
  });
  const out = collect(proc.stdout);
  const err = collect(proc.stderr);

  let stopped = false;
  const stop = () => {
    stopped = true;
    try {
      process.kill(-proc.pid, "SIGTERM");
    } catch {
      proc.kill();
    }
  };

  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    stop();
  }, timeoutMs);
  if (opts.signal?.aborted) stop();
  else opts.signal?.addEventListener("abort", stop, { once: true });

  try {
    const exitCode = await proc.exited;
    const durationMs = Math.round(performance.now() - start);
    await Promise.race([Promise.all([out.done, err.done]), Bun.sleep(OUTPUT_GRACE_MS)]);
    return {
      exitCode: stopped ? null : exitCode,
      stdout: truncate(out.text(), maxChars).trim(),
      stderr: truncate(err.text(), maxChars).trim(),
      timedOut,
      durationMs,
    };
  } finally {
    clearTimeout(timer);
    opts.signal?.removeEventListener("abort", stop);
    out.stop();
    err.stop();
  }
}

/**
 * Report for a repo the README declares no constraint commands for. Written so
 * the review's constraint section distinguishes "nothing was run" from "every
 * command passed" — without it the gate sees no CONSTRAINTS-* file, which reads
 * as a pass.
 */
export function buildNoConstraintsReport(repoName: string): string {
  return `# Constraint Verification: ${repoName}

**Overall**: NOT DECLARED (0/0)

No lint/test/build commands are declared for this repository under \`## Repository Constraints\` in the workspace README, so none were run. Nothing mechanically verified this branch — treat this as missing coverage, not as a pass. Declaring the commands (or re-running constraint discovery) restores it for later cycles.
`;
}

export function buildConstraintReport(repoName: string, results: ConstraintExecResult[]): string {
  const passed = results.filter((r) => r.passed).length;
  const total = results.length;
  const allPassed = passed === total;

  let md = `# Constraint Verification: ${repoName}\n\n`;
  md += `**Overall**: ${allPassed ? "ALL PASSED" : "FAILURES DETECTED"} (${passed}/${total})\n\n`;

  for (const r of results) {
    const displayStatus = r.timedOut ? "TIMEOUT" : r.status;
    md += `## ${r.label}: ${displayStatus}\n\n`;
    md += `- **Command**: \`${r.command}\`\n`;
    if (r.ran && r.ran !== r.command)
      md += `- **Ran**: \`${r.ran.length > RAN_MAX_CHARS ? `${r.ran.slice(0, RAN_MAX_CHARS)}…` : r.ran}\`\n`;
    md += `- **Exit Code**: ${r.exitCode ?? "N/A (timed out)"}\n`;
    md += `- **Duration**: ${r.durationMs}ms\n`;

    if (r.stdout.trim()) {
      md += `\n### stdout\n\n\`\`\`\n${r.stdout}\n\`\`\`\n\n`;
    }
    if (r.stderr.trim()) {
      md += `\n### stderr\n\n\`\`\`\n${r.stderr}\n\`\`\`\n\n`;
    }
  }

  return md;
}
