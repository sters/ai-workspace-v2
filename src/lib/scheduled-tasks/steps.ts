import type { ScheduledTaskStep } from "@/types/scheduled-task";

/** Steps as one readable text: the planner's view of an existing task, and the proposal diff. */
export function formatScheduledTaskSteps(steps: ScheduledTaskStep[]): string {
  return steps
    .map((step, i) => {
      const pin =
        step.kind === "prompt" ? ` · model: ${step.model ?? "default"} · effort: ${step.effort ?? "default"}` : "";
      return `#### Step ${i + 1}: ${step.kind}${pin}\n\n${step.run}`;
    })
    .join("\n\n");
}
