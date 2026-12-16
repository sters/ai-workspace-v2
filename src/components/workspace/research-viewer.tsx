import { useState } from "react";
import { useSWRConfig } from "swr";
import Link from "@/lib/router/link";
import { MessageSquare } from "lucide-react";
import { chatPagePath, stashChatHandoff } from "@/lib/chat-handoff";
import { postJson, refusalReason } from "@/lib/api";
import { withResearchContext } from "@/lib/task-description";
import { InitSplitButton } from "../operation/init-split-button";
import { MarkdownRenderer } from "../shared/content/markdown-renderer";
import { cardVariants } from "../shared/containers/card";
import { StatusText } from "../shared/feedback/status-text";
import type { OperationType } from "@/types/operation";

/**
 * Starts a new workspace that implements part of these results. The summary
 * rides along in the description, so the request can point into it
 * ("finding 1") without restating it.
 */
function ImplementFromResearch({ workspaceName, summary }: { workspaceName: string; summary: string }) {
  const { mutate } = useSWRConfig();
  const [request, setRequest] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [started, setStarted] = useState(false);

  const start = async (type: OperationType, body: Record<string, string>) => {
    setError(null);
    setStarted(false);
    const res = await postJson(`/api/operations/${type}`, body);
    if (!res.ok) {
      setError(refusalReason(res.error));
      return;
    }
    setRequest("");
    setStarted(true);
    mutate((key) => typeof key === "string" && key.startsWith("/api/operations"), undefined, {
      revalidate: true,
    });
  };

  return (
    <div className={cardVariants("flush", "space-y-2 px-4 py-3")}>
      <label htmlFor="research-implement" className="block text-xs font-medium">
        Implement from these results
      </label>
      <textarea
        id="research-implement"
        value={request}
        onChange={(e) => {
          setRequest(e.target.value);
          setStarted(false);
        }}
        placeholder="e.g., 調査結果1について workspace をつくって実装して"
        className="w-full rounded-md border bg-background px-2 py-1.5 text-sm"
        rows={3}
      />
      <p className="text-xs text-muted-foreground">
        Creates a new workspace from this request, with the research summary appended for context.
      </p>
      <InitSplitButton
        description={withResearchContext(request, { workspace: workspaceName, summary })}
        start={start}
      />
      {error && <StatusText variant="error">Failed to start: {error}</StatusText>}
      {started && <StatusText>Started — follow it under Operations.</StatusText>}
    </div>
  );
}

export function ResearchViewer({
  workspaceName,
  summary,
  files,
}: {
  workspaceName: string;
  summary: string;
  files: { name: string; content: string }[];
}) {
  if (!summary && files.length === 0) {
    return <StatusText>No research report found.</StatusText>;
  }

  return (
    <div className="space-y-4">
      {summary && (
        <div>
          <div className="mb-2 flex items-center justify-end">
            <Link
              href={chatPagePath(workspaceName)}
              onClick={() => stashChatHandoff(workspaceName, { researchChat: true })}
              className="inline-flex items-center gap-1.5 rounded-md border px-3 py-1.5 text-sm font-medium hover:bg-accent"
            >
              <MessageSquare className="h-4 w-4" />
              Chat about this
            </Link>
          </div>
          <MarkdownRenderer content={summary} />
        </div>
      )}
      {summary && <ImplementFromResearch workspaceName={workspaceName} summary={summary} />}
      {files.length > 0 && (
        <div className="space-y-4">
          {files.map((f) => (
            <details key={f.name} className={cardVariants("flush")}>
              <summary className="cursor-pointer px-4 py-2 font-medium hover:bg-accent">
                {f.name}
              </summary>
              <div className="border-t px-4 py-3">
                <MarkdownRenderer content={f.content} />
              </div>
            </details>
          ))}
        </div>
      )}
    </div>
  );
}
