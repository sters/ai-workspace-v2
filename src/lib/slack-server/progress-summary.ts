/**
 * Compress an in-progress conversation turn's text into one short status line with a
 * cheap model (default haiku), for the Slack conversation heartbeat.
 *
 * A one-shot `runClaude` call with no session and no slack-chat system prompt.
 * Failures and timeouts resolve to `undefined`, and the caller posts a bare marker.
 */

import { runClaude } from "@/lib/claude";
import { getResolvedWorkspaceRoot } from "@/lib/config";
import type { ClaudeModel } from "@/types/claude";

/** Give up on a summary this quickly — it's only a status line, never worth a wait. */
const SUMMARY_TIMEOUT_MS = 30_000;

function buildPrompt(log: string): string {
  return [
    "You are a status-line summarizer. Below is the running log of an assistant's",
    "own messages while it works on a task. In ONE short sentence (max ~20 words,",
    "present tense, no preamble, no markdown), say what it is currently doing or has",
    "just found. Do NOT use any tools. Output ONLY that sentence.",
    "",
    "<log>",
    log,
    "</log>",
  ].join("\n");
}

/**
 * Summarize `assistantText` into a one-line status via `model`. Returns the
 * trimmed sentence, or `undefined` when the text is empty, the model produces
 * nothing, or the call errors / times out.
 */
export function summarizeProgress(
  assistantText: string,
  model: ClaudeModel,
): Promise<string | undefined> {
  const text = assistantText.trim();
  if (!text) return Promise.resolve(undefined);

  const proc = runClaude("slack-progress", buildPrompt(text), {
    cwd: getResolvedWorkspaceRoot(),
    model,
    skipAskUserQuestion: true,
    noTools: true,
  });

  return new Promise<string | undefined>((resolve) => {
    let settled = false;
    const finish = (value: string | undefined) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(value);
    };

    const timer = setTimeout(() => {
      proc.kill();
      finish(undefined);
    }, SUMMARY_TIMEOUT_MS);

    proc.onEvent((event) => {
      if (event.type === "error") {
        finish(undefined);
        return;
      }
      if (event.type !== "complete") return;
      finish(proc.getResultText()?.trim() || undefined);
    });
  });
}
