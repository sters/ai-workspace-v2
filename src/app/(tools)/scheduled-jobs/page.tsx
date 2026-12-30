import { useState } from "react";
import useSWR, { useSWRConfig } from "swr";
import { OperationCard } from "@/components/workspace/operation-card";
import { Card } from "@/components/shared/containers/card";
import { Button } from "@/components/shared/buttons/button";
import { PageHeader } from "@/components/shared/feedback/page-header";
import { StatusText } from "@/components/shared/feedback/status-text";
import { Spinner } from "@/components/shared/feedback/spinner";
import { fetcher, killOperation, postJson } from "@/lib/api";
import type { OperationListItem } from "@/types/operation";
import {
  SCHEDULED_TASK_EFFORTS,
  SCHEDULED_TASK_KINDS,
  SCHEDULED_TASK_OVERLAPS,
  SCHEDULED_TASK_STEP_KINDS,
  type ScheduledTask,
  type ScheduledTaskInput,
  type ScheduledTaskStep,
} from "@/types/scheduled-task";
import { formatScheduledTaskSteps } from "@/lib/scheduled-tasks/steps";
import { useDocumentTitle } from "@/hooks/use-document-title";
import { whilePending } from "@/lib/while-pending";

const inputClass = "w-full rounded-md border bg-background px-2 py-1.5 text-sm";

const OVERLAP_LABELS: Record<ScheduledTaskInput["overlap"], string> = {
  skip: "Skip — drop the occurrence while the previous run is going",
  parallel: "Parallel — start another run beside it",
  queue: "Queue — run once the previous run finishes",
};

const KIND_LABELS: Record<ScheduledTaskInput["kind"], string> = {
  workflow: "Workflow — command and agent steps, run as an operation",
  command: "Command — a shell command run by the worker",
};

const STEP_KIND_LABELS: Record<ScheduledTaskStep["kind"], string> = {
  command: "Command — sh -c from the workspace root; prints nothing → the run ends",
  prompt: "Agent — an instruction an agent carries out",
};

const NEW_STEP: ScheduledTaskStep = { kind: "prompt", run: "", model: null, effort: null };

const EMPTY: ScheduledTaskInput = {
  title: "",
  request: "",
  kind: "workflow",
  prompt: "",
  steps: [NEW_STEP],
  cron: "",
  overlap: "skip",
  enabled: false,
  notify: true,
};

/** Runs and planning operations are filed under these labels in place of a workspace. */
const PLAN_LABEL = "scheduled-tasks";
const runLabel = (id: number) => `scheduled-task-${id}`;
const runsKey = (label: string) => `/api/operations?workspace=${encodeURIComponent(label)}`;

function formatTime(iso: string | null): string {
  return iso ? new Date(iso).toLocaleString() : "—";
}

/** How often a list with nothing running is read; it is the task's whole history each time. */
const IDLE_REFRESH_MS = 60_000;

/** Runs filed under `label`, read every `refreshMs` while one is going. */
function OperationList({ label, limit, refreshMs }: { label: string; limit: number; refreshMs: number }) {
  const { data, mutate } = useSWR<OperationListItem[]>(runsKey(label), fetcher, {
    refreshInterval: (latest) => (latest?.some((op) => op.status === "running") ? refreshMs : IDLE_REFRESH_MS),
  });
  const items = (data ?? []).slice(0, limit);
  if (items.length === 0) return <StatusText>No runs yet.</StatusText>;
  return (
    <div className="space-y-2">
      {items.map((op) => (
        <OperationCard
          key={op.id}
          operation={op}
          onStartOperation={async () => {}}
          onCancel={async (id) => {
            await killOperation(id);
            await mutate();
          }}
          defaultExpanded={false}
          viewHref={`/operations/${op.id}`}
        />
      ))}
    </div>
  );
}

/**
 * Busy while a workflow run is going, or while a command task is due and the
 * worker has not picked it up yet (its runs are not tracked once started).
 */
