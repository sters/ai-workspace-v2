import { useEffect } from "react";
import Link from "@/lib/router/link";
import useSWR from "swr";
import { useParams, usePathname, useRouter, useSearchParams } from "@/lib/router/navigation";
import { useWorkspace } from "@/hooks/use-workspace";
import { Card } from "@/components/shared/containers/card";
import { ProgressBar } from "@/components/shared/feedback/progress-bar";
import { StatusBadge } from "@/components/shared/feedback/status-badge";
import {
  ArchiveConfirm,
  RunningOperationNotice,
  WorkspaceManageButtons,
  useWorkspaceArchive,
} from "@/components/workspace/operation-panel";
import { WorkspaceSuggestions } from "@/components/workspace/pr-suggestions";
import { cn } from "@/lib/utils";
import { fetcher } from "@/lib/api";
import type { WorkspaceSlackThread } from "@/lib/chat-server/slack-thread";
import { VALID_AUTO_ACTIONS } from "@/lib/constants";
import { extractBatchParams, extractAutonomousParams } from "@/lib/batch-modes";

const BASE_TABS = [
  { label: "Overview", segment: "", href: "" },
  { label: "Memo", segment: "memo", href: "memo" },
  { label: "TODOs", segment: "todo", href: "todo" },
  { label: "Reviews", segment: "review", href: "review" },
  { label: "Pull Requests", segment: "pull-requests", href: "pull-requests" },
  { label: "Research", segment: "research", href: "research", taskType: "research" },
  { label: "Artifacts", segment: "artifacts", href: "artifacts" },
  { label: "Changes", segment: "changes", href: "changes" },
  { label: "Verify", segment: "verify", href: "verify" },
  { label: "History", segment: "history", href: "history" },
  { label: "Operations", segment: "operations", href: "operations" },
  { label: "Chat", segment: "chat", href: "chat/interactive" },
] as const;

