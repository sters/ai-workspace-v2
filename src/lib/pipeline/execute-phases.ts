import type { OperationPhaseInfo, OperationType } from "@/types/operation";
import type { PipelinePhase, PipelineOptions } from "@/types/pipeline";
import type { ManagedOperation } from "./types";
import { getTimeoutDefaults } from "./constants";
import { askPausedMs, emitStatus, markComplete } from "./events";
import { delay, emitPhaseUpdate, getPhaseLabel } from "./phase-helpers";
import { usageLimitPausedMs } from "./usage-limit-wait";
import { runFunctionPhase, runSinglePhase, runGroupPhase } from "./phase-runners";
import { updateOperationMeta } from "@/lib/db";

const DEFAULT_MAX_RETRIES = 2;
const DEFAULT_RETRY_DELAY_MS = 3000;

export interface ExecutePhasesParams {
  managed: ManagedOperation;
  phases: PipelinePhase[];
  phaseInfos: OperationPhaseInfo[];
  operationType: OperationType;
  startFromPhase?: number;
  pipelineOptions?: PipelineOptions;
}

/**
 * Pipeline execution loop for startOperationPipeline. Runs phases sequentially, handling timeouts,
 * abort signals, onPhaseComplete callbacks, and the try/finally with
 * markComplete.
 */
