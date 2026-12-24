import { describe, expect, it } from "bun:test";
import { formatSlackMentions, slackMentionedUsers, slackTextParts } from "@/lib/inbox/slack-text";

describe("formatSlackMentions", () => {
  it("writes people, channels, groups and broadcasts the way Slack shows them", () => {
    const names = (id: string) => ({ U1: "alice" })[id];
    expect(formatSlackMentions("<@U1> and <@U9>", names)).toBe("@alice and @U9");
    expect(formatSlackMentions("<@U1|al> see <#C1|general> and <#C2>", names)).toBe("@al see #general and #C2");
    expect(formatSlackMentions("<!here> <!channel> <!everyone|everyone>", names)).toBe("@here @channel @everyone");
    expect(formatSlackMentions("<!subteam^S1|@foo-bar> <!subteam^S2|team> <!subteam^S3>", names)).toBe(
      "@foo-bar @team @group",
    );
  });

  it("leaves links alone", () => {
    expect(formatSlackMentions("see <https://example.com/a|the doc>", () => undefined)).toBe(
      "see <https://example.com/a|the doc>",
    );
  });
});

describe("slackMentionedUsers", () => {
  it("lists each person mentioned once", () => {
    expect(slackMentionedUsers("<@U1> <@U2|bob> <@U1> <!here>")).toEqual(["U1", "U2"]);
  });
});

describe("slackTextParts", () => {
  it("splits out links, formats the rest and decodes Slack's escapes", () => {
    expect(
      slackTextParts("<!here> read <https://example.com/a?b=1&amp;c=2|the doc> &lt;now&gt; <mailto:a@example.com>"),
    ).toEqual([
      { text: "@here read " },
      { href: "https://example.com/a?b=1&c=2", label: "the doc" },
      { text: " <now> " },
      { href: "mailto:a@example.com", label: "a@example.com" },
    ]);
  });
});