function RunNowButton({ task, onRun }: { task: ScheduledTask; onRun: () => Promise<void> }) {
  const { data: runs } = useSWR<OperationListItem[]>(
    task.kind === "workflow" ? runsKey(runLabel(task.id)) : null,
    fetcher,
  );
  const busy =
    task.kind === "workflow"
      ? (runs ?? []).some((op) => op.status === "running")
      : task.nextRunAt !== null && new Date(task.nextRunAt) <= new Date();
  return (
    <Button variant="outline-muted" disabled={busy} onClick={onRun}>
      {busy && <Spinner />}
      Run now
    </Button>
  );
}

function StepsEditor({
  steps,
  models,
  onChange,
}: {
  steps: ScheduledTaskStep[];
  models: string[];
  onChange: (steps: ScheduledTaskStep[]) => void;
}) {
  const setStep = (i: number, patch: Partial<ScheduledTaskStep>) =>
    onChange(steps.map((s, j) => (j === i ? { ...s, ...patch } : s)));
  const move = (i: number, by: number) => {
    const next = [...steps];
    [next[i], next[i + by]] = [next[i + by], next[i]];
    onChange(next);
  };

  return (
    <div className="space-y-2">
      <p className="text-xs text-muted-foreground">
        Steps run in order, each fed the previous step&apos;s output: a command on stdin, an agent in its prompt. A
        command also gets those of <code>AIW_PREVIOUS_RUN_AT</code>, <code>AIW_WORKSPACE_ROOT</code>,{" "}
        <code>AIW_SLACK_BOT_TOKEN</code> and <code>AIW_SLACK_USER_TOKEN</code> its script names.
      </p>
      {steps.map((step, i) => (
        <div key={i} className="space-y-2 rounded-md border p-2">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs font-medium">Step {i + 1}</span>
            <select
              value={step.kind}
              onChange={(e) => setStep(i, { kind: e.target.value as ScheduledTaskStep["kind"] })}
              className={`${inputClass} w-auto flex-1`}
            >
              {SCHEDULED_TASK_STEP_KINDS.map((k) => (
                <option key={k} value={k}>
                  {STEP_KIND_LABELS[k]}
                </option>
              ))}
            </select>
            <Button variant="outline-muted" type="button" disabled={i === 0} onClick={() => move(i, -1)}>
              ↑
            </Button>
            <Button variant="outline-muted" type="button" disabled={i === steps.length - 1} onClick={() => move(i, 1)}>
              ↓
            </Button>
            <Button
              variant="destructive-sm"
              type="button"
              disabled={steps.length === 1}
              onClick={() => onChange(steps.filter((_, j) => j !== i))}
            >
              Remove
            </Button>
          </div>
          {step.kind === "prompt" && (
            <div className="grid gap-2 sm:grid-cols-2">
              <select
                aria-label="Model"
                value={step.model && models.includes(step.model) ? step.model : ""}
                onChange={(e) => setStep(i, { model: (e.target.value || null) as ScheduledTaskStep["model"] })}
                className={inputClass}
              >
                <option value="">Model: default</option>
                {models.map((m) => (
                  <option key={m} value={m}>
                    {m}
                  </option>
                ))}
              </select>
              <select
                aria-label="Effort"
                value={step.effort ?? ""}
                onChange={(e) => setStep(i, { effort: (e.target.value || null) as ScheduledTaskStep["effort"] })}
                className={inputClass}
              >
                <option value="">Effort: default</option>
                {SCHEDULED_TASK_EFFORTS.map((m) => (
                  <option key={m} value={m}>
                    {m}
                  </option>
                ))}
              </select>
            </div>
          )}
          <textarea
            aria-label={step.kind === "command" ? "Command" : "Instruction"}
            value={step.run}
            onChange={(e) => setStep(i, { run: e.target.value })}
            className={`${inputClass} ${step.kind === "command" ? "font-mono" : ""}`}
            rows={step.kind === "command" ? 6 : 10}
          />
        </div>
      ))}
      <Button variant="outline-muted" type="button" onClick={() => onChange([...steps, NEW_STEP])}>
        Add step
      </Button>
    </div>
  );
}

