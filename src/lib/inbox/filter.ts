import type { InboxEntryState, InboxItem, InboxSource } from "@/types/inbox";

export interface InboxFilter {
  statuses: ReadonlySet<InboxEntryState>;
  sources: ReadonlySet<InboxSource>;
  /** Matched case-insensitively against the title, the senders and the messages. */
  query: string;
}

export function filterInboxItems<T extends InboxItem>(items: T[], filter: InboxFilter): T[] {
  const query = filter.query.trim().toLowerCase();
  return items.filter((item) => {
    if (!filter.statuses.has(item.status) || !filter.sources.has(item.source)) return false;
    if (!query) return true;
    const haystack = [item.title, ...item.entries.flatMap((e) => [e.authorName ?? "", e.author ?? "", e.body])];
    return haystack.some((text) => text.toLowerCase().includes(query));
  });
}
