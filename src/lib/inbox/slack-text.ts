/**
 * Slack's message markup, written the way Slack shows it. Messages arrive as
 * `<@U123>`, `<#C123|general>`, `<!here>`, `<!subteam^S123|@team>`,
 * `<https://…|label>` with `&lt;` / `&gt;` / `&amp;` escaped.
 *
 * People's names need a lookup, so the receiver writes them in before storing
 * a message; everything else needs none and is written at display time, which
 * also covers a message stored before its names were known.
 */

const TOKEN = /<([@#!])([^>|]+)(?:\|([^>]*))?>/g;
const LINK = /<((?:https?|mailto):[^>|]+)(?:\|([^>]*))?>/g;
const BROADCASTS = new Set(["here", "channel", "everyone"]);

function decode(s: string): string {
  return s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
}

/** Every mention token but links, with a person's name from `userName` when it knows one. */
export function formatSlackMentions(text: string, userName: (id: string) => string | null | undefined): string {
  return text.replace(TOKEN, (whole, sigil: string, id: string, label: string | undefined) => {
    if (sigil === "@") return `@${label || userName(id) || id}`;
    if (sigil === "#") return `#${label || id}`;
    if (BROADCASTS.has(id)) return `@${id}`;
    if (id.startsWith("subteam^")) return label ? (label.startsWith("@") ? label : `@${label}`) : "@group";
    return label ?? whole;
  });
}

/** The people a message mentions, each once. */
export function slackMentionedUsers(text: string): string[] {
  return [...new Set([...text.matchAll(/<@([A-Z0-9]+)(?:\|[^>]*)?>/g)].map((m) => m[1]))];
}

export type SlackTextPart = { text: string } | { href: string; label: string };

/** The message as text and links, for display. */
export function slackTextParts(text: string): SlackTextPart[] {
  const parts: SlackTextPart[] = [];
  const pushText = (s: string) => {
    if (s) parts.push({ text: decode(formatSlackMentions(s, () => undefined)) });
  };
  let last = 0;
  for (const m of text.matchAll(LINK)) {
    pushText(text.slice(last, m.index));
    const href = decode(m[1]);
    parts.push({ href, label: m[2] ? decode(m[2]) : href.replace(/^mailto:/, "") });
    last = m.index + m[0].length;
  }
  pushText(text.slice(last));
  return parts;
}