export function WorkspaceLayoutContent({ children }: { children: React.ReactNode }) {
  const { name: decodedName } = useParams<{ name: string }>();
  // The URL path segment, for building this workspace's links.
  const name = encodeURIComponent(decodedName);
  const { workspace, isLoading, error, refresh } = useWorkspace(decodedName);
  const { data: slackData } = useSWR<{ slackThread: WorkspaceSlackThread | null }>(
    `/api/workspaces/${encodeURIComponent(decodedName)}/slack-thread`,
    fetcher,
  );
  const slackThread = slackData?.slackThread;
  const pathname = usePathname();
  const router = useRouter();
  const searchParams = useSearchParams();
  const { archive, reportError: reportArchiveError } = useWorkspaceArchive(workspace?.archived, () => refresh());

  // Redirect ?action= and ?operationId= to the Operations tab
  useEffect(() => {
    const action = searchParams.get("action");
    const opId = searchParams.get("operationId");
    const isOnOperations = pathname.endsWith("/operations");

    if (opId && !isOnOperations) {
      router.replace(`/workspace/${name}/operations?operationId=${encodeURIComponent(opId)}`, { scroll: false });
    } else if (action && VALID_AUTO_ACTIONS.has(action) && !isOnOperations) {
      const params = new URLSearchParams({ action });
      if (action === "batch") {
        Object.entries(extractBatchParams(searchParams)).forEach(([k, v]) => params.set(k, v));
      } else if (action === "autonomous") {
        Object.entries(extractAutonomousParams(searchParams)).forEach(([k, v]) => params.set(k, v));
      }
      router.replace(`/workspace/${name}/operations?${params.toString()}`, { scroll: false });
    }
  }, [searchParams, router, name, pathname]);

  // Redirect to dashboard when workspace disappears (e.g. after deletion). Any
  // other failed read, such as one made while aiw restarts, keeps the page and
  // what is being typed on it.
  const isGone = error instanceof Error && error.message === "HTTP 404";
  useEffect(() => {
    if (isGone) router.replace("/");
  }, [isGone, router]);

  if (isLoading) {
    return (
      <div className="animate-pulse space-y-4">
        <div className="h-8 w-1/3 rounded bg-muted" />
        <div className="h-64 rounded bg-muted" />
      </div>
    );
  }

  if (!workspace) {
    return (
      <div>
        <p className="mb-4 text-muted-foreground">
          {isGone ? "Workspace not found. Redirecting…" : "Could not load the workspace. Trying again…"}
        </p>
      </div>
    );
  }

  const basePath = `/workspace/${name}`;
  // Extract the segment after /workspace/[name]/
  const segments = pathname.replace(basePath, "").replace(/^\//, "");
  const activeSegment = segments.split("/")[0] || "";

  const tabs = BASE_TABS.filter((tab) => !("taskType" in tab) || tab.taskType === workspace.meta.taskType);

  return (
    <div>
      <div className="mb-4">
        <Link href="/" className="mb-2 inline-block text-sm text-muted-foreground hover:text-foreground">
          &larr; Back
        </Link>
        <div className="flex items-start justify-between gap-4">
          <div className="min-w-0">
            <h1 className="text-2xl font-bold">{workspace.meta.title}</h1>
            <p className="text-sm text-muted-foreground">{decodedName}</p>
          </div>
          <div className="flex shrink-0 items-center gap-2 whitespace-nowrap">
            {workspace.archived && (
              <span className="rounded bg-muted px-1.5 py-0.5 text-xs text-muted-foreground">Archived</span>
            )}
            {slackThread &&
              (slackThread.permalink ? (
                <a href={slackThread.permalink} target="_blank" rel="noopener noreferrer" title="Open the Slack thread">
                  <StatusBadge label="Slack" variant="slack" className="hover:underline" />
                </a>
              ) : (
                <StatusBadge label="Slack" variant="slack" title="Created from a Slack thread" />
              ))}
            <StatusBadge label={workspace.meta.taskType} />
            {workspace.meta.ticketId && (
              <span className="text-sm text-muted-foreground">{workspace.meta.ticketId}</span>
            )}
            <WorkspaceManageButtons
              workspaceName={decodedName}
              workspacePath={workspace.path}
              archived={workspace.archived}
              archive={archive}
              onArchiveError={reportArchiveError}
            />
          </div>
        </div>
      </div>

      <div className="mb-4 space-y-2">
        <ArchiveConfirm archive={archive} onError={reportArchiveError} />
        <Card className="space-y-1 py-2">
          <div className="flex items-center gap-4 text-sm">
            <span className="shrink-0">
              Overall Progress: {workspace.totalCompleted}/{workspace.totalItems} items
            </span>
            <span className="shrink-0 text-muted-foreground">{workspace.meta.repositories.length} repositories</span>
            <ProgressBar value={workspace.overallProgress} className="flex-1" />
          </div>
          <RunningOperationNotice workspaceName={decodedName} />
        </Card>
        {!workspace.archived && (
          <WorkspaceSuggestions
            workspaceName={decodedName}
            onArchive={() => void archive.toggle(decodedName).catch(reportArchiveError)}
          />
        )}
      </div>

      <div className="mb-4 flex border-b">
        {tabs.map((tab) => {
          const href = tab.href === "" ? basePath : `${basePath}/${tab.href}`;
          const isActive = tab.segment === "" ? activeSegment === "" : activeSegment === tab.segment;
          const cls = cn(
            "border-b-2 px-4 py-2 text-sm font-medium transition-colors",
            isActive
              ? "border-primary text-foreground"
              : "border-transparent text-muted-foreground hover:text-foreground",
          );
          return isActive ? (
            <span key={tab.segment} className={cls}>
              {tab.label}
            </span>
          ) : (
            <Link key={tab.segment} href={href} className={cls}>
              {tab.label}
            </Link>
          );
        })}
      </div>

      <div>{children}</div>
    </div>
  );
}
