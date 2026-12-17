import { Card } from "../shared/containers/card";
import { UpdateForm } from "./update-form";
import { useRunningOperations } from "@/hooks/use-running-operations";
import { useStartAndNavigate } from "@/hooks/use-start-and-navigate";

const PLACEHOLDER =
  "Describe what to change or add (e.g., 'also support CSV import', 'add a Risks section')...";

export function ReadmeUpdater({
  workspaceName,
  workspacePath,
}: {
  workspaceName: string;
  workspacePath: string;
}) {
  const { isWorkspaceRunning, isWorkspaceTypeRunning } = useRunningOperations();
  const isUpdateReadmeRunning = isWorkspaceTypeRunning(workspaceName, "update-readme");
  const canInterject = !isUpdateReadmeRunning && isWorkspaceRunning(workspaceName);
  const startAndNavigate = useStartAndNavigate(workspaceName);

  return (
    <Card variant="dashed">
      <p className="mb-2 text-sm font-medium">Update README</p>
      {canInterject && (
        <p className="mb-2 rounded border border-amber-500/40 bg-amber-500/10 px-2 py-1 text-xs text-amber-900 dark:text-amber-200">
          An operation is currently running. Submitting will interrupt it, update README, then restart autonomous — from update-todo when the change moves the plan, otherwise from execute.
        </p>
      )}
      {canInterject ? (
        <UpdateForm
          label="Interject + restart"
          placeholder={PLACEHOLDER}
          disabled={false}
          onSubmit={(instruction) => {
            startAndNavigate("update-readme", { workspace: workspacePath, instruction, interject: "true" });
          }}
        />
      ) : (
        <UpdateForm
          label="Start autonomous"
          placeholder={PLACEHOLDER}
          disabled={isUpdateReadmeRunning}
          onSubmit={(instruction) => {
            startAndNavigate("update-readme", { workspace: workspacePath, instruction, startAutonomous: "true" });
          }}
          batchItems={(instruction) => [
            {
              label: "Update README only",
              onClick: () => {
                const trimmed = instruction.trim();
                if (trimmed) startAndNavigate("update-readme", { workspace: workspacePath, instruction: trimmed });
              },
            },
          ]}
        />
      )}
    </Card>
  );
}
