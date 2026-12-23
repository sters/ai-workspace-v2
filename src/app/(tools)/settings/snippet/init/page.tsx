import { SnippetsManager } from "@/components/utilities/snippets-manager";
import { useDocumentTitle } from "@/hooks/use-document-title";

export default function SnippetInitPage() {
  useDocumentTitle("Snippet: Init");
  return (
    <SnippetsManager
      kind="init"
      title="Snippet: Init"
      description="Text to insert into a workspace description."
      placeholder="Snippet text"
    />
  );
}
