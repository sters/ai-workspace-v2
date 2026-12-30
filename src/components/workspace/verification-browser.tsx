import { useState } from "react";
import { useRouter, useSearchParams } from "@/lib/router/navigation";
import { MessageSquare, Play } from "lucide-react";
import { useRunningOperations } from "@/hooks/use-running-operations";
import { useStartAndNavigate } from "@/hooks/use-start-and-navigate";
import { chatPagePath, stashChatHandoff } from "@/lib/chat-handoff";
import { useArtifactFile, useArtifacts } from "@/hooks/use-workspace";
import { Button } from "../shared/buttons/button";
import { Card } from "../shared/containers/card";
import { MarkdownRenderer } from "../shared/content/markdown-renderer";
import { StatusText } from "../shared/feedback/status-text";
import { SnippetPicker } from "../shared/forms/snippet-picker";
import { Textarea } from "../shared/forms/textarea";
import { cn, formatReviewTimestamp } from "@/lib/utils";

const REPORT_PATH = /^verification\/(\d{8}-\d{6})\/report\.md$/;

/**
 * The workspace's verification reports, newest first, each written by a
 * `verify` operation into `artifacts/verification/<timestamp>/`. Laid out like
 * Artifacts — the reports on the left, the selected one on the right — with
 * the selection in `?report=`.
 */
export function VerificationBrowser({ workspaceName }: { workspaceName: string }) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { entries, isLoading } = useArtifacts(workspaceName);
  const reports = entries
    .flatMap((e) => (e.isDir ? [] : (REPORT_PATH.exec(e.path)?.slice(1, 2) ?? [])))
    .sort()
    .reverse();
  const selected = searchParams.get("report") ?? reports[0] ?? null;
  const { file, error: fileError } = useArtifactFile(
    workspaceName,
    selected ? `verification/${selected}/report.md` : null,
  );

  const select = (ts: string) => {
    router.replace(`/workspace/${encodeURIComponent(workspaceName)}/verify?report=${encodeURIComponent(ts)}`, {
      scroll: false,
    });
  };

  if (isLoading && entries.length === 0) return <StatusText>Loading...</StatusText>;

  return (
    <div className="grid gap-4 md:grid-cols-[minmax(14rem,20rem)_1fr]">
      <div className="space-y-4">
        <VerifyForm workspaceName={workspaceName} />
        {reports.length > 0 && (
          <Card variant="flush" className="h-fit overflow-hidden py-1">
            <ul className="text-sm">
              {reports.map((ts) => (
                <li key={ts}>
                  <button
                    type="button"
                    onClick={() => select(ts)}
                    className={cn(
                      "flex w-full items-center px-3 py-1.5 text-left hover:bg-accent",
                      ts === selected && "bg-accent font-medium",
                    )}
                  >
                    {formatReviewTimestamp(ts)}
                  </button>
                </li>
              ))}
            </ul>
          </Card>
        )}
      </div>

      <div className="min-w-0">
        {selected && file ? (
          <Card className="space-y-2">
            <div className="flex justify-end">
              <ReportChatButton workspaceName={workspaceName} report={selected} />
            </div>
            <MarkdownRenderer
              content={file.content}
              resolveImageSrc={(src) =>
                `/api/workspaces/${encodeURIComponent(workspaceName)}/artifacts/file?raw=1&path=${encodeURIComponent(`verification/${selected}/${src}`)}`
              }
            />
          </Card>
        ) : selected ? (
          <StatusText variant={fileError ? "error" : undefined}>
            {fileError ? "Could not load the report." : "Loading..."}
          </StatusText>
        ) : (
          <StatusText>
            No verification reports yet. Verify runs the change and reports what it did and saw, asking you only for
            what it cannot do itself.
          </StatusText>
        )}
      </div>
    </div>
  );
}

function appendSnippet(text: string, snippet: string): string {
  return text.trim() ? `${text}\n\n${snippet}` : snippet;
}

/**
 * The opening instruction of a chat about one verification report: the
 * session reads the report and answers about it, and running the check again
 * or changing code waits until the person asks.
 */
function reportChatPrompt(report: string, text: string): string {
  return [
    `Read the verification report \`artifacts/verification/${report}/report.md\` (and the screenshots beside it that it refers to), then ${text.trim() ? "answer me about it:" : "summarise briefly what it found and wait for me."} Running the check again or changing code waits until I ask.`,
    ...(text.trim() ? ["", text.trim()] : []),
  ].join("\n");
}

/** Chat about the report on screen, with an optional question asked in a modal first. */
function ReportChatButton({ workspaceName, report }: { workspaceName: string; report: string }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const start = () => {
    stashChatHandoff(workspaceName, { startPrompt: reportChatPrompt(report, text) });
    router.push(chatPagePath(workspaceName));
  };
  return (
    <>
      <Button variant="secondary" onClick={() => setOpen(true)}>
        <MessageSquare className="h-4 w-4" />
        Chat about this
      </Button>
      {open && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
          onClick={(e) => e.target === e.currentTarget && setOpen(false)}
          onKeyDown={(e) => e.key === "Escape" && setOpen(false)}
        >
          <div role="dialog" aria-modal="true" aria-label="Chat about this report" className="w-full max-w-lg">
            <Card className="space-y-3 bg-background shadow-lg">
              <p className="text-sm font-medium">Chat about this report</p>
              <Textarea
                autoFocus
                value={text}
                onChange={(e) => setText(e.target.value)}
                placeholder="What to ask about it (optional). Empty starts with a short summary of what it found."
                rows={4}
              />
              <div className="flex justify-end gap-2">
                <Button variant="ghost" onClick={() => setOpen(false)}>
                  Cancel
                </Button>
                <Button onClick={start}>
                  <MessageSquare className="h-4 w-4" />
                  Start chat
                </Button>
              </div>
            </Card>
          </div>
        </div>
      )}
    </>
  );
}

function VerifyForm({ workspaceName }: { workspaceName: string }) {
  const startAndNavigate = useStartAndNavigate(workspaceName);
  const { isWorkspaceRunning } = useRunningOperations();
  const [instruction, setInstruction] = useState("");
  return (
    <Card className="space-y-2">
      <div className="flex items-center justify-between gap-2">
        <p className="text-sm font-medium">Verify</p>
        <SnippetPicker kind="verify" onInsert={(content) => setInstruction((v) => appendSnippet(v, content))} />
      </div>
      <Textarea
        value={instruction}
        onChange={(e) => setInstruction(e.target.value)}
        placeholder="Optional: what to check, or how (e.g. which environment). Without it, the README's acceptance criteria."
        rows={3}
      />
      <div className="flex flex-wrap gap-2">
        <Button
          disabled={isWorkspaceRunning(workspaceName)}
          onClick={async () => {
            if (await startAndNavigate("verify", { workspace: workspaceName, instruction })) setInstruction("");
          }}
        >
          <Play className="h-3.5 w-3.5" />
          Verify with Claude
        </Button>
      </div>
    </Card>
  );
}