function TaskForm({
  initial,
  models,
  isNew,
  submitLabel,
  onSubmit,
  onCancel,
}: {
  initial: ScheduledTaskInput;
  /** `claude.models`; a pinned model it no longer names shows as Default, which is what its runs use. */
  models: string[];
  /** The kind is chosen at creation and fixed after. */
  isNew: boolean;
  submitLabel: string;
  onSubmit: (value: ScheduledTaskInput) => Promise<string | null>;
  onCancel: () => void;
}) {
  const [value, setValue] = useState(initial);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const set = <K extends keyof ScheduledTaskInput>(key: K, v: ScheduledTaskInput[K]) =>
    setValue((prev) => ({ ...prev, [key]: v }));
  const body = value.kind === "command" ? value.prompt.trim() : value.steps.every((s) => s.run.trim());
  const invalid = !value.title.trim() || !body || !value.cron.trim();

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (invalid) return;
    await whilePending(setSaving, async () => {
      setError(await onSubmit(value));
    });
  }

  return (
    <Card className="text-sm">
      <form onSubmit={handleSubmit} className="space-y-3">
        <div>
          <label className="mb-1 block text-xs font-medium">Title</label>
          <input value={value.title} onChange={(e) => set("title", e.target.value)} className={inputClass} />
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <div>
            <label className="mb-1 block text-xs font-medium">Schedule (cron, server local time)</label>
            <input
              value={value.cron}
              onChange={(e) => set("cron", e.target.value)}
              placeholder="0 9 * * 1-5"
              className={`${inputClass} font-mono`}
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium">When the previous run is still going</label>
            <select
              value={value.overlap}
              onChange={(e) => set("overlap", e.target.value as ScheduledTaskInput["overlap"])}
              className={inputClass}
            >
              {SCHEDULED_TASK_OVERLAPS.map((o) => (
                <option key={o} value={o}>
                  {OVERLAP_LABELS[o]}
                </option>
              ))}
            </select>
          </div>
        </div>
        <div>
          <label className="mb-1 block text-xs font-medium">Kind</label>
          <select
            value={value.kind}
            onChange={(e) => set("kind", e.target.value as ScheduledTaskInput["kind"])}
            disabled={!isNew}
            className={inputClass}
          >
            {SCHEDULED_TASK_KINDS.map((k) => (
              <option key={k} value={k}>
                {KIND_LABELS[k]}
              </option>
            ))}
          </select>
        </div>
        {value.kind === "command" ? (
          <div>
            <label className="mb-1 block text-xs font-medium">Command (sh -c, from the workspace root)</label>
            <textarea
              value={value.prompt}
              onChange={(e) => set("prompt", e.target.value)}
              className={`${inputClass} font-mono`}
              rows={3}
            />
          </div>
        ) : (
          <StepsEditor steps={value.steps} models={models} onChange={(steps) => set("steps", steps)} />
        )}
        <label className="flex items-center gap-2 text-xs">
          <input type="checkbox" checked={value.enabled} onChange={(e) => set("enabled", e.target.checked)} />
          Enabled
        </label>
        {value.kind === "workflow" && (
          <label className="flex items-center gap-2 text-xs">
            <input type="checkbox" checked={value.notify ?? true} onChange={(e) => set("notify", e.target.checked)} />
            Push notification after each successful run
          </label>
        )}
        {error && <StatusText variant="error">{error}</StatusText>}
        <div className="flex gap-2">
          <Button type="submit" disabled={saving || invalid}>
            {saving ? "Saving..." : submitLabel}
          </Button>
          <Button variant="outline-muted" type="button" onClick={onCancel}>
            Cancel
          </Button>
        </div>
      </form>
    </Card>
  );
}

