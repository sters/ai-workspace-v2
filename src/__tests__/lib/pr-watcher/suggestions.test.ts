import { describe, expect, it } from "bun:test";
import { computePrSuggestions } from "@/lib/pr-watcher/suggestions";
import type { InboxEntry, InboxReason } from "@/types/inbox";
import type { PrWatchSnapshot } from "@/types/pr-watch";

const NOW = Date.parse("2026-11-11T12:00:00Z");
const ago = (minutes: number) => new Date(NOW - minutes * 60_000).toISOString();

function snap(repoName: string, overrides: Partial<PrWatchSnapshot> = {}): PrWatchSnapshot {
  return {
    workspace: "ws",
    repoName,
    prUrl: `https://github.com/acme/${repoName}/pull/1`,
    state: "OPEN",
    headSha: "a",
    ci: "passing",
    mergeable: "MERGEABLE",
    seenComments: [],
    settledComments: [],
    ...overrides,
  };
}

let nextId = 1;
function entry(occurredAt: string, state: InboxEntry["state"] = "open"): InboxEntry {
  const id = nextId++;
  const url = `https://github.com/acme/widgets/pull/1#c${id}`;
  return {
    id,
    key: url,
    author: "reviewer",
    authorName: null,
    body: "",
    url,
    occurredAt,
    state,
    settledBy: null,
    note: null,
    operationId: null,
  };
}

const failing: InboxReason = { kind: "ci-failing", repoName: "widgets", since: ago(10) };
const base = { snapshots: [snap("widgets")], reasons: [] as InboxReason[], now: NOW };

describe("computePrSuggestions", () => {
  it("proposes triage of the open comments once they have been quiet for five minutes", () => {
    const open = entry(ago(6));
    const s = computePrSuggestions({ ...base, entries: [open, entry(ago(8), "in_progress"), entry(ago(9), "done")] });
    expect(s.triage).toEqual({ commentUrls: [open.url!], failingRepos: [] });
  });

  it("waits while comments are still arriving, even with CI failing", () => {
    const s = computePrSuggestions({ ...base, reasons: [failing], entries: [entry(ago(10)), entry(ago(2))] });
    expect(s.triage).toBeNull();
  });

  it("proposes triage of failing CI on its own", () => {
    expect(computePrSuggestions({ ...base, reasons: [failing], entries: [] }).triage).toEqual({
      commentUrls: [],
      failingRepos: ["widgets"],
    });
    expect(computePrSuggestions({ ...base, entries: [] }).triage).toBeNull();
  });

  it("proposes resolving the conflicts its reasons name", () => {
    const s = computePrSuggestions({
      ...base,
      reasons: [{ kind: "conflict", repoName: "widgets", since: null }],
      entries: [],
    });
    expect(s.conflicts).toEqual(["widgets"]);
  });

  it("proposes archiving once every PR is merged or closed", () => {
    const merged = snap("widgets", { state: "MERGED" });
    const of = (snapshots: PrWatchSnapshot[]) => computePrSuggestions({ ...base, snapshots, entries: [] }).archive;
    expect(of([merged])).toBe(true);
    expect(of([merged, snap("gadgets", { state: "CLOSED" })])).toBe(true);
    expect(of([merged, snap("gadgets")])).toBe(false);
    expect(of([])).toBe(false);
  });
});
