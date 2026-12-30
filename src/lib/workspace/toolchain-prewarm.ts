/**
 * Background pre-warm of a repository's toolchain, started as soon as the README declares the
 * commands and awaited by the Execute phase. Submodule init and dependency install can take
 * minutes, and the phases in between only read source and write markdown.
 *
 * Only environment setup is pre-warmed, never a command that writes into the worktree (codegen,
 * formatters): the planner and the plan reviewer read that tree while this runs.
 */

import { execConstraintCommand } from "./constraint-runner";
import type { RepoConstraint, RepoConstraints } from "@/lib/parsers/readme";

export interface PrewarmStepResult {
  label: string;
  command: string;
  exitCode: number | null;
  durationMs: number;
  timedOut: boolean;
}

export interface PrewarmResult {
  repoName: string;
  steps: PrewarmStepResult[];
  /** Every step exited 0. A false here is reported, never fatal. */
  ok: boolean;
}

/**
 * Constraint labels that only touch the environment. `Codegen` / `Format` /
 * `MSW` are deliberately absent — see the file header.
 */
const PREP_LABELS = new Set([
  "toolchain",
  "install",
  "submodule",
  "submodules",
  "dependencies",
  "deps",
  "bootstrap",
  "setup",
]);

const PER_COMMAND_TIMEOUT_MS = 10 * 60 * 1000;

export function selectPrewarmCommands(constraints: RepoConstraint[]): RepoConstraint[] {
  return constraints.filter((c) => PREP_LABELS.has(c.label.trim().toLowerCase()));
}

const registry = new Map<string, Promise<PrewarmResult>>();

function key(workspace: string, repoName: string): string {
  return `${workspace}\0${repoName}`;
}

async function runPrep(repoName: string, worktreePath: string, commands: RepoConstraint[]): Promise<PrewarmResult> {
  const steps: PrewarmStepResult[] = [];
  for (const { label, command } of commands) {
    let step: PrewarmStepResult;
    try {
      const res = await execConstraintCommand(command, {
        cwd: worktreePath,
        timeoutMs: PER_COMMAND_TIMEOUT_MS,
      });
      step = {
        label,
        command,
        exitCode: res.exitCode,
        durationMs: res.durationMs,
        timedOut: res.timedOut,
      };
    } catch {
      step = { label, command, exitCode: null, durationMs: 0, timedOut: false };
    }
    steps.push(step);
    // Later prep steps depend on the earlier ones (install needs the activated
    // toolchain), so continuing past a failure only produces a second confusing
    // failure. The executor resolves its own environment either way.
    if (step.exitCode !== 0) return { repoName, steps, ok: false };
  }
  return { repoName, steps, ok: true };
}

/**
 * Kick off each repo's prep commands and return immediately. Repeated calls for
 * a repo already prewarming are no-ops, so a retried phase does not re-install.
 */
export function startToolchainPrewarm(input: {
  workspace: string;
  repos: { repoName: string; worktreePath: string }[];
  constraints: RepoConstraints[];
}): { repoName: string; commands: string[] }[] {
  const started: { repoName: string; commands: string[] }[] = [];

  for (const repo of input.repos) {
    const k = key(input.workspace, repo.repoName);
    if (registry.has(k)) continue;

    const declared = input.constraints.find((c) => c.repoName === repo.repoName);
    const commands = selectPrewarmCommands(declared?.constraints ?? []);
    if (commands.length === 0) continue;

    registry.set(k, runPrep(repo.repoName, repo.worktreePath, commands));
    started.push({ repoName: repo.repoName, commands: commands.map((c) => c.command) });
  }

  return started;
}

/**
 * Await the prep for the given repos, and forget it: a later run in this process
 * has not prewarmed anything. Returns only the repos that actually had
 * prep registered, so a standalone `execute` run (no discovery phase ahead of
 * it) simply gets an empty list.
 */
export async function awaitToolchainPrewarm(workspace: string, repoNames: string[]): Promise<PrewarmResult[]> {
  const pending = repoNames
    .map((repoName) => registry.get(key(workspace, repoName)))
    .filter((p): p is Promise<PrewarmResult> => p !== undefined);
  const results = await Promise.all(pending);
  for (const repoName of repoNames) registry.delete(key(workspace, repoName));
  return results;
}

export function _resetToolchainPrewarm(): void {
  registry.clear();
}
