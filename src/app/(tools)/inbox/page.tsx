import { useState } from "react";
import { InboxItemCard } from "@/components/inbox/inbox-item-card";
import { Callout } from "@/components/shared/containers/callout";
import { PageHeader } from "@/components/shared/feedback/page-header";
import { StatusText } from "@/components/shared/feedback/status-text";
import { useDocumentTitle } from "@/hooks/use-document-title";
import { useInbox, type InboxListItem } from "@/hooks/use-inbox";
import type { InboxSection } from "@/types/inbox";

const SECTIONS: { section: InboxSection; title: string; description: string }[] = [
  { section: "personal", title: "For you", description: "Mentions of you and direct messages." },
  { section: "pr", title: "Pull requests", description: "Review comments, failing CI and conflicts on your workspaces' PRs." },
  { section: "thread", title: "Your threads", description: "Replies in threads you wrote in. Let go after three days unanswered." },
  { section: "broadcast", title: "Everyone", description: "@here, @channel and your user groups. Let go after three days unanswered." },
];

export default function InboxPage() {
  useDocumentTitle("Inbox");
  const [includeDone, setIncludeDone] = useState(false);
  const { data, error, isLoading, mutate } = useInbox({ includeDone });
  const items = data?.items ?? [];
  const bySection = (section: InboxSection) => items.filter((i: InboxListItem) => i.section === section);

  return (
    <div className="space-y-4">
      <PageHeader
        title="Inbox"
        description="What needs you, from Slack and your workspaces' pull requests. Your own reply on Slack, or GitHub settling a comment, closes it."
        onRefresh={() => void mutate()}
        action={
          <label className="flex items-center gap-2 text-xs">
            <input type="checkbox" checked={includeDone} onChange={(e) => setIncludeDone(e.target.checked)} />
            Show done
          </label>
        }
      />

      {data && !data.slack.collecting && (
        <Callout variant="info" className="text-sm">
          Slack is not collected: set <code>slack.inboxUserId</code> (and <code>slack.userToken</code> to draft and send replies) in config.yml.
        </Callout>
      )}
      {data && data.gaps.length > 0 && (
        <Callout variant="info" className="text-xs">
          Slack messages were not received while aiw was down:{" "}
          {data.gaps.map((g) => `${new Date(g.startedAt).toLocaleString()} – ${new Date(g.endedAt).toLocaleString()}`).join(", ")}
        </Callout>
      )}

      {isLoading && <StatusText>Loading...</StatusText>}
      {error && <StatusText variant="error">Failed to load the inbox.</StatusText>}
      {data && items.length === 0 && <StatusText>Nothing needs you.</StatusText>}

      {SECTIONS.map(({ section, title, description }) => {
        const list = bySection(section);
        if (list.length === 0) return null;
        return (
          <section key={section} className="space-y-2">
            <div>
              <h2 className="font-semibold">
                {title} <span className="text-xs font-normal text-muted-foreground">({list.length})</span>
              </h2>
              <p className="text-xs text-muted-foreground">{description}</p>
            </div>
            {list.map((item) => (
              <InboxItemCard key={item.id} item={item} canReply={data?.slack.canReply ?? false} onChanged={() => void mutate()} />
            ))}
          </section>
        );
      })}
    </div>
  );
}
