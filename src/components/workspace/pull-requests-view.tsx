import { PrEventTimeline } from "./pr-event-timeline";
import { WorkspaceSlackInbox } from "@/components/inbox/workspace-slack-inbox";
import { SELECT_TRIAGE_PARAM } from "./pr-suggestions";
import { usePrSuggestions } from "@/hooks/use-pr-suggestions";
import { useEffect, useMemo, useRef, useState } from "react";
import { usePathname, useRouter, useSearchParams } from "@/lib/router/navigation";
import { ExternalLink, MessageSquare, RefreshCw } from "lucide-react";
import { usePullRequests, type RepoPullRequestState } from "@/hooks/use-workspace";
import { useRunningOperations } from "@/hooks/use-running-operations";
import { useStartAndNavigate } from "@/hooks/use-start-and-navigate";
import { Button } from "../shared/buttons/button";
import { Card } from "../shared/containers/card";
import { Callout } from "../shared/containers/callout";
import { StatusBadge } from "../shared/feedback/status-badge";
import { Spinner } from "../shared/feedback/spinner";
import { StatusText } from "../shared/feedback/status-text";
import { PrReviewThreadRow } from "./pr-review-thread";
import { isTriageableCheck, PrChecksSummaryView } from "./pr-checks-summary";
import {
  buildTriagePrCommentsInstruction,
  type TriageCiFailure,
  type TriageThread,
} from "@/lib/templates/prompts/triage-pr-comments";
import { postJson } from "@/lib/api";
import { chatPagePath, stashChatHandoff } from "@/lib/chat-handoff";
import { buildPrChatTopic } from "@/lib/pr-chat-topic";
import { loadPrNotes, savePrNotes } from "@/lib/pr-notes";
import type {
  PrCheck,
  PrCheckFailureLog,
  PrReviewThread,
  WorkspacePullRequest,
} from "@/types/pull-request";

/** Flatten a thread's comments into the single block a triage instruction quotes. */
function flattenComments(thread: PrReviewThread): string {
  return thread.comments
    .map((c) => `${c.author}:\n${c.body}`)
    .join("\n\n--- reply ---\n\n");
}

function toTriageThread(
  pr: WorkspacePullRequest,
  thread: PrReviewThread,
  note: string | undefined,
): TriageThread {
  return {
    note,
    id: thread.id,
    kind: thread.kind,
    reviewState: thread.reviewState,
    repoName: pr.repoName,
    prUrl: pr.url,
    path: thread.path,
    line: thread.line,
    commentUrl: thread.comments[0]?.url ?? pr.url,
    author: thread.comments[0]?.author ?? "(unknown)",
    body: flattenComments(thread),
  };
}

/**
 * Selection key for a failing check.
 *
 * A check has no id of its own, so it is identified by where it sits: the repo,
 * the name GitHub reports, and the details url — a matrix job repeats a name
 * across runs but not a url.
 */
function checkKey(pr: WorkspacePullRequest, check: PrCheck): string {
  return [pr.repoName, check.name, check.url ?? ""].join("\u0000");
}

/**
 * Read the selected checks' logs, then hand them to the instruction builder.
 *
 * A failed read is not a failed triage: the instruction has a shape for "no log
 * could be read" that sends the item to reproduce locally, which is worth more
 * than refusing to start. Logs come back one per request entry, in order.
 */
async function loadCiFailures(
  workspaceName: string,
  targets: { pr: WorkspacePullRequest; check: PrCheck }[],
): Promise<TriageCiFailure[]> {
  const withoutLog = (reason: string): TriageCiFailure[] =>
    targets.map(({ pr, check }) => ({
      repoName: pr.repoName,
      name: check.name,
      url: check.url,
      prUrl: pr.url,
      excerpt: null,
      truncated: false,
      reason,
    }));

  try {
    const res = await fetch(
      `/api/workspaces/${encodeURIComponent(workspaceName)}/pr-check-logs`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          checks: targets.map(({ pr, check }) => ({
            repoName: pr.repoName,
            name: check.name,
            url: check.url,
          })),
        }),
      },
    );
    if (!res.ok) throw new Error(await res.text());

    const { logs } = (await res.json()) as { logs: PrCheckFailureLog[] };
    if (!Array.isArray(logs) || logs.length !== targets.length) {
      throw new Error("the log endpoint returned an unexpected shape");
    }
    return logs.map((log, i) => ({ ...log, prUrl: targets[i].pr.url }));
  } catch (err) {
    console.error("Failed to read CI logs for triage:", err);
    return withoutLog(
      `the dashboard could not read it (${err instanceof Error ? err.message : String(err)})`,
    );
  }
}

