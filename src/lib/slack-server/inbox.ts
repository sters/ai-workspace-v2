/**
 * The inbox's Slack receiver, on the bot's Socket Mode connection: the
 * messages Slack delivers on the inbox user's behalf (the app's user-scoped
 * `message.*` subscriptions) go through `classifySlackMessage`, and only what
 * belongs in the inbox is looked up and stored. Nothing about the rest is
 * logged — a failure logs its error, never a message.
 *
 * Names and links are resolved when a message is stored, so the inbox shows
 * them without calling Slack: channel names through the user token when there
 * is one (it sees the user's private channels), else the bot token.
 */

import type { App } from "@slack/bolt";
import { isSlackThreadOfMine, recordInboxHeartbeat, startInboxReceiver } from "@/lib/db/inbox";
import {
  applySlackAction,
  classifySlackMessage,
  type SlackActionDetails,
  type SlackInboxAction,
  type SlackMessageEvent,
} from "@/lib/inbox/slack";
import { formatSlackMentions, slackMentionedUsers } from "@/lib/inbox/slack-text";

const HEARTBEAT_MS = 60_000;
const GROUPS_REFRESH_MS = 60 * 60_000;

export interface InboxReceiverOptions {
  me: string;
  userToken: string;
  broadcastMentions: boolean;
}

interface Authorization {
  user_id?: string;
  is_bot?: boolean;
}

/** `https://acme.slack.com/archives/C1/p1700000000123456`, with the thread for a reply. */
export function slackPermalink(teamUrl: string, channel: string, ts: string, threadTs?: string | null): string {
  const base = `${teamUrl.replace(/\/?$/, "/")}archives/${channel}/p${ts.replace(".", "")}`;
  return threadTs && threadTs !== ts ? `${base}?thread_ts=${threadTs}&cid=${channel}` : base;
}

export function attachInboxReceiver(app: App, opts: InboxReceiverOptions): { stop: () => void } {
  const client = app.client;
  const userAuth = opts.userToken ? { token: opts.userToken } : {};
  let teamUrl: string | null = null;
  let myGroups = new Set<string>();
  const names = new Map<string, string>();

  const errorText = (err: unknown) => (err instanceof Error ? err.message : String(err));

  async function refreshGroups(): Promise<void> {
    try {
      const res = (await client.usergroups.list({ include_users: true })) as {
        usergroups?: { id?: string; users?: string[] }[];
      };
      myGroups = new Set((res.usergroups ?? []).filter((g) => g.id && g.users?.includes(opts.me)).map((g) => g.id!));
    } catch (err) {
      console.warn(`[slack-inbox] could not read user groups (needs the bot scope usergroups:read): ${errorText(err)}`);
    }
  }

  async function userName(id: string): Promise<string | null> {
    const cached = names.get(`U:${id}`);
    if (cached) return cached;
    try {
      const res = (await client.users.info({ user: id })) as {
        user?: { name?: string; real_name?: string; profile?: { display_name?: string } };
      };
      const name = res.user?.profile?.display_name || res.user?.real_name || res.user?.name || null;
      if (name) names.set(`U:${id}`, name);
      return name;
    } catch {
      return null;
    }
  }

  async function channelTitle(channel: string, channelType: string, author: string): Promise<string> {
    if (channelType === "im") return `DM · ${(await userName(author)) ?? author}`;
    const cached = names.get(`C:${channel}`);
    if (cached) return cached;
    try {
      const res = (await client.conversations.info({ channel, ...userAuth })) as { channel?: { name?: string } };
      const name = res.channel?.name ? (channelType === "mpim" ? "Group DM" : `#${res.channel.name}`) : null;
      if (name) {
        names.set(`C:${channel}`, name);
        return name;
      }
    } catch {
      // A channel the token cannot see keeps its id.
    }
    return channelType === "mpim" ? "Group DM" : channel;
  }

  /** The body with each person's mention as their name, which only a lookup can give. */
  async function withNames(body: string): Promise<string> {
    const resolved = new Map<string, string>();
    for (const id of slackMentionedUsers(body)) {
      const name = await userName(id);
      if (name) resolved.set(id, name);
    }
    return resolved.size ? formatSlackMentions(body, (id) => resolved.get(id)) : body;
  }

  async function detailsFor(action: Extract<SlackInboxAction, { kind: "add" }>): Promise<SlackActionDetails> {
    if (teamUrl === null) {
      try {
        teamUrl = ((await client.auth.test()) as { url?: string }).url ?? "";
      } catch {
        // Left unset, so the next message asks again.
      }
    }
    const rootTs = action.threadTs ?? action.entry.key;
    return {
      title: await channelTitle(action.channel, action.channelType, action.entry.author),
      itemUrl: teamUrl
        ? slackPermalink(
            teamUrl,
            action.channel,
            action.channelType === "im" || action.channelType === "mpim" ? action.entry.key : rootTs,
          )
        : null,
      entryUrl: teamUrl ? slackPermalink(teamUrl, action.channel, action.entry.key, action.threadTs) : null,
      authorName: await userName(action.entry.author),
    };
  }

  app.event("message", async ({ event, body }) => {
    const authorizations = (body as { authorizations?: Authorization[] }).authorizations ?? [];
    if (!authorizations.some((a) => a.user_id === opts.me && !a.is_bot)) return;
    try {
      const action = classifySlackMessage(event as unknown as SlackMessageEvent, {
        me: opts.me,
        myGroups,
        broadcastMentions: opts.broadcastMentions,
        isMyThread: isSlackThreadOfMine,
      });
      if (action.kind === "ignore") return;
      if (action.kind !== "add") return applySlackAction(action, null);
      const named = { ...action, entry: { ...action.entry, body: await withNames(action.entry.body) } };
      applySlackAction(named, await detailsFor(named));
    } catch (err) {
      console.error(`[slack-inbox] could not record a message: ${errorText(err)}`);
    }
  });

  startInboxReceiver("slack");
  void refreshGroups();
  const heartbeat = setInterval(() => recordInboxHeartbeat("slack"), HEARTBEAT_MS);
  const groups = setInterval(() => void refreshGroups(), GROUPS_REFRESH_MS);
  console.log("[slack-inbox] collecting the inbox");
  return {
    stop: () => {
      clearInterval(heartbeat);
      clearInterval(groups);
      recordInboxHeartbeat("slack");
    },
  };
}
