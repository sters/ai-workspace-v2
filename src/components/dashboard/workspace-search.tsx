import { useState, useCallback, useEffect, useRef } from "react";
import { useSearchParams, useRouter, usePathname } from "@/lib/router/navigation";
import { SplitButton } from "@/components/shared/buttons/split-button";
import { Button } from "@/components/shared/buttons/button";
import { Input } from "@/components/shared/forms/input";
import { Spinner } from "@/components/shared/feedback/spinner";
import { QuickSearchResults, DeepSearchResults } from "./quick-search-results";
import { useOperation } from "@/hooks/use-operation";
import { parseStreamEvent } from "@/lib/parsers/stream";
import type { OperationEvent } from "@/types/operation";
import type { QuickSearchResponse, DeepSearchResponse, DeepSearchResult, SearchMode } from "@/types/search";

type QuickOutcome = { data: QuickSearchResponse } | { error: string };

async function fetchQuickSearch(q: string): Promise<QuickOutcome> {
  try {
    const res = await fetch(`/api/search?q=${encodeURIComponent(q)}`);
    if (!res.ok) throw new Error(await res.text());
    return { data: (await res.json()) as QuickSearchResponse };
  } catch (err) {
    return { error: err instanceof Error ? err.message : "Search failed" };
  }
}

/** The deep search's structured answer, from the first result event that carries one. */
function readDeepSearchAnswer(events: OperationEvent[]): { results?: DeepSearchResult[]; error?: string } | null {
  for (const event of events) {
    if (event.type !== "output") continue;
    for (const entry of parseStreamEvent(event.data)) {
      if (entry.kind !== "result" || !entry.content) continue;
      try {
        const json = JSON.parse(entry.content) as { results?: DeepSearchResult[]; error?: string };
        return json.error ? { error: json.error } : { results: json.results ?? [] };
      } catch {
        // not JSON, ignore
      }
    }
  }
  return null;
}

export function WorkspaceSearch({ onSearchActiveChange }: { onSearchActiveChange?: (active: boolean) => void }) {
  const searchParams = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();

  const updateURL = (q: string | null, mode: SearchMode) => {
    const params = new URLSearchParams(searchParams.toString());
    if (q && mode) {
      params.set("q", q);
      params.set("mode", mode);
    } else {
      params.delete("q");
      params.delete("mode");
    }
    const qs = params.toString();
    router.replace(qs ? `${pathname}?${qs}` : pathname, { scroll: false });
  };
  const initialQ = searchParams.get("q") ?? "";
  const initialMode = (searchParams.get("mode") as SearchMode) || null;

  const [query, setQuery] = useState(initialQ);
  const [activeMode, setActiveMode] = useState<SearchMode>(initialMode);

  const [quickData, setQuickData] = useState<QuickSearchResponse | null>(null);
  const [quickLoading, setQuickLoading] = useState(initialMode === "quick" && initialQ !== "");
  const [quickError, setQuickError] = useState<string | null>(null);

  const { operation, events, isRunning, start, cancel, reset } = useOperation("dashboard-search");

  const deepAnswer = activeMode === "deep" && !isRunning ? readDeepSearchAnswer(events) : null;
  const deepData: DeepSearchResponse | null = deepAnswer?.results ? { query, results: deepAnswer.results } : null;
  const deepError =
    activeMode !== "deep" || isRunning || events.length === 0 || deepData
      ? null
      : operation?.status === "failed"
        ? "Deep search failed"
        : (deepAnswer?.error ?? null);

  // Only the latest search is shown: an older answer may come in after a newer one.
  const latestSearch = useRef(0);
  const showQuickOutcome = useCallback((search: number, outcome: QuickOutcome) => {
    if (search !== latestSearch.current) return;
    if ("data" in outcome) setQuickData(outcome.data);
    else setQuickError(outcome.error);
    setQuickLoading(false);
  }, []);

  // A quick search in the URL runs on arrival. A deep one is expensive, so only its query is restored.
  const [arrivedWith] = useState(initialMode === "quick" ? initialQ : "");
  useEffect(() => {
    if (!arrivedWith) return;
    const search = ++latestSearch.current;
    void fetchQuickSearch(arrivedWith).then((outcome) => showQuickOutcome(search, outcome));
  }, [arrivedWith, showQuickOutcome]);

  const runQuickSearch = async () => {
    const q = query.trim();
    if (!q) return;
    setActiveMode("quick");
    setQuickLoading(true);
    setQuickError(null);
    setQuickData(null);
    updateURL(q, "quick");
    const search = ++latestSearch.current;
    showQuickOutcome(search, await fetchQuickSearch(q));
  };

  const runDeepSearch = async () => {
    const q = query.trim();
    if (!q) return;

    setActiveMode("deep");
    updateURL(q, "deep");
    await start("search", { query: q });
  };

  const handleClear = () => {
    latestSearch.current++;
    setQuickLoading(false);
    setQuery("");
    setActiveMode(null);
    setQuickData(null);
    setQuickError(null);
    reset();
    updateURL(null, null);
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Enter" && !e.nativeEvent.isComposing) {
      e.preventDefault();
      runQuickSearch();
    }
  };

  const hasResults =
    activeMode === "quick"
      ? quickData || quickLoading || quickError
      : activeMode === "deep"
        ? operation || isRunning
        : false;

  useEffect(() => {
    onSearchActiveChange?.(!!hasResults);
  }, [hasResults, onSearchActiveChange]);

  return (
    <div className="mb-4 space-y-3">
      <div className="flex gap-2">
        <Input
          type="text"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={handleKeyDown}
          disabled={isRunning}
          placeholder="Search workspaces..."
          className="flex-1"
        />
        <SplitButton
          label="Quick Search"
          onClick={runQuickSearch}
          disabled={!query.trim() || quickLoading || isRunning}
          items={[
            {
              label: "Deep Search",
              onClick: runDeepSearch,
            },
          ]}
        />
        {hasResults && (
          <Button variant="outline" onClick={handleClear}>
            Clear
          </Button>
        )}
      </div>

      {activeMode === "quick" && <QuickSearchResults data={quickData} isLoading={quickLoading} error={quickError} />}

      {activeMode === "deep" && (
        <>
          {isRunning && (
            <div className="flex items-center gap-2 py-4 text-sm text-muted-foreground">
              <Spinner />
              Deep searching...
              <Button variant="destructive-sm" onClick={cancel} className="ml-auto">
                Cancel
              </Button>
            </div>
          )}
          {!isRunning && <DeepSearchResults data={deepData} error={deepError} />}
        </>
      )}
    </div>
  );
}
