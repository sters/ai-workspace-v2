import { useState } from "react";
import { InboxItemCard } from "@/components/inbox/inbox-item-card";
import { Callout } from "@/components/shared/containers/callout";
import { PageHeader } from "@/components/shared/feedback/page-header";
import { StatusText } from "@/components/shared/feedback/status-text";
import { useDocumentTitle } from "@/hooks/use-document-title";
import { useInbox } from "@/hooks/use-inbox";

export default function InboxPage() {
  useDocumentTitle("Inbox");
  const [includeDone, setIncludeDone] = useState(false);
  const { data, error, isLoading, mutate } = useInbox({ includeDone });
  const items = data?.items ?? [];

  return (
    <div className="space-y-4">
      <PageHeader
        title="Inbox"
        description="What needs you, from Slack and your workspaces' pull requests, newest first. Your own reply on Slack, or GitHub settling a comment, closes it; replies in your threads and messages to everyone are let go after three days."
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

      <div className="space-y-2">
        {items.map((item) => (
          <InboxItemCard key={item.id} item={item} canReply={data?.slack.canReply ?? false} onChanged={() => void mutate()} />
        ))}
      </div>
    </div>
  );
}
