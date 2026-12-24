import useSWR from "swr";
import { PageHeader } from "@/components/shared/feedback/page-header";
import { StatusText } from "@/components/shared/feedback/status-text";
import { ListSettingsEditor } from "@/components/utilities/list-settings-editor";
import { useDocumentTitle } from "@/hooks/use-document-title";
import { apiError } from "@/hooks/use-inbox";
import { fetcher, putJson } from "@/lib/api";
import type { Opener } from "@/types/opener";

export default function OpenersPage() {
  useDocumentTitle("Openers");
  const { data, error, mutate } = useSWR<{ openers: Opener[] }>("/api/openers", fetcher);

  return (
    <div>
      <PageHeader
        title="Openers"
        description={
          <>
            Tools the workspace "Open in..." menu launches. The command runs through{" "}
            <code className="text-xs">sh -c</code> with <code className="text-xs">{"{path}"}</code> replaced by the
            workspace or repository path.
          </>
        }
      />
      {error && <StatusText variant="error">Failed to load openers.</StatusText>}
      {data && (
        <ListSettingsEditor
          key={JSON.stringify(data.openers)}
          columns={[
            { key: "name", label: "Name", placeholder: "Editor (VSCode)" },
            { key: "command", label: "Command", placeholder: "code {path}" },
          ]}
          rows={data.openers.map((o) => ({ ...o }))}
          onSave={async (rows) => {
            const openers = rows
              .filter((r) => r.name.trim() || r.command.trim())
              .map((r) => ({ name: r.name, command: r.command }));
            const res = await putJson("/api/openers", { openers });
            if (!res.ok) return apiError(res);
            void mutate();
            return null;
          }}
        />
      )}
    </div>
  );
}
