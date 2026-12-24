import { InboxItemCard } from "@/components/inbox/inbox-item-card";
import { useInbox } from "@/hooks/use-inbox";

/** The open Slack conversations linked to this workspace from the inbox, above its pull requests. */
export function WorkspaceSlackInbox({ workspaceName }: { workspaceName: string }) {
  const { data, mutate } = useInbox({ workspace: workspaceName });
  const items = Array.isArray(data?.items) ? data.items.filter((i) => i.source === "slack") : [];
  if (items.length === 0) return null;
  return (
    <section className="space-y-2">
      <h2 className="text-sm font-medium">Slack conversations</h2>
      {items.map((item) => (
        <InboxItemCard
          key={item.id}
          item={item}
          canReply={data?.slack.canReply ?? false}
          reactions={data?.slack.reactions}
          onChanged={() => void mutate()}
        />
      ))}
    </section>
  );
}
