import { useState } from "react";
import { ExternalLink } from "lucide-react";
import Link from "@/lib/router/link";
import { useRouter } from "@/lib/router/navigation";
import { Button } from "@/components/shared/buttons/button";
import { Card } from "@/components/shared/containers/card";
import { Spinner } from "@/components/shared/feedback/spinner";
import { StatusText } from "@/components/shared/feedback/status-text";
import { Textarea } from "@/components/shared/forms/textarea";
import { apiError, postJson, type InboxListItem } from "@/hooks/use-inbox";
import { chatPagePath, stashChatHandoff } from "@/lib/chat-handoff";
import { cn } from "@/lib/utils";
import { slackTextParts } from "@/lib/inbox/slack-text";
import type { InboxEntry, InboxReason, InboxSource } from "@/types/inbox";
import { whilePending } from "@/lib/while-pending";

/** Entries shown before "Show all". */
const COLLAPSED_ENTRIES = 3;
/** A PR entry's trailing lines shown before "Show earlier lines". */
const COLLAPSED_PR_LINES = 8;

/** The PR item's actions on its open comments; each starts an operation and stays on the page. */
const PR_ACTIONS = {
  check: { title: "Ask a small model whether these comments were already answered or fixed", started: "Check started" },
  validate: {
    title: "Judge each open comment against the code; the verdicts show here",
    started: "Validation started",
  },
  triage: { title: "Plan and fix the open comments and failing CI in one autonomous run", started: "Triage started" },
} as const;

export const STATUS_LABELS = { open: "TODO", in_progress: "InProgress", done: "DONE" } as const;

export const SOURCE_LABELS: Record<InboxSource, { label: string; className: string }> = {
  slack: { label: "Slack", className: "bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300" },
  pr: { label: "PR", className: "bg-violet-100 text-violet-800 dark:bg-violet-950 dark:text-violet-300" },
};

function SlackText({ text }: { text: string }) {
  return (
    <>
      {slackTextParts(text).map((part, i) =>
        "href" in part ? (
          <a key={i} href={part.href} target="_blank" rel="noreferrer" className="underline">
            {part.label}
          </a>
        ) : (
          <span key={i}>{part.text}</span>
        ),
      )}
    </>
  );
}

function formatTime(iso: string): string {
  return new Date(iso).toLocaleString();
}

function reasonText(r: InboxReason): string {
  return r.kind === "ci-failing" ? `CI failing on ${r.repoName}` : `Conflicts with the base branch on ${r.repoName}`;
}

/** The conversation as a chat's opening topic: where it is, then each message. */
export function inboxChatTopic(item: InboxListItem): string {
  return [
    `Slack conversation ${item.title}${item.url ? ` (${item.url})` : ""}:`,
    "",
    ...item.entries.map((e) => `- ${e.authorName ?? e.author ?? "someone"}: ${e.body}`),
  ].join("\n");
}

function EntryRow({ entry, slack }: { entry: InboxEntry; slack: boolean }) {
  const [expanded, setExpanded] = useState(false);
  const lines = entry.body.split("\n");
  const foldable = slack ? 0 : Math.max(0, lines.length - COLLAPSED_PR_LINES);
  const folded = expanded ? 0 : foldable;
  const body = folded ? lines.slice(folded).join("\n") : entry.body;
  return (
    <li className={cn("text-xs", entry.state === "done" && "text-muted-foreground")}>
      <div className="flex flex-wrap items-center gap-x-2">
        <span className="font-medium">{entry.authorName ?? entry.author ?? "unknown"}</span>
        <span className="text-muted-foreground">{formatTime(entry.occurredAt)}</span>
        {entry.state !== "open" && <span className="text-muted-foreground">· {STATUS_LABELS[entry.state]}</span>}
        {entry.url && (
          <a
            href={entry.url}
            target="_blank"
            rel="noreferrer"
            aria-label="Open message"
            className="text-muted-foreground hover:text-foreground"
          >
            <ExternalLink className="h-3 w-3" />
          </a>
        )}
      </div>
      {foldable > 0 && (
        <Button variant="ghost" onClick={() => setExpanded(!expanded)}>
          {expanded ? "Fold earlier lines" : `Show ${foldable} earlier lines`}
        </Button>
      )}
      {entry.body && (
        <p className="mt-0.5 whitespace-pre-wrap break-words">{slack ? <SlackText text={entry.body} /> : body}</p>
      )}
      {entry.note && <p className="mt-0.5 text-muted-foreground">{entry.note}</p>}
    </li>
  );
}