function PlanForm({ onPlanned }: { onPlanned: () => void }) {
  const [request, setRequest] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!request.trim()) return;
    setBusy(true);
    const res = await postJson("/api/operations/plan-scheduled-task", { request: request.trim() });
    setBusy(false);
    if (!res.ok) {
      setError(res.error);
      return;
    }
    setError(null);
    setRequest("");
    onPlanned();
  }

  return (
    <Card className="mb-4 text-sm">
      <form onSubmit={handleSubmit} className="space-y-2">
        <h2 className="font-semibold">Plan a task</h2>
        <p className="text-muted-foreground">
          Describe what to watch and what to do about it. An agent turns it into a schedule and an instruction; the task
          is saved disabled for you to review. When an existing task already watches the same thing, it proposes an
          update to that task instead.
        </p>
        <textarea
          value={request}
          onChange={(e) => setRequest(e.target.value)}
          placeholder="e.g. Every weekday morning, check acme/widgets for new issues labeled bug and start a workspace for any that look fixable."
          className={inputClass}
          rows={3}
        />
        {error && <StatusText variant="error">{error}</StatusText>}
        <Button type="submit" disabled={busy || !request.trim()}>
          {busy ? "Starting..." : "Plan"}
        </Button>
      </form>
      <details className="mt-3">
        <summary className="cursor-pointer text-xs text-muted-foreground">Planning runs</summary>
        <div className="mt-2">
          <OperationList label={PLAN_LABEL} limit={5} refreshMs={5000} />
        </div>
      </details>
    </Card>
  );
}

const PROPOSAL_FIELDS = [
  ["title", "Title", (t: Pick<ScheduledTask, "title">) => t.title],
  ["cron", "Schedule", (t: Pick<ScheduledTask, "cron">) => t.cron],
  ["overlap", "Overlap", (t: Pick<ScheduledTask, "overlap">) => t.overlap],
  ["steps", "Steps", (t: Pick<ScheduledTask, "steps">) => formatScheduledTaskSteps(t.steps)],
] as const;

/** One box per step, each scrolling on its own so a long instruction does not push the next step away. */
function StepsView({ steps }: { steps: ScheduledTaskStep[] }) {
  return (
    <ol className="space-y-2">
      {steps.map((step, i) => (
        <li key={i} className="rounded-md border">
          <p className="border-b px-2 py-1 text-xs text-muted-foreground">
            Step {i + 1} · {step.kind === "command" ? "command" : "agent"}
            {step.kind === "prompt" && (
              <>
                {" "}
                · model: {step.model ?? "default"} · effort: {step.effort ?? "default"}
              </>
            )}
          </p>
          <pre
            className={`max-h-64 overflow-auto bg-muted p-2 text-xs ${step.kind === "command" ? "whitespace-pre" : "whitespace-pre-wrap"}`}
          >
            {step.run}
          </pre>
        </li>
      ))}
    </ol>
  );
}

function ProposedUpdate({ task, onResolve }: { task: ScheduledTask; onResolve: (apply: boolean) => Promise<void> }) {
  const proposal = task.proposedUpdate!;
  const [busy, setBusy] = useState(false);
  const changed = PROPOSAL_FIELDS.filter(([, , show]) => show(proposal) !== show(task));

  async function resolve(apply: boolean) {
    await whilePending(setBusy, async () => {
      await onResolve(apply);
    });
  }

  return (
    <div className="mt-3 space-y-2 rounded-md border border-dashed p-3">
      <p className="text-xs font-medium">Proposed update · {formatTime(proposal.proposedAt)}</p>
      {changed.length === 0 && <StatusText>Same settings as now.</StatusText>}
      {changed.map(([key, label, show]) => (
        <div key={key} className="text-xs">
          <p className="mb-1 text-muted-foreground">{label}</p>
          <div className="grid gap-2 sm:grid-cols-2">
            {key === "steps" ? (
              <>
                <StepsView steps={task.steps} />
                <StepsView steps={proposal.steps} />
              </>
            ) : (
              <>
                <pre className="overflow-x-auto whitespace-pre-wrap rounded-md bg-muted p-2">{show(task)}</pre>
                <pre className="overflow-x-auto whitespace-pre-wrap rounded-md bg-muted p-2">{show(proposal)}</pre>
              </>
            )}
          </div>
        </div>
      ))}
      <div className="flex gap-2">
        <Button disabled={busy} onClick={() => resolve(true)}>
          Apply
        </Button>
        <Button variant="outline-muted" disabled={busy} onClick={() => resolve(false)}>
          Dismiss
        </Button>
      </div>
    </div>
  );
}

