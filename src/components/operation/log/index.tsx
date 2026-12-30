import { useState } from "react";
import type { OperationLogProps } from "@/types/components";
import { eventsToLogEntries } from "@/lib/parsers/stream";
import { parsePhaseUpdatesFromEntries } from "@/lib/parse-phase-updates";
import { buildDisplayNodes, groupByChildLabel, groupByPhase, findPendingAsk } from "./display-nodes";
import { ChildGroupSection, SubAgentSection, PhaseGroupSection } from "./sections";
import { EntryRow } from "./entries";
import { AskInput } from "./ask-input";
import { PhaseTabBar } from "./phase-tab-bar";

export function OperationLog({ operationId, events, isRunning }: OperationLogProps) {
  // null = auto mode (follow latest running phase), number/"all" = user-selected
  const [userSelectedTab, setUserSelectedTab] = useState<number | "all" | null>(null);

  const entries = eventsToLogEntries(events);

  // Derive live phase statuses from __phaseUpdate events in the stream
  const livePhases = parsePhaseUpdatesFromEntries(entries);

  // Derive active tab: user selection takes priority, otherwise follow latest running phase
  const runningPhase = livePhases?.findLast((p) => p.status === "running");
  const activePhaseTab = userSelectedTab ?? runningPhase?.index ?? "all";

  const filteredEntries =
    activePhaseTab === "all" || !livePhases
      ? entries
      : entries.filter((e) => {
          // __phaseUpdate system entries are meta — hide them in filtered views
          if (e.kind === "system" && e.content.startsWith("__phaseUpdate:")) return false;
          // Pipeline-level complete events (no phaseIndex) should not leak into individual phase tabs
          if (e.phaseIndex == null) return e.kind !== "complete";
          return e.phaseIndex === activePhaseTab;
        });

  // Map of phaseLabel -> status, used as a fallback for function-phase
  // child-groups that lack a synthetic complete event.
  const phaseStatusByLabel =
    livePhases &&
    new Map(
      livePhases.flatMap(({ label, status }) =>
        status === "completed" || status === "failed" || status === "running" ? [[label, status] as const] : [],
      ),
    );

  // Build display nodes: group sub-agent entries under their parent Task tool_use_id,
  // then group by childLabel for operation groups/pipelines.
  // In "all" view, filter out __phaseUpdate meta entries for cleaner display
  const cleanEntries =
    activePhaseTab === "all" && livePhases
      ? entries.filter((e) => !(e.kind === "system" && e.content.startsWith("__phaseUpdate:")))
      : filteredEntries;
  const grouped = groupByChildLabel(buildDisplayNodes(cleanEntries), { phaseStatusByLabel });
  // In "all" view with multiple phases, group nodes into phase sections
  const nodes = activePhaseTab === "all" && livePhases && livePhases.length > 1 ? groupByPhase(grouped) : grouped;

  if (events.length === 0) {
    return null;
  }

  // Find the latest unanswered ask entry — always scan all entries to avoid missing prompts
  const pendingAsk = isRunning ? findPendingAsk(entries) : null;

  const handleTabClick = (tab: number | "all") => {
    setUserSelectedTab(tab === "all" ? null : tab);
  };

  return (
    <div className="space-y-2">
      {livePhases && livePhases.length > 0 && (
        <PhaseTabBar phases={livePhases} activeTab={activePhaseTab} onTabClick={handleTabClick} />
      )}

      <div className="max-h-[500px] overflow-y-auto overflow-x-hidden rounded-lg border bg-card p-3 text-sm">
        <div className="space-y-1.5">
          {nodes.map((node, i) =>
            node.type === "phase-group" ? (
              <PhaseGroupSection key={`phase-${node.phaseIndex}`} group={node} />
            ) : node.type === "entry" ? (
              <EntryRow key={i} entry={node.entry} />
            ) : node.type === "subagent" ? (
              <SubAgentSection key={node.toolUseId} group={node} />
            ) : node.type === "child-group" ? (
              <ChildGroupSection key={node.label} group={node} />
            ) : null,
          )}
        </div>
      </div>

      {pendingAsk && (
        <AskInput
          // Its own state per question: the next one starts unanswered.
          key={pendingAsk.toolId}
          operationId={operationId}
          toolUseId={pendingAsk.toolId}
          questions={pendingAsk.questions}
          allowFreeText={pendingAsk.allowFreeText}
        />
      )}
    </div>
  );
}
