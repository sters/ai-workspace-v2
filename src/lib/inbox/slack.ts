/**
 * The Slack source of the inbox: which of the messages Slack delivers on the
 * person's behalf (the app's user-scoped `message.*` subscriptions) belong in
 * it. Everything else is dropped where it arrives — never stored or logged.
 *
 * An item is a thread (a message outside one is its own thread), or a whole DM
 * conversation. The person's own message is not an entry but a reply: it
 * settles its conversation up to that point, and marks the thread as one they
 * wrote in, so later replies there count.
 */

import {
  addInboxEntry,
  deleteInboxEntry,
  findInboxItemId,
  rememberSlackThread,
  setInboxItemDraft,
  setInboxItemMeta,
  settleInboxEntries,
  updateInboxEntryBody,
  upsertInboxItem,
} from "@/lib/db/inbox";
import type { InboxSection } from "@/types/inbox";

interface SlackMessageBody {
  user?: string;
  bot_id?: string;
  subtype?: string;
  text?: string;
  ts?: string;
  thread_ts?: string;
}

export interface SlackMessageEvent extends SlackMessageBody {
  type: "message";
  channel: string;
  channel_type?: "channel" | "group" | "im" | "mpim" | "app_home";
  /** `message_changed`: the message as it now reads. */
  message?: SlackMessageBody;
  /** `message_deleted`: the message as it read. */
  previous_message?: SlackMessageBody;
  deleted_ts?: string;
}

export interface SlackInboxContext {
  me: string;
  /** User groups the person belongs to. */
  myGroups: Set<string>;
  /** Whether `@here` / `@channel` / `@everyone` alone put a message in the inbox. */
  broadcastMentions: boolean;
  isMyThread: (channel: string, threadTs: string) => boolean;
}

export type SlackInboxAction =
  | { kind: "ignore" }
  | { kind: "mine"; channel: string; threadTs: string; itemKey: string; ts: string }
  | {
      kind: "add";
      itemKey: string;
      section: Exclude<InboxSection, "pr">;
      channel: string;
      channelType: string;
      /** The thread the message is in; null for a message outside one. */
      threadTs: string | null;
      entry: { key: string; author: string; body: string; occurredAt: string };
    }
  | { kind: "delete"; itemKey: string; key: string };

const IGNORE = { kind: "ignore" } as const;
/** Subtypes that are a person's message; joins, topic changes and the like are not. */
const MESSAGE_SUBTYPES = new Set([undefined, "thread_broadcast", "file_share", "me_message"]);
const BROADCAST = /<!(here|channel|everyone)\b/;
const SUBTEAM = /<!subteam\^([A-Z0-9]+)/g;

function isDm(event: SlackMessageEvent): boolean {
  return event.channel_type === "im" || event.channel_type === "mpim";
}

function itemKeyOf(event: SlackMessageEvent, body: SlackMessageBody): string {
  return isDm(event) ? event.channel : `${event.channel}:${body.thread_ts ?? body.ts}`;
}

function sectionOf(
  event: SlackMessageEvent,
  body: SlackMessageBody,
  ctx: SlackInboxContext,
): Exclude<InboxSection, "pr"> | null {
  const text = body.text ?? "";
  if (isDm(event) || text.includes(`<@${ctx.me}>`)) return "personal";
  if (
    (ctx.broadcastMentions && BROADCAST.test(text)) ||
    [...text.matchAll(SUBTEAM)].some((m) => ctx.myGroups.has(m[1]))
  )
    return "broadcast";
  if (body.thread_ts && body.thread_ts !== body.ts && ctx.isMyThread(event.channel, body.thread_ts)) return "thread";
  return null;
}

/** `occurredAt` from a Slack `ts` (seconds since the epoch, with a sequence after the dot). */
export function slackTsToIso(ts: string): string {
  return new Date(Math.floor(Number(ts) * 1000)).toISOString();
}

export function classifySlackMessage(event: SlackMessageEvent, ctx: SlackInboxContext): SlackInboxAction {
  if (event.subtype === "message_deleted") {
    const prev = event.previous_message;
    const key = event.deleted_ts ?? prev?.ts;
    return prev && key ? { kind: "delete", itemKey: itemKeyOf(event, { ...prev, ts: key }), key } : IGNORE;
  }

  const body: SlackMessageBody = event.subtype === "message_changed" ? (event.message ?? {}) : event;
  if (event.subtype !== "message_changed" && !MESSAGE_SUBTYPES.has(event.subtype)) return IGNORE;
  if (!body.ts || !body.user || body.bot_id || body.subtype === "bot_message") return IGNORE;

  if (body.user === ctx.me) {
    // An edit of the person's own message is not a new reply.
    if (event.subtype === "message_changed") return IGNORE;
    return {
      kind: "mine",
      channel: event.channel,
      threadTs: body.thread_ts ?? body.ts,
      itemKey: itemKeyOf(event, body),
      ts: body.ts,
    };
  }

  const section = sectionOf(event, body, ctx);
  if (!section) return IGNORE;
  return {
    kind: "add",
    itemKey: itemKeyOf(event, body),
    section,
    channel: event.channel,
    channelType: event.channel_type ?? "channel",
    threadTs: body.thread_ts ?? null,
    entry: { key: body.ts, author: body.user, body: body.text ?? "", occurredAt: slackTsToIso(body.ts) },
  };
}

/** What the receiver looked up for an `add`: names and links, so the inbox shows them without Slack. */
export interface SlackActionDetails {
  title: string;
  itemUrl: string | null;
  entryUrl: string | null;
  authorName: string | null;
}

export function applySlackAction(action: SlackInboxAction, details: SlackActionDetails | null, now = new Date()): void {
  if (action.kind === "ignore") return;
  if (action.kind === "mine") {
    rememberSlackThread(action.channel, action.threadTs, now.toISOString());
    const id = findInboxItemId("slack", action.itemKey);
    if (id !== null) {
      settleInboxEntries(id, { settledBy: "reply", upTo: slackTsToIso(action.ts) }, now);
      // A draft of the reply they have now written themselves.
      setInboxItemDraft(id, null, null);
    }
    return;
  }
  if (action.kind === "delete") {
    const id = findInboxItemId("slack", action.itemKey);
    if (id !== null) deleteInboxEntry(id, action.key);
    return;
  }
  const meta = {
    channel: action.channel,
    channelType: action.channelType,
    ...(action.threadTs && { threadTs: action.threadTs }),
  };
  const id = upsertInboxItem({
    source: "slack",
    key: action.itemKey,
    section: action.section,
    title: details?.title ?? action.channel,
    url: details?.itemUrl ?? null,
    meta,
  });
  const added = addInboxEntry(id, {
    ...action.entry,
    authorName: details?.authorName ?? null,
    url: details?.entryUrl ?? null,
    state: "open",
    settledBy: null,
  });
  // A DM is one item for good, and a reply belongs where its latest message is:
  // in that message's thread, or at the end of the DM.
  if (added) setInboxItemMeta(id, meta);
  else updateInboxEntryBody(id, action.entry.key, action.entry.body);
}
