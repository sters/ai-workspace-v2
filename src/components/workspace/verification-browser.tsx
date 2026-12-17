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
  const { file } = useArtifactFile(workspaceName, selected ? `verification/${selected}/report.md` : null);

  const select = (ts: string) => {
    router.replace(
      `/workspace/${encodeURIComponent(workspaceName)}/verify?report=${encodeURIComponent(ts)}`,
      { scroll: false },
    );
  };

  if (isLoading && entries.length === 0) return <StatusText>Loading...</StatusText>;

  return (
    <div className="grid gap-4 md:grid-cols-[minmax(14rem,20rem)_1fr]">
      <div className="space-y-4">
        <VerifyForm workspaceName={workspaceName} report={selected} />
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
          <Card>
            <MarkdownRenderer
              content={file.content}
              resolveImageSrc={(src) =>
                `/api/workspaces/${encodeURIComponent(workspaceName)}/artifacts/file?raw=1&path=${encodeURIComponent(`verification/${selected}/${src}`)}`
              }
            />
          </Card>
        ) : (
          <StatusText>
            No verification reports yet. Verify runs the change and reports what it did and saw, asking you only for what it cannot do itself.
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
 * The opening instruction of a chat started from the Verify tab: the person
 * checks the change together with the session instead of leaving it to the
 * operation, so the session runs the software and stops for what is theirs.
 */
function verifyChatPrompt(text: string, report: string | null): string {
  return [
    "Check this change with me in the running software: run it, look at what it actually does, and ask me for sign-ins, judgements and before any write to a shared environment. Change no code unless I ask.",
    "",
    text.trim(),
    ...(report ? ["", `The verification report I am looking at is \`artifacts/verification/${report}/report.md\`.`] : []),
  ].join("\n");
}

function VerifyForm({ workspaceName, report }: { workspaceName: string; report: string | null }) {
  const router = useRouter();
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
        placeholder="What to check, or how (e.g. which environment). Verify without it checks the README's acceptance criteria; Chat starts a conversation on it."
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
        <Button
          variant="secondary"
          disabled={!instruction.trim()}
          title="Start a chat on this text, to check the change together"
          onClick={() => {
            stashChatHandoff(workspaceName, { startPrompt: verifyChatPrompt(instruction, report) });
            router.push(chatPagePath(workspaceName));
          }}
        >
          <MessageSquare className="h-3.5 w-3.5" />
          Chat
        </Button>
      </div>
    </Card>
  );
}
