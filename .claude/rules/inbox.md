---
paths:
  - "src/lib/inbox/**"
  - "src/lib/db/inbox.ts"
  - "src/app/api/inbox/**"
  - "src/app/(tools)/inbox/**"
  - "src/components/inbox/**"
  - "src/lib/slack-server/inbox.ts"
  - "src/lib/pipelines/draft-inbox-reply.ts"
---

# Inbox

`inbox_items` / `inbox_entries` (`src/lib/db/inbox.ts`, `src/types/inbox.ts`, page `/inbox`): what needs the person, from each source. An item holds entries (messages, comments), each `open` / `in_progress` / `done` with who closed it (`settled_by`), and reasons (failing CI, conflicts) that keep it open while they hold; its status is derived. Sections: `personal`, `thread`, `broadcast`, `pr`; `thread` and `broadcast` entries are let go after 3 days, and a closed entry's body is cleared after 30 (`pruneInbox`, run by `GET /api/inbox`).

- **PR source** — see _Inbox item and suggestions_ in `pr-watcher-and-lessons.md`; one item per workspace.
- **Slack source** — the Slack bot's Socket Mode connection receives the `message.*` events Slack delivers on `slack.inboxUserId`'s behalf (user-scoped event subscriptions; there is no event for "this user was mentioned"), `classifySlackMessage` (`inbox/slack.ts`) keeps mentions, DMs, their user groups (bot scope `usergroups:read`), @here / @channel / @everyone only with `slack.inboxBroadcastMentions` (default off) and replies in threads they wrote in, and drops the rest where it arrives — never stored or logged. One item per thread or DM; their own message settles it up to that point and records the thread as theirs (`inbox_slack_threads`, ids only). A heartbeat records the receiver's downtime as `inbox_gaps`; events are not replayed, so the page shows the gaps.
- **Actions** (`/api/inbox/*`) — done / dismiss; _Draft a reply_ starts `draft-inbox-reply` (one child, read-only tools, reads the conversation with the user token) and stores the draft on the item; _Send as you_ posts with the user token; each inbox reaction (`inbox_reactions`, Settings → Inbox Reactions) reacts to the latest message with it and settles the item; _Create workspace_ quick-creates from the conversation (repositories picked as Slack's `ws` does) and links the item inside aiw only — nothing is posted to Slack and the thread is not bound; _Chat_ opens a discussion chat in that workspace. Nothing is sent without the person pressing Send.