export async function executePipelinePhases(params: ExecutePhasesParams): Promise<void> {
  const { managed, phases, phaseInfos, operationType, startFromPhase = 0, pipelineOptions } = params;

  const operationId = managed.operation.id;
  let pipelineSuccess = true;

  // Callback for function phases to dynamically append new phases to the pipeline.
  // The for-loop evaluates phases.length each iteration, so appended phases are
  // picked up automatically.
  //
  // `phaseInfos` and `managed.operation.phases` share the same array reference
  // (set by orchestrator.ts), so a single push covers both. Pushing to both
  // would duplicate every appended entry and misalign phaseInfos[i] with
  // phases[i], tagging later phases' events with the wrong label.
  const appendPhases = (newPhases: PipelinePhase[]) => {
    if (managed.operation.phases !== phaseInfos) {
      managed.operation.phases = phaseInfos;
    }
    for (const p of newPhases) {
      const idx = phases.length;
      phases.push(p);
      const info: OperationPhaseInfo = {
        index: idx,
        label: getPhaseLabel(p, idx),
        status: "pending",
      };
      phaseInfos.push(info);
      emitPhaseUpdate(managed, idx, info.label, "pending");
    }
    updateOperationMeta(operationId, { phases: managed.operation.phases });
  };

  try {
    for (let i = startFromPhase; i < phases.length; i++) {
      if (managed.abortController.signal.aborted) {
        emitStatus(managed, "Operation cancelled");
        pipelineSuccess = false;
        for (let j = i; j < phases.length; j++) {
          emitPhaseUpdate(managed, j, phaseInfos[j].label, "skipped");
        }
        break;
      }

      const phase = phases[i];
      const phaseNum = i + 1;
      const phaseLabel = phaseInfos[i].label;
      const phaseExtra = { phaseIndex: i, phaseLabel };

      const maxRetries = phase.maxRetries ?? DEFAULT_MAX_RETRIES;
      const retryDelayMs = phase.retryDelayMs ?? DEFAULT_RETRY_DELAY_MS;
      let attempt = 0;
      let phaseSuccess = false;

      if (phaseInfos[i] && maxRetries > 0) {
        phaseInfos[i].maxRetries = maxRetries;
      }

      do {
        if (attempt > 0) {
          const retryInfo = { retryAttempt: attempt, maxRetries };
          emitPhaseUpdate(managed, i, phaseLabel, "retrying", retryInfo);
          emitStatus(
            managed,
            `Phase ${phaseNum} retry ${attempt}/${maxRetries} after ${retryDelayMs}ms delay`,
            phaseExtra,
          );

          await delay(retryDelayMs, managed.abortController.signal);
          if (managed.abortController.signal.aborted) {
            // The retry was already announced in the log, so record that it did
            // not run.
            emitStatus(
              managed,
              `Phase ${phaseNum} retry ${attempt}/${maxRetries} cancelled — operation was interrupted`,
              phaseExtra,
            );
            break;
          }

          if (phaseInfos[i]) {
            phaseInfos[i].startedAt = new Date().toISOString();
            phaseInfos[i].retryAttempt = attempt;
          }
        }

        managed.refused = false;

        // Determine timeout for this phase (per-type overrides > global defaults)
        const timeouts = getTimeoutDefaults(operationType);
        const defaultTimeout = phase.kind === "function" ? timeouts.functionMs : timeouts.claudeMs;
        const timeoutMs = phase.timeoutMs ?? defaultTimeout;

        if (phaseInfos[i]) {
          phaseInfos[i].timeoutMs = timeoutMs;
          if (attempt === 0) {
            phaseInfos[i].startedAt = new Date().toISOString();
          }
        }

        const retryInfo = attempt > 0 ? { retryAttempt: attempt, maxRetries } : undefined;
        emitPhaseUpdate(managed, i, phaseLabel, "running", retryInfo);

        // Per-phase, so a timeout does not abort the shared managed.abortController.
        let timedOut = false;
        const phaseAbortController = phase.kind === "function" ? new AbortController() : undefined;

        // A usage-limit wait and a question waiting on a person may overlap; both are credited.
        const totalPausedMs = () => usageLimitPausedMs(managed) + askPausedMs(managed);
        let pausedMsCredited = totalPausedMs();
        const onTimeout = () => {
          const pausedMs = totalPausedMs() - pausedMsCredited;
          if (pausedMs > 0) {
            pausedMsCredited += pausedMs;
            const info = phaseInfos[i];
            if (info?.timeoutMs !== undefined) info.timeoutMs += pausedMs;
            timeoutTimer = setTimeout(onTimeout, pausedMs);
            return;
          }
          timedOut = true;
          emitStatus(managed, `Phase ${phaseNum} timed out after ${timeoutMs}ms`, phaseExtra);
          if (phase.kind === "function" && phaseAbortController) {
            phaseAbortController.abort();
          }
          // kill() sends SIGTERM and schedules SIGKILL after 5 seconds itself.
          for (const [, entry] of managed.childProcesses) {
            try {
              entry.process.kill();
            } catch {
              /* already exited */
            }
          }
        };
        let timeoutTimer = setTimeout(onTimeout, timeoutMs);

        // A function phase reads its signal from managed.abortController, so swap in one
        // that fires on a user kill or on this phase's timeout, and restore it after.
        const originalAbortController = managed.abortController;
        if (phase.kind === "function" && phaseAbortController) {
          const combinedController = new AbortController();
          const abortCombined = () => combinedController.abort();
          if (originalAbortController.signal.aborted) {
            combinedController.abort();
          } else {
            originalAbortController.signal.addEventListener("abort", abortCombined, { once: true });
            phaseAbortController.signal.addEventListener("abort", abortCombined, { once: true });
          }
          managed.abortController = combinedController;
        }

        if (phase.kind === "function") {
          phaseSuccess = await runFunctionPhase(
            managed,
            phase,
            operationId,
            i,
            phases.length,
            phaseExtra,
            appendPhases,
          );
        } else if (phase.kind === "single") {
          phaseSuccess = await runSinglePhase(managed, phase, operationId, i, phases.length, phaseExtra);
        } else {
          phaseSuccess = await runGroupPhase(managed, phase, operationId, i, phases.length, phaseExtra);
        }

        if (phase.kind === "function" && phaseAbortController) {
          managed.abortController = originalAbortController;
        }

        clearTimeout(timeoutTimer);
        if (timedOut) phaseSuccess = false;

        if (phaseSuccess) break;

        attempt++;
      } while (attempt <= maxRetries && !managed.refused && !managed.abortController.signal.aborted);

      const finalRetryInfo =
        maxRetries > 0 && attempt > 0 ? { retryAttempt: Math.min(attempt, maxRetries), maxRetries } : undefined;
      emitPhaseUpdate(managed, i, phaseLabel, phaseSuccess ? "completed" : "failed", finalRetryInfo);

      if (!phaseSuccess) {
        if (pipelineOptions?.onPhaseComplete) {
          // Anything but "continue" aborts.
          const action = pipelineOptions.onPhaseComplete(i, phase, phaseSuccess);
          if (action === "abort" || action !== "continue") {
            emitStatus(managed, `Phase ${phaseNum} failed, aborting pipeline`, phaseExtra);
            pipelineSuccess = false;
            break;
          }
          continue;
        }
        emitStatus(managed, `Phase ${phaseNum} failed, aborting pipeline`, phaseExtra);
        pipelineSuccess = false;
        break;
      }

      if (pipelineOptions?.onPhaseComplete) {
        const action = pipelineOptions.onPhaseComplete(i, phase, phaseSuccess);
        if (action === "abort") {
          emitStatus(managed, `Pipeline aborted after phase ${phaseNum}`, phaseExtra);
          pipelineSuccess = false;
          break;
        }
        if (action === "skip") {
          // Skips the next phase, not this one.
          if (i + 1 < phases.length) {
            emitPhaseUpdate(managed, i + 1, phaseInfos[i + 1]?.label ?? "", "skipped");
            emitStatus(managed, `Skipping phase ${phaseNum + 1}`, phaseExtra);
            i++;
          }
          continue;
        }
      }
    }
  } catch (err) {
    emitStatus(managed, `Pipeline error: ${err}`);
    pipelineSuccess = false;
  } finally {
    markComplete(managed, pipelineSuccess);
  }
}
