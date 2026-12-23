import { SnippetsManager } from "@/components/utilities/snippets-manager";
import { useDocumentTitle } from "@/hooks/use-document-title";

export default function SnippetVerifyPage() {
  useDocumentTitle("Snippet: Verify");
  return (
    <SnippetsManager
      kind="verify"
      title="Snippet: Verify"
      description="Text to insert into a verification request."
      placeholder="Snippet text"
    />
  );
}