/** A step pinned to a model `claude.models` no longer names runs on the default, and is saved as that. */
function withListedModels<T extends { steps: ScheduledTaskStep[] }>(task: T, models: string[]): T {
  return {
    ...task,
    steps: task.steps.map((s) => (s.model && !models.includes(s.model) ? { ...s, model: null } : s)),
  };
}

function errorMessage(res: { ok: false; error: string }): string {
  try {
    const parsed = JSON.parse(res.error) as { error?: unknown };
    return typeof parsed.error === "string" ? parsed.error : res.error;
  } catch {
    return res.error;
  }
}

export default function ScheduledTasksPage() {
  useDocumentTitle("Scheduled Jobs");
  const { data, error, isLoading, mutate } = useSWR<{ tasks: ScheduledTask[]; models: string[] }>(
    "/api/scheduled-tasks",
    fetcher,
    {
      refreshInterval: 10000,
    },
  );
  const { mutate: mutateKey } = useSWRConfig();
  const [creating, setCreating] = useState(false);
  const [editingId, setEditingId] = useState<number | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const tasks = data?.tasks ?? [];
  const models = data?.models ?? [];

  async function save(url: string, body: object): Promise<string | null> {
    const res = await postJson(url, body);
    if (!res.ok) return errorMessage(res);
    await mutate();
    setCreating(false);
    setEditingId(null);
    return null;
  }

  async function toggle(task: ScheduledTask) {
    const res = await postJson("/api/scheduled-tasks/update", {
      ...withListedModels(task, models),
      enabled: !task.enabled,
    });
    if (!res.ok) setNotice(errorMessage(res));
    await mutate();
  }

  async function runNow(task: ScheduledTask) {
    const res = await postJson("/api/scheduled-tasks/run", { id: task.id });
    const started = task.kind === "command" ? `"${task.title}" starts within a minute.` : `Started "${task.title}".`;
    setNotice(res.ok ? started : errorMessage(res));
    await Promise.all([mutate(), mutateKey(runsKey(runLabel(task.id)))]);
  }

  async function resolveProposal(task: ScheduledTask, apply: boolean) {
    const res = await postJson("/api/scheduled-tasks/proposal", { id: task.id, apply });
    if (!res.ok) setNotice(errorMessage(res));
    await mutate();
  }

  async function handleDelete(task: ScheduledTask) {
    if (!confirm(`Delete "${task.title}"?`)) return;
    const res = await postJson("/api/scheduled-tasks/delete", { id: task.id });
    if (!res.ok) setNotice(errorMessage(res));
    await mutate();
  }

  return (
    <div>
      <PageHeader
        title="Scheduled Jobs"
        description="Run a workflow or a shell command on a schedule. A workflow's result is sent as a push notification unless the task turns that off."
        action={
          !creating ? (
            <Button
              variant="outline-muted"
              onClick={() => {
                setCreating(true);
                setEditingId(null);
              }}
            >
              New Task
            </Button>
          ) : undefined
        }
      />

      <PlanForm
        onPlanned={() => {
          setNotice(
            "Planning started. When it finishes, a new task appears below, disabled, or an existing one shows a proposed update.",
          );
          void mutateKey(runsKey(PLAN_LABEL));
        }}
      />

      {notice && <StatusText>{notice}</StatusText>}

      {creating && (
        <div className="mb-4">
          <TaskForm
            initial={EMPTY}
            models={models}
            isNew
            submitLabel="Create"
            onSubmit={(v) => save("/api/scheduled-tasks", v)}
            onCancel={() => setCreating(false)}
          />
        </div>
      )}

      {isLoading && <StatusText>Loading...</StatusText>}
      {error && <StatusText variant="error">Failed to fetch scheduled tasks.</StatusText>}
      {!isLoading && !error && tasks.length === 0 && !creating && <StatusText>No scheduled tasks yet.</StatusText>}

      <div className="mt-2 grid gap-2">
        {tasks.map((task) =>
          editingId === task.id ? (
            <TaskForm
              key={task.id}
              initial={withListedModels(task, models)}
              models={models}
              isNew={false}
              submitLabel="Update"
              onSubmit={(v) => save("/api/scheduled-tasks/update", { id: task.id, ...v })}
              onCancel={() => setEditingId(null)}
            />
          ) : (
            <Card key={task.id} className="text-sm">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0 flex-1">
                  <h3 className="font-semibold">
                    {task.title}
                    {!task.enabled && (
                      <span className="ml-2 text-xs font-normal text-muted-foreground">(disabled)</span>
                    )}
                    {task.queued && <span className="ml-2 text-xs font-normal text-muted-foreground">(queued)</span>}
                    {task.builtin && <span className="ml-2 text-xs font-normal text-muted-foreground">(built-in)</span>}
                    {task.proposedUpdate && (
                      <span className="ml-2 text-xs font-normal text-muted-foreground">(update proposed)</span>
                    )}
                  </h3>
                  <p className="mt-1 text-xs text-muted-foreground">
                    {task.kind} · <code>{task.cron}</code> · overlap: {task.overlap}
                    {task.kind === "workflow" && (
                      <>
                        {" "}
                        · {task.steps.map((s) => s.kind).join(" → ")}
                        {!task.notify && " · push off"}
                      </>
                    )}{" "}
                    · next: {formatTime(task.nextRunAt)} · last: {formatTime(task.lastRunAt)} · last success:{" "}
                    {formatTime(task.lastSucceededAt)}
                    {task.lastExitCode !== null && <> · exit {task.lastExitCode}</>}
                  </p>
                </div>
                <div className="flex shrink-0 flex-wrap gap-2">
                  <Button variant="outline-muted" onClick={() => toggle(task)}>
                    {task.enabled ? "Disable" : "Enable"}
                  </Button>
                  <RunNowButton task={task} onRun={() => runNow(task)} />
                  <Button
                    variant="outline-muted"
                    onClick={() => {
                      setEditingId(task.id);
                      setCreating(false);
                    }}
                  >
                    Edit
                  </Button>
                  {!task.builtin && (
                    <Button variant="destructive-sm" onClick={() => handleDelete(task)}>
                      Delete
                    </Button>
                  )}
                </div>
              </div>
              {task.proposedUpdate && (
                <ProposedUpdate task={task} onResolve={(apply) => resolveProposal(task, apply)} />
              )}
              <details className="mt-2">
                <summary className="cursor-pointer text-xs text-muted-foreground">
                  {task.kind === "command" ? "Command" : "Steps"}
                </summary>
                <div className="mt-2">
                  {task.kind === "command" ? (
                    <pre className="overflow-x-auto whitespace-pre-wrap rounded-md bg-muted p-3 text-xs">
                      {task.prompt}
                    </pre>
                  ) : (
                    <StepsView steps={task.steps} />
                  )}
                </div>
                {task.request && <p className="mt-2 text-xs text-muted-foreground">Requested as: {task.request}</p>}
              </details>
              {task.kind === "command" ? (
                <details className="mt-2">
                  <summary className="cursor-pointer text-xs text-muted-foreground">Last output</summary>
                  <pre className="mt-2 overflow-x-auto whitespace-pre-wrap rounded-md bg-muted p-3 text-xs">
                    {task.lastOutput || "—"}
                  </pre>
                </details>
              ) : (
                <details className="mt-2">
                  <summary className="cursor-pointer text-xs text-muted-foreground">Runs</summary>
                  <div className="mt-2">
                    <OperationList label={runLabel(task.id)} limit={10} refreshMs={10000} />
                  </div>
                </details>
              )}
            </Card>
          ),
        )}
      </div>
    </div>
  );
}
