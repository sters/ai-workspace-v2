import useSWR from "swr";
import { PageHeader } from "@/components/shared/feedback/page-header";
import { StatusText } from "@/components/shared/feedback/status-text";
import { ListSettingsEditor } from "@/components/utilities/list-settings-editor";
import { useDocumentTitle } from "@/hooks/use-document-title";
import { apiError } from "@/hooks/use-inbox";
import { fetcher, putJson } from "@/lib/api";

export default function InboxReactionsPage() {
  useDocumentTitle("Inbox Reactions");
  const { data, error, mutate } = useSWR<{ reactions: string[] }>("/api/inbox/reactions", fetcher);

  return (
    <div>
      <PageHeader
        title="Inbox Reactions"
        description="Emoji a Slack inbox item offers to react with as you, marking it done. Names as in Slack, e.g. +1 or eyes; needs slack.userToken with reactions:write."
      />
      {error && <StatusText variant="error">Failed to load reactions.</StatusText>}
      {data && (
        <ListSettingsEditor
          key={data.reactions.join(" ")}
          columns={[{ key: "name", label: "Emoji name", placeholder: "eyes" }]}
          rows={data.reactions.map((name) => ({ name }))}
          onSave={async (rows) => {
            const res = await putJson("/api/inbox/reactions", {
              reactions: rows.map((r) => r.name).filter((n) => n.trim()),
            });
            if (!res.ok) return apiError(res);
            void mutate();
            return null;
          }}
        />
      )}
    </div>
  );
}
