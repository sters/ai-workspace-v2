/**
 * What the web server does on Slack for an inbox item, with the inbox user's
 * own token (`slack.userToken`): read the conversation for a reply draft, and
 * post the reply or a reaction as them. Without a token the draft reads the stored entries
 * and nothing can be posted.
 */

import { WebClient } from "@slack/web-api";
import { fetchThreadTranscript, formatThreadMessages, type ThreadMessage } from "@/lib/slack-server/thread-fetch";
import type { InboxItem } from "@/types/inbox";

const DM_HISTORY = 30;

function isDm(item: InboxItem): boolean {
  return item.meta.channelType === "im" || item.meta.channelType === "mpim";
}

/** The thread's root `ts`; a channel item is keyed `<channel>:<root ts>`. */
function rootTs(item: InboxItem): string | null {
  return item.meta.threadTs ?? (isDm(item) ? null : (item.key.split(":")[1] ?? null));
}

export function transcriptFromEntries(item: InboxItem): string {
  return item.entries
    .map((e) => `@${e.author ?? "unknown"}${e.authorName ? ` (${e.authorName})` : ""}: ${e.body}`)
    .join("\n");
}

export async function readSlackConversation(item: InboxItem, userToken: string): Promise<string> {
  if (!userToken) return transcriptFromEntries(item);
  const client = new WebClient(userToken);
  const channel = item.meta.channel;
  const root = rootTs(item);
  let transcript = "";
  if (root) {
    transcript = await fetchThreadTranscript(client, channel, root);
  } else {
    try {
      const res = (await client.conversations.history({ channel, limit: DM_HISTORY })) as {
        messages?: ThreadMessage[];
      };
      transcript = formatThreadMessages([...(res.messages ?? [])].reverse());
    } catch (err) {
      console.warn(`[inbox] could not read a DM: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  return transcript || transcriptFromEntries(item);
}

/** The Slack error code, and for `missing_scope` which user token scope to add. */
function slackErrorText(err: unknown): string {
  const data = (err as { data?: { error?: string; needed?: string } }).data;
  if (data?.error === "missing_scope" && data.needed) {
    return `missing_scope: add the user token scope ${data.needed} in the Slack app and reinstall it`;
  }
  return data?.error ?? (err instanceof Error ? err.message : String(err));
}

/** Posts `text` as the inbox user: in the item's thread, or at the end of a DM. */
export async function postSlackReply(
  item: InboxItem,
  text: string,
  userToken: string,
): Promise<{ ok: true; ts: string } | { ok: false; error: string }> {
  if (!userToken) return { ok: false, error: "slack.userToken is not set" };
  try {
    const root = rootTs(item);
    const res = (await new WebClient(userToken).chat.postMessage({
      channel: item.meta.channel,
      text,
      ...(root && { thread_ts: root }),
    })) as { ok?: boolean; ts?: string; error?: string };
    return res.ok && res.ts ? { ok: true, ts: res.ts } : { ok: false, error: res.error ?? "chat.postMessage failed" };
  } catch (err) {
    return { ok: false, error: slackErrorText(err) };
  }
}

/** Adds `name` as the inbox user to the message at `ts` in the item's conversation; one already there counts. */
export async function addSlackReaction(
  item: InboxItem,
  ts: string,
  name: string,
  userToken: string,
): Promise<{ ok: true } | { ok: false; error: string }> {
  if (!userToken) return { ok: false, error: "slack.userToken is not set" };
  try {
    await new WebClient(userToken).reactions.add({ channel: item.meta.channel, timestamp: ts, name });
    return { ok: true };
  } catch (err) {
    if ((err as { data?: { error?: string } }).data?.error === "already_reacted") return { ok: true };
    return { ok: false, error: slackErrorText(err) };
  }
}
