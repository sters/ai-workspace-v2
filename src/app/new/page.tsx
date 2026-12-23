import { Suspense } from "react";
import { useSearchParams } from "@/lib/router/navigation";
import { NewOperationsHistory } from "@/components/operation/new-operations-history";
import { NewWorkspaceForm } from "@/components/operation/new-workspace-form";
import { PageHeader } from "@/components/shared/feedback/page-header";
import { useDocumentTitle } from "@/hooks/use-document-title";

function NewWorkspacePageContent() {
  const searchParams = useSearchParams();

  return (
    <div>
      <PageHeader title="New Workspace" />

      <NewWorkspaceForm initialDescription={searchParams.get("description") ?? ""} />

      <hr className="my-8 border-border" />

      <NewOperationsHistory />
    </div>
  );
}

export default function NewWorkspacePage() {
  useDocumentTitle("New Workspace");
  return (
    <Suspense>
      <NewWorkspacePageContent />
    </Suspense>
  );
}