export function PullRequestsView({ workspaceName }: { workspaceName: string }) {
  const { repos, pullRequests, validations, isLoading, error, refresh } =
    usePullRequests(workspaceName);
  const { isWorkspaceRunning, isRepoBusy } = useRunningOperations();
  const startAndNavigate = useStartAndNavigate(workspaceName);
  const router = useRouter();

  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [selectedCheckKeys, setSelectedCheckKeys] = useState<Set<string>>(new Set());
  const [showResolved, setShowResolved] = useState(false);
  const sectionEls = useRef(new Map<string, HTMLElement>());
  // The log read is a `gh` round trip per check, so the click has to say it is
  // doing something before the operation page takes over.
  const [isReadingLogs, setIsReadingLogs] = useState(false);
  // Keyed like the selections (thread id, check key). Unticking keeps a note, so
  // a box ticked again gets back what was written in it.
  const [notes, setNotes] = useState<Record<string, string>>(() => loadPrNotes(workspaceName));

  const updateNotes = (update: (prev: Record<string, string>) => Record<string, string>) =>
    setNotes((prev) => {
      const next = update(prev);
      savePrNotes(workspaceName, next);
      return next;
    });

  const setNote = (key: string, note: string) =>
    updateNotes((prev) => {
      const next = { ...prev };
      if (note) next[key] = note;
      else delete next[key];
      return next;
    });

  const noteFor = (key: string): string | undefined => notes[key]?.trim() || undefined;

  // A validate reads the worktrees and a triage writes TODO files, so both would
  // be judging or planning against a tree another operation is editing. Validate
  // runs workspace-wide; a triage only needs the repository it is scoped to.
  const isRunning = isWorkspaceRunning(workspaceName);

  // A merged PR takes no more fixes, so nothing on it can be selected.
  const selectablePrs = useMemo(
    () => pullRequests.filter((pr) => pr.state !== "MERGED"),
    [pullRequests],
  );
  const isLocked = (pr: WorkspacePullRequest) =>
    pr.state === "MERGED" || isRepoBusy(workspaceName, pr.repoName);

  const threadsById = useMemo(() => {
    const map = new Map<string, { pr: WorkspacePullRequest; thread: PrReviewThread }>();
    for (const pr of selectablePrs) {
      for (const thread of pr.threads) map.set(thread.id, { pr, thread });
    }
    return map;
  }, [selectablePrs]);

  const failuresByKey = useMemo(() => {
    const map = new Map<string, { pr: WorkspacePullRequest; check: PrCheck }>();
    for (const pr of selectablePrs) {
      for (const check of pr.checks.checks) {
        if (isTriageableCheck(check)) map.set(checkKey(pr, check), { pr, check });
      }
    }
    return map;
  }, [selectablePrs]);

  const resolvedCount = useMemo(
    () => pullRequests.reduce((n, pr) => n + pr.threads.filter((t) => t.isResolved).length, 0),
    [pullRequests],
  );

  const visibleThreads = (pr: WorkspacePullRequest) =>
    showResolved ? pr.threads : pr.threads.filter((t) => !t.isResolved);

  const toggleIn = (setter: typeof setSelectedIds) => (key: string) =>
    setter((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });

  const toggle = toggleIn(setSelectedIds);
  const toggleCheck = toggleIn(setSelectedCheckKeys);

  const visibleThreadIds = selectablePrs.flatMap((pr) => visibleThreads(pr).map((t) => t.id));
  const totalVisible = visibleThreadIds.length + failuresByKey.size;

  const selectAllVisible = () => {
    setSelectedIds(new Set(visibleThreadIds));
    setSelectedCheckKeys(new Set(failuresByKey.keys()));
  };

  /**
   * The repository to scope the triage run to, or `undefined` for the workspace.
   *
   * `repo` reaches update-todo, execute, review and create-pr, so passing it is
   * what stops a comment on one worktree spending an Execute + Review on every
   * other one (and it drops the cross-repo reviewer, which has no boundary to
   * judge). It is a single value in the autonomous API, so a selection spanning
   * repositories cannot be expressed and falls back to the whole workspace.
   */
  const scopedRepo = useMemo(() => {
    const names = new Set<string>();
    for (const id of selectedIds) {
      const entry = threadsById.get(id);
      if (entry) names.add(entry.pr.repoName);
    }
    for (const key of selectedCheckKeys) {
      const entry = failuresByKey.get(key);
      if (entry) names.add(entry.pr.repoName);
    }
    return names.size === 1 ? [...names][0] : undefined;
  }, [selectedIds, selectedCheckKeys, threadsById, failuresByKey]);
  const triageBusy = scopedRepo ? isRepoBusy(workspaceName, scopedRepo) : isRunning;

  const { suggestions } = usePrSuggestions(workspaceName);
  const searchParams = useSearchParams();
  const pathname = usePathname();

  // The proposal names comments by permalink and checks by repository; the
  // selection is by thread id and check key, and only what is still on the tab.
  const triagePick = useMemo(() => {
    const urls = new Set(suggestions?.triage?.commentUrls ?? []);
    const failing = new Set(suggestions?.triage?.failingRepos ?? []);
    const threadIds = [...threadsById.values()]
      .filter(({ thread }) => !thread.isResolved && thread.comments.some((c) => urls.has(c.url)))
      .map(({ thread }) => thread.id);
    const checkKeys = [...failuresByKey.entries()]
      .filter(([, { pr }]) => failing.has(pr.repoName))
      .map(([key]) => key);
    return { threadIds, checkKeys };
  }, [suggestions, threadsById, failuresByKey]);

  // Arriving from the header's "Select for triage": once the PRs and the
  // proposal are read, fill the selection and drop the query so a reload does
  // not select again. The proposal stays until a triage starts on it.
  const wantsTriage = searchParams.get(SELECT_TRIAGE_PARAM) === "select";
  const prsLoaded = !isLoading && repos.every((r) => !r.isLoading);
  useEffect(() => {
    if (!wantsTriage || !prsLoaded || !suggestions) return;
    setSelectedIds((prev) => new Set([...prev, ...triagePick.threadIds]));
    setSelectedCheckKeys((prev) => new Set([...prev, ...triagePick.checkKeys]));
    router.replace(pathname, { scroll: false });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- runs once per arrival
  }, [wantsTriage, prsLoaded, suggestions]);

  // A thread that scrolled out of view because the resolved filter changed is
  // still selected, so the counts are taken from the selections themselves.
  const selectedCount = selectedIds.size + selectedCheckKeys.size;
  const selectionLabel = `${[
    selectedIds.size > 0 ? `${selectedIds.size} comment${selectedIds.size === 1 ? "" : "s"}` : null,
    selectedCheckKeys.size > 0
      ? `${selectedCheckKeys.size} CI failure${selectedCheckKeys.size === 1 ? "" : "s"}`
      : null,
  ]
    .filter(Boolean)
    .join(", ")} selected`;

  const handleValidate = async () => {
    const threadIds = [...selectedIds];
    const threadNotes = Object.fromEntries(
      threadIds.flatMap((id) => {
        const note = noteFor(id);
        return note ? [[id, note]] : [];
      }),
    );
    await startAndNavigate("validate-pr-comments", {
      workspace: workspaceName,
      threadIds,
      ...(Object.keys(threadNotes).length > 0 && { notes: threadNotes }),
    });
  };

  const handleTriage = async () => {
    const threads = [...selectedIds]
      .map((id) => threadsById.get(id))
      .filter((entry): entry is { pr: WorkspacePullRequest; thread: PrReviewThread } => entry != null)
      .map(({ pr, thread }) => toTriageThread(pr, thread, noteFor(thread.id)));

    const checkTargets = [...selectedCheckKeys]
      .map((key) => failuresByKey.get(key))
      .filter((entry): entry is { pr: WorkspacePullRequest; check: PrCheck } => entry != null);

    if (threads.length === 0 && checkTargets.length === 0) return;

    let ciFailures: TriageCiFailure[] = [];
    if (checkTargets.length > 0) {
      setIsReadingLogs(true);
      try {
        const logs = await loadCiFailures(workspaceName, checkTargets);
        ciFailures = logs.map((failure, i) => ({
          ...failure,
          note: noteFor(checkKey(checkTargets[i].pr, checkTargets[i].check)),
        }));
      } finally {
        setIsReadingLogs(false);
      }
    }

    const sentKeys = [...selectedIds, ...selectedCheckKeys];
    const started = await startAndNavigate("autonomous", {
      workspace: workspaceName,
      startWith: "update-todo",
      instruction: buildTriagePrCommentsInstruction({ threads, ciFailures, validations }),
      interactionLevel: "low",
      ...(scopedRepo && { repo: scopedRepo }),
    });
    // Only a started run has consumed them: a refused one (the concurrency limit)
    // keeps what was written for the next try.
    if (started) {
      void postJson("/api/inbox/progress", {
        workspace: workspaceName,
        commentUrls: [...selectedIds].flatMap((id) => threadsById.get(id)?.thread.comments.map((c) => c.url) ?? []),
        ciRepos: [...new Set(checkTargets.map((t) => t.pr.repoName))],
        operationId: started,
      });
      updateNotes((prev) => {
        const next = { ...prev };
        for (const key of sentKeys) delete next[key];
        return next;
      });
    }
  };

  const handleChat = () => {
    const threads = [...selectedIds]
      .map((id) => threadsById.get(id))
      .filter((entry): entry is { pr: WorkspacePullRequest; thread: PrReviewThread } => entry != null)
      .map(({ pr, thread }) => ({
        kind: thread.kind,
        reviewState: thread.reviewState,
        repoPath: pr.repoPath,
        prUrl: pr.url,
        path: thread.path,
        line: thread.line,
        comments: thread.comments,
        validation: validations[thread.id],
        note: noteFor(thread.id),
      }));
    const checks = [...selectedCheckKeys]
      .map((key) => failuresByKey.get(key))
      .filter((entry): entry is { pr: WorkspacePullRequest; check: PrCheck } => entry != null)
      .map(({ pr, check }) => ({
        repoPath: pr.repoPath,
        prUrl: pr.url,
        name: check.name,
        url: check.url,
        note: noteFor(checkKey(pr, check)),
      }));
    if (threads.length === 0 && checks.length === 0) return;

    stashChatHandoff(workspaceName, { discussion: buildPrChatTopic({ threads, checks }) });
    router.push(chatPagePath(workspaceName));
  };

  if (isLoading) return <StatusText>Loading pull requests…</StatusText>;

  if (error) {
    return (
      <Callout variant="error">
        <p className="text-sm font-medium">Could not read pull requests</p>
        <StatusText className="mt-1">{String(error)}</StatusText>
      </Callout>
    );
  }

  const allLoaded = repos.every((r) => !r.isLoading);

  const renderPullRequest = (pr: WorkspacePullRequest) => {
    const threads = visibleThreads(pr);
    return (
      <Card variant="flush">
        <div className="flex flex-wrap items-center gap-2 border-b px-4 py-3">
          <PrStateBadge pr={pr} />
          <a
            href={pr.url}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1 text-sm hover:underline"
          >
            #{pr.number} {pr.title} <ExternalLink className="h-3 w-3" />
          </a>
          <PrChecksSummaryView
            checks={pr.checks}
            keyOf={(check) => checkKey(pr, check)}
            selectedKeys={selectedCheckKeys}
            onToggle={toggleCheck}
            disabled={isLocked(pr)}
            notes={notes}
            onNoteChange={setNote}
          />
          <span className="ml-auto text-xs text-muted-foreground">
            {pr.headRefName} → {pr.baseRefName} · {pr.threads.length} comment
            {pr.threads.length === 1 ? "" : "s"}
          </span>
        </div>

        {threads.length === 0 ? (
          <div className="px-4 py-3">
            <StatusText className="text-xs">
              {pr.threads.length === 0
                ? "No review comments on this PR."
                : "All comments on this PR are resolved or hidden."}
            </StatusText>
          </div>
        ) : (
          threads.map((thread) => (
            <PrReviewThreadRow
              key={thread.id}
              thread={thread}
              validation={validations[thread.id]}
              selected={selectedIds.has(thread.id)}
              onToggle={toggle}
              disabled={isLocked(pr)}
              note={notes[thread.id] ?? ""}
              onNoteChange={setNote}
            />
          ))
        )}
      </Card>
    );
  };

  return (
    <div className="space-y-4 pb-24">
      <WorkspaceSlackInbox workspaceName={workspaceName} />
      <PrEventTimeline workspaceName={workspaceName} />
      <div className="flex items-center justify-between">
        <div>
          <h2 className="text-sm font-medium">
            {pullRequests.length} pull request{pullRequests.length === 1 ? "" : "s"}
          </h2>
          <StatusText className="text-xs">
            The PR on each repository&apos;s workspace branch.
          </StatusText>
        </div>
        <div className="flex items-center gap-2">
          {/* In the header rather than the action bar: the bar only appears once
              something is selected, and selecting all is what you want first. */}
          {totalVisible > 0 && (
            <Button variant="ghost" onClick={selectAllVisible} disabled={isRunning}>
              Select all shown
            </Button>
          )}
          {resolvedCount > 0 && (
            <Button variant="ghost" onClick={() => setShowResolved((v) => !v)}>
              {showResolved ? "Hide" : "Show"} {resolvedCount} resolved
            </Button>
          )}
          {pullRequests.length > 1 && (
            <Button
              variant="ghost"
              onClick={() => {
                for (const pr of pullRequests) window.open(pr.url, "_blank", "noopener,noreferrer");
              }}
            >
              <ExternalLink className="h-3 w-3" /> Open all {pullRequests.length} PRs
            </Button>
          )}
          <Button variant="outline" onClick={() => refresh()}>
            <RefreshCw className="h-3 w-3" /> Refresh
          </Button>
        </div>
      </div>

      {repos.length === 0 ? (
        <StatusText>This workspace has no repositories.</StatusText>
      ) : (
        <div className="grid gap-4 md:grid-cols-[minmax(14rem,22rem)_1fr]">
          <nav aria-label="Repositories" className="space-y-1 md:sticky md:top-4 md:self-start">
            {repos.map((repo) => (
              <RepoNavItem
                key={repo.repoPath}
                repo={repo}
                showResolved={showResolved}
                onSelect={() =>
                  sectionEls.current.get(repo.repoPath)?.scrollIntoView({ block: "start" })
                }
              />
            ))}
          </nav>

          <div className="min-w-0 space-y-6">
            {allLoaded && pullRequests.length === 0 && (
              <Card variant="dashed">
                <StatusText>
                  No pull request found on any of this workspace&apos;s branches yet. Run Create PR
                  from the operations panel first.
                </StatusText>
              </Card>
            )}
            {repos.map((repo) => (
              <section
                key={repo.repoPath}
                ref={(el) => {
                  if (el) sectionEls.current.set(repo.repoPath, el);
                  else sectionEls.current.delete(repo.repoPath);
                }}
                aria-label={repo.repoName}
                className="scroll-mt-4 space-y-2"
              >
                <p className="flex items-baseline gap-2 text-sm font-medium">
                  <span className="truncate" title={repo.repoPath}>
                    {repo.repoName}
                  </span>
                  {repo.readAt && (
                    <time
                      dateTime={repo.readAt}
                      className="shrink-0 text-xs font-normal text-muted-foreground"
                      title="When this was read from GitHub. Refresh reads it again."
                    >
                      read {new Date(repo.readAt).toLocaleString()}
                    </time>
                  )}
                </p>
                {repo.isLoading && !repo.pr && !repo.problem ? (
                  <StatusText className="text-xs">Loading pull request…</StatusText>
                ) : (
                  <>
                    {/* "No PR yet" and "`gh` failed" read the same from a distance,
                        so the reason is shown verbatim. */}
                    {repo.problem && (
                      <StatusText className="text-xs">{repo.problem.reason}</StatusText>
                    )}
                    {repo.pr && renderPullRequest(repo.pr)}
                  </>
                )}
              </section>
            ))}
          </div>
        </div>
      )}

      {/* Action bar. Sticky so a selection made at the top of a long PR can be
          acted on without scrolling back. */}
      {selectedCount > 0 && (
        <div className="fixed inset-x-0 bottom-0 z-10 border-t bg-background/95 px-4 py-3 backdrop-blur">
          <div className="mx-auto flex max-w-5xl flex-wrap items-center gap-3">
            <span className="text-sm font-medium">{selectionLabel}</span>
            {/* The scope is otherwise invisible — nothing on the page says which
                worktrees the run will touch. */}
            {scopedRepo && (
              <StatusText className="text-xs">· {scopedRepo} only</StatusText>
            )}
            <Button
              variant="ghost"
              onClick={() => {
                setSelectedIds(new Set());
                setSelectedCheckKeys(new Set());
              }}
            >
              Clear
            </Button>
            <div className="ml-auto flex items-center gap-2">
              {/* Not gated on a running operation: the chat it opens reads the
                  code and waits, changing nothing until asked. */}
              <Button
                variant="outline"
                onClick={handleChat}
                title="Start a chat about the selection, to talk it through before deciding"
              >
                <MessageSquare className="h-4 w-4" />
                Chat
              </Button>
              <Button
                variant="secondary"
                disabled={isRunning || selectedIds.size === 0}
                onClick={handleValidate}
                title={
                  selectedIds.size === 0
                    ? "Validate reads review comments — a failing check has no comment to interpret"
                    : "Have an agent work out what each comment is asking for and whether it holds"
                }
              >
                Validate
              </Button>
              <Button
                variant="primary"
                disabled={triageBusy || isReadingLogs}
                onClick={handleTriage}
                title="Plan and implement the selection, then reply on the PR"
              >
                {isReadingLogs ? "Reading CI logs…" : "Triage"}
              </Button>
            </div>
            {isRunning && (
              <StatusText className="w-full text-xs">
                An operation is running on this workspace. Validate waits for it to finish, and so does
                Triage when it touches the same repository.
              </StatusText>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

function PrStateBadge({ pr }: { pr: WorkspacePullRequest }) {
  // GitHub keeps isDraft on a draft PR after it is closed or merged.
  const isDraft = pr.isDraft && pr.state === "OPEN";
  return (
    <StatusBadge
      label={isDraft ? "draft" : pr.state.toLowerCase()}
      variant={
        isDraft
          ? "muted"
          : pr.state === "OPEN"
            ? "op-running"
            : pr.state === "MERGED"
              ? "op-completed"
              : "op-failed"
      }
      shape="square"
    />
  );
}

function RepoNavItem({
  repo,
  showResolved,
  onSelect,
}: {
  repo: RepoPullRequestState;
  showResolved: boolean;
  onSelect: () => void;
}) {
  const { pr } = repo;
  const comments = pr ? pr.threads.filter((t) => showResolved || !t.isResolved).length : 0;
  const failing = pr ? pr.checks.counts.failure : 0;
  return (
    <button
      type="button"
      onClick={onSelect}
      className="flex w-full items-center gap-1.5 rounded-md border bg-card px-2 py-2 text-left hover:bg-accent"
    >
      <span className="min-w-0 flex-1 truncate text-sm font-medium" title={repo.repoPath}>
        {repo.repoName}
      </span>
      {repo.isLoading && !pr && !repo.problem ? (
        <Spinner className="shrink-0 text-muted-foreground" />
      ) : pr ? (
        <>
          {failing > 0 && (
            <span className="shrink-0 text-xs text-red-500" title="Failing checks">
              ✕{failing}
            </span>
          )}
          <span className="inline-flex shrink-0 items-center gap-0.5 text-xs text-muted-foreground" title="Comments">
            <MessageSquare className="h-3 w-3" />
            {comments}
          </span>
          <PrStateBadge pr={pr} />
        </>
      ) : (
        <span className="shrink-0 text-xs text-muted-foreground">no PR</span>
      )}
    </button>
  );
}
