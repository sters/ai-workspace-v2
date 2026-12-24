import { describe, expect, it } from "bun:test";
import { filterInboxItems } from "@/lib/inbox/filter";
import type { InboxItem } from "@/types/inbox";

function item(id: number, over: Partial<InboxItem> = {}): InboxItem {
  return {
    id,
    source: "slack",
    key: String(id),
    section: "personal",
    workspace: null,
    title: "#general",
    url: null,
    meta: {},
    reasons: [],
    reasonsDismissedAt: null,
    draft: null,
    draftOperationId: null,
    updatedAt: "",
    status: "open",
    entries: [
      {
        id,
        key: "1",
        author: "U2",
        authorName: "alice",
        body: "please review the orders API",
        url: null,
        occurredAt: "",
        state: "open",
        settledBy: null,
        note: null,
        operationId: null,
      },
    ],
    ...over,
  };
}

const all = {
  statuses: new Set(["open", "in_progress", "done"] as const),
  sources: new Set(["slack", "pr"] as const),
  query: "",
};
const ids = (items: InboxItem[]) => items.map((i) => i.id);

describe("filterInboxItems", () => {
  const items = [
    item(1),
    item(2, { source: "pr", title: "feature-orders" }),
    item(3, { status: "done" }),
    item(4, { status: "in_progress", source: "pr" }),
  ];

  it("keeps the chosen statuses and sources", () => {
    expect(ids(filterInboxItems(items, { ...all, statuses: new Set(["open", "in_progress"]) }))).toEqual([1, 2, 4]);
    expect(ids(filterInboxItems(items, { ...all, sources: new Set(["pr"]) }))).toEqual([2, 4]);
  });

  it("searches the title, the senders and the messages, ignoring case", () => {
    expect(ids(filterInboxItems(items, { ...all, query: "ORDERS" }))).toEqual([1, 2, 3, 4]);
    expect(
      ids(filterInboxItems([item(1), item(2, { title: "#random", entries: [] })], { ...all, query: "alice" })),
    ).toEqual([1]);
    expect(ids(filterInboxItems([item(1), item(2, { title: "#random" })], { ...all, query: "random" }))).toEqual([2]);
    expect(ids(filterInboxItems(items, { ...all, query: "  " }))).toEqual([1, 2, 3, 4]);
  });
});
