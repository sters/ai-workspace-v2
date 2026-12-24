import { useMemo, useState } from "react";
import { InboxItemCard, SOURCE_LABELS, STATUS_LABELS } from "@/components/inbox/inbox-item-card";
import { Callout } from "@/components/shared/containers/callout";
import { PageHeader } from "@/components/shared/feedback/page-header";
import { StatusText } from "@/components/shared/feedback/status-text";
import { Input } from "@/components/shared/forms/input";
import { useDocumentTitle } from "@/hooks/use-document-title";
import { useInbox } from "@/hooks/use-inbox";
import { filterInboxItems } from "@/lib/inbox/filter";
import { cn } from "@/lib/utils";
import type { InboxEntryState, InboxSource } from "@/types/inbox";

const STATUSES: InboxEntryState[] = ["open", "in_progress", "done"];
const SOURCES: InboxSource[] = ["slack", "pr"];

function toggled<T>(set: ReadonlySet<T>, value: T): Set<T> {
  const next = new Set(set);
  if (next.has(value)) next.delete(value);
  else next.add(value);
  return next;
}

function Chip({ label, pressed, onClick }: { label: string; pressed: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      aria-pressed={pressed}
      onClick={onClick}
      className={cn(
        "rounded-full border px-2.5 py-0.5 text-xs font-medium",
        pressed ? "bg-accent text-foreground" : "text-muted-foreground hover:bg-accent",
      )}
    >
      {label}
    </button>
  );
}

export default function InboxPage() {
  useDocumentTitle("Inbox");
  const [statuses, setStatuses] = useState<ReadonlySet<InboxEntryState>>(new Set(["open", "in_progress"]));
  const [sources, setSources] = useState<ReadonlySet<InboxSource>>(new Set(SOURCES));
  const [query, setQuery] = useState("");
  const { data, error, isLoading, mutate } = useInbox({ includeDone: statuses.has("done") });
  const items = useMemo(
    () => filterInboxItems(data?.items ?? [], { statuses, sources, query }),
    [data, statuses, sources, query],
  );

  return (
    <div className="space-y-4">
      <PageHeader title="Inbox" />

      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <div className="flex gap-1.5" role="group" aria-label="Status">
          {STATUSES.map((s) => (
            <Chip
              key={s}
              label={STATUS_LABELS[s]}
              pressed={statuses.has(s)}
              onClick={() => setStatuses((prev) => toggled(prev, s))}
            />
          ))}
        </div>
        <div className="flex gap-1.5" role="group" aria-label="Category">
          {SOURCES.map((s) => (
            <Chip
              key={s}
              label={SOURCE_LABELS[s].label}
              pressed={sources.has(s)}
              onClick={() => setSources((prev) => toggled(prev, s))}
            />
          ))}
        </div>
        <Input
          type="search"
          aria-label="Search"
          placeholder="Search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          className="w-64 max-w-full"
        />
      </div>

      {data && !data.slack.collecting && (
        <Callout variant="info" className="text-sm">
          Slack is not collected: set <code>slack.inboxUserId</code> (and <code>slack.userToken</code> to draft and send
          replies) in config.yml.
        </Callout>
      )}
      {data && data.gaps.length > 0 && (
        <Callout variant="info" className="text-xs">
          Slack messages were not received while aiw was down:{" "}
          {data.gaps
            .map((g) => `${new Date(g.startedAt).toLocaleString()} – ${new Date(g.endedAt).toLocaleString()}`)
            .join(", ")}
        </Callout>
      )}

      {isLoading && <StatusText>Loading...</StatusText>}
      {error && <StatusText variant="error">Failed to load the inbox.</StatusText>}
      {data && items.length === 0 && <StatusText>Nothing matches.</StatusText>}

      <div className="space-y-2">
        {items.map((item) => (
          <InboxItemCard
            key={item.id}
            item={item}
            canReply={data?.slack.canReply ?? false}
            reactions={data?.slack.reactions}
            onChanged={() => void mutate()}
          />
        ))}
      </div>
    </div>
  );
}
