import { useParams } from "@/lib/router/navigation";
import { useDocumentTitle } from "@/hooks/use-document-title";
import { useResearchReport } from "@/hooks/use-workspace";
import { StatusText } from "@/components/shared/feedback/status-text";
import { ResearchViewer } from "@/components/workspace/research-viewer";

export default function WorkspaceResearchPage() {
  const { name } = useParams<{ name: string }>();
  useDocumentTitle(`Research - ${name}`);
  const { summary, files, isLoading } = useResearchReport(name);

  if (isLoading) return <StatusText>Loading...</StatusText>;
  return <ResearchViewer workspaceName={name} summary={summary} files={files} />;
}