export function InboxItemCard({
  item,
  canReply,
  reactions = [],
  onChanged,
}: {
  item: InboxListItem;
  /** A user token is configured, so a reply can be posted as the user. */
  canReply: boolean;
  /** Emoji names that react as the user to the latest message and mark the item done. */
  reactions?: string[];
  onChanged: () => void;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [showAll, setShowAll] = useState(false);
  const [reply, setReply] = useState(item.draft ?? "");
  const [replying, setReplying] = useState(Boolean(item.draft));
  const [shownDraft, setShownDraft] = useState(item.draft);
  const [started, setStarted] = useState<{ label: string; operationId: string } | null>(null);

  // A new draft opens the reply box with it once; closing the box keeps it closed until the next draft.
  if (item.draft && item.draft !== shownDraft) {
    setShownDraft(item.draft);
    setReply(item.draft);
    setReplying(true);
  }

  async function run(label: string, url: string, body: object, after?: (data: unknown) => void): Promise<void> {
    setError(null);
    await whilePending(
      (pending) => setBusy(pending ? label : null),
      async () => {
        const res = await postJson(url, body);
        if (!res.ok) {
          setError(apiError(res));
          return;
        }
        after?.(res.data);
        onChanged();
      },
    );
  }

  const resolve = (as: "done" | "dismissed") => run(as, "/api/inbox/resolve", { itemId: item.id, as });

  async function ensureWorkspace(): Promise<string | null> {
    if (item.workspace) return item.workspace;
    let created: string | null = null;
    await run("workspace", "/api/inbox/workspace", { itemId: item.id }, (data) => {
      created = (data as { workspace?: string }).workspace ?? null;
    });
    return created;
  }

  async function openChat() {
    const workspace = await ensureWorkspace();
    if (!workspace) return;
    stashChatHandoff(workspace, { discussion: inboxChatTopic(item) });
    router.push(chatPagePath(workspace));
  }

  const prAction = (action: keyof typeof PR_ACTIONS) =>
    run(action, "/api/inbox/pr-action", { itemId: item.id, action }, (data) => {
      setStarted({ label: PR_ACTIONS[action].started, operationId: (data as { id: string }).id });
    });

  const entries = showAll ? item.entries : item.entries.slice(-COLLAPSED_ENTRIES);
  const hidden = item.entries.length - entries.length;
  const isSlack = item.source === "slack";
  const prWorkspace = !isSlack && item.status !== "done" ? item.workspace : null;
  const hasOpenComments = item.entries.some((e) => e.state === "open" && e.url);
  const hasFailingCi = item.reasons.some((r) => r.kind === "ci-failing");

  return (
    <Card className="space-y-2 text-sm">
      <div className="flex flex-wrap items-baseline gap-x-2">
        <span className="rounded border px-1.5 py-0.5 text-xs font-medium">{STATUS_LABELS[item.status]}</span>
        <span className={cn("rounded px-1.5 py-0.5 text-xs font-medium", SOURCE_LABELS[item.source].className)}>
          {SOURCE_LABELS[item.source].label}
        </span>
        {item.url ? (
          isSlack ? (
            <a href={item.url} target="_blank" rel="noreferrer" className="font-semibold hover:underline">
              {item.title}
            </a>
          ) : (
            <Link href={item.url} className="font-semibold hover:underline">
              {item.title}
            </Link>
          )
        ) : (
          <span className="font-semibold">{item.title}</span>
        )}
        {isSlack && item.workspace && (
          <Link
            href={`/workspace/${encodeURIComponent(item.workspace)}`}
            className="text-xs text-muted-foreground hover:underline"
          >
            in {item.workspace}
          </Link>
        )}
      </div>

      {item.reasons.length > 0 && (
        <ul className="text-xs text-amber-700 dark:text-amber-400">
          {item.reasons.map((r) => (
            <li key={`${r.kind}:${r.repoName}`}>{reasonText(r)}</li>
          ))}
        </ul>
      )}

      {hidden > 0 && (
        <Button variant="ghost" onClick={() => setShowAll(true)}>
          Show {hidden} earlier
        </Button>
      )}
      <ul className="space-y-1.5">
        {entries.map((e) => (
          <EntryRow key={e.id} entry={e} slack={isSlack} />
        ))}
      </ul>

      {isSlack && (item.drafting || item.draftFailed || replying) && (
        <div className="space-y-1.5">
          {item.drafting && (
            <StatusText>
              <Spinner className="mr-1 inline h-3 w-3" /> Drafting a reply…
            </StatusText>
          )}
          {item.draftFailed && <StatusText variant="error">The draft failed; see Operations.</StatusText>}
          {replying && (
            <>
              <Textarea aria-label="Reply" value={reply} onChange={(e) => setReply(e.target.value)} rows={4} />
              <div className="flex flex-wrap gap-2">
                <Button
                  disabled={!canReply || !reply.trim() || busy !== null}
                  title={canReply ? "Post this as you in the conversation" : "Set slack.userToken to send replies"}
                  onClick={() =>
                    void run("send", "/api/inbox/reply", { itemId: item.id, text: reply }, () => setReplying(false))
                  }
                >
                  {busy === "send" ? "Sending…" : "Send as you"}
                </Button>
                <Button variant="outline-muted" onClick={() => setReplying(false)}>
                  Close
                </Button>
              </div>
            </>
          )}
        </div>
      )}

      {error && <StatusText variant="error">{error}</StatusText>}
      {started && prWorkspace && (
        <StatusText>
          <Link
            href={`/workspace/${encodeURIComponent(prWorkspace)}/operations?operationId=${encodeURIComponent(started.operationId)}`}
            className="underline"
          >
            {started.label}
          </Link>
        </StatusText>
      )}

      <div className="flex flex-wrap gap-2">
        {isSlack && (
          <>
            <Button
              variant="outline"
              disabled={busy !== null || item.drafting}
              onClick={() => void run("draft", "/api/operations/draft-inbox-reply", { itemId: item.id })}
            >
              Draft a reply
            </Button>
            {!replying && (
              <Button variant="outline" onClick={() => setReplying(true)}>
                Reply
              </Button>
            )}
            {!item.workspace && (
              <Button variant="outline" disabled={busy !== null} onClick={() => void ensureWorkspace()}>
                {busy === "workspace" ? "Creating…" : "Create workspace"}
              </Button>
            )}
            <Button variant="outline" disabled={busy !== null} onClick={() => void openChat()}>
              Chat
            </Button>
          </>
        )}
        {prWorkspace && (
          <>
            {hasOpenComments && (
              <>
                <Button
                  variant="outline"
                  disabled={busy !== null}
                  title={PR_ACTIONS.check.title}
                  onClick={() => void prAction("check")}
                >
                  Check if needed
                </Button>
                <Button
                  variant="outline"
                  disabled={busy !== null}
                  title={PR_ACTIONS.validate.title}
                  onClick={() => void prAction("validate")}
                >
                  Validate
                </Button>
              </>
            )}
            {(hasOpenComments || hasFailingCi) && (
              <Button
                variant="outline"
                disabled={busy !== null}
                title={PR_ACTIONS.triage.title}
                onClick={() => void prAction("triage")}
              >
                {busy === "triage" ? "Reading the PRs…" : "Triage"}
              </Button>
            )}
          </>
        )}
        {item.status !== "done" && (
          <>
            {isSlack && canReply && reactions.length > 0 && (
              <select
                aria-label="React as you and mark done"
                title="React to the latest message as you and mark done"
                value=""
                disabled={busy !== null}
                onChange={(e) => void run("react", "/api/inbox/react", { itemId: item.id, reaction: e.target.value })}
                className="rounded-md border bg-background px-2 py-1.5 text-sm"
              >
                <option value="" disabled>
                  {busy === "react" ? "Reacting…" : "React…"}
                </option>
                {reactions.map((name) => (
                  <option key={name} value={name}>
                    :{name}:
                  </option>
                ))}
              </select>
            )}
            <Button variant="outline-muted" disabled={busy !== null} onClick={() => void resolve("done")}>
              Done
            </Button>
            <Button variant="outline-muted" disabled={busy !== null} onClick={() => void resolve("dismissed")}>
              Dismiss
            </Button>
          </>
        )}
      </div>
    </Card>
  );
}
