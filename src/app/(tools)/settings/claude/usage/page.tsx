import { useEffect, useCallback, useRef, useState } from "react";
import { FetchStatus } from "@/components/shared/feedback/fetch-status";
import { PageHeader } from "@/components/shared/feedback/page-header";
import { useTerminal } from "@/hooks/use-terminal";
import { useDocumentTitle } from "@/hooks/use-document-title";
import { whilePending } from "@/lib/while-pending";

export default function ClaudeUsagePage() {
  useDocumentTitle("Claude Usage");
  const { containerRef, termRef, init } = useTerminal({ readonly: true });
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<Error | null>(null);
  const [apiError, setApiError] = useState<string | undefined>();
  const [hasData, setHasData] = useState(false);
  const hasFetched = useRef(false);

  const fetchUsage = useCallback(async () => {
    setError(null);
    setApiError(undefined);
    setHasData(false);

    await whilePending(setIsLoading, async () => {
      try {
        // The terminal is measured to pick its size, so it has to be on screen first.
        await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
        await init();

        // Read cols/rows from the initialized xterm instance
        const term = termRef.current;
        const cols = term?.cols ?? 120;
        const rows = term?.rows ?? 40;

        const res = await fetch(`/api/claude-usage?cols=${cols}&rows=${rows}`);
        const data = await res.json();

        if (data.error) {
          setApiError(data.error);
          return;
        }

        if (termRef.current && data.usage) {
          termRef.current.write(data.usage);
          setHasData(true);
        }
      } catch (err) {
        setError(err instanceof Error ? err : new Error(String(err)));
      }
    });
  }, [init, termRef]);

  useEffect(() => {
    if (!hasFetched.current) {
      hasFetched.current = true;
      fetchUsage();
    }
  }, [fetchUsage]);

  const handleRefresh = () => {
    hasFetched.current = false;
    fetchUsage();
  };

  return (
    <div>
      <PageHeader
        title="Claude Usage"
        description="Current billing period usage from Claude Code CLI. Runs /usage inside an interactive session."
        onRefresh={handleRefresh}
      />
      <FetchStatus
        isLoading={isLoading}
        error={error}
        apiError={apiError}
        errorText="Failed to fetch Claude usage."
        loadingText="Starting Claude CLI and fetching usage data..."
      />
      <style>{`.claude-usage-term, .claude-usage-term * { cursor: default !important; }`}</style>
      <div
        ref={containerRef}
        className="claude-usage-term min-h-[300px] rounded-lg bg-[#1a1b26] p-1"
        style={{ display: hasData || isLoading ? undefined : "none" }}
      />
    </div>
  );
}
