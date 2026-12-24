import { describe, it, expect, vi, beforeEach } from "bun:test";

let botToken = "xoxb-test";
vi.mock("@/lib/config", async (importOriginal) => {
  const realConfig = await importOriginal<typeof import("@/lib/config")>();
  return {
    ...realConfig,
    getConfig: () => {
      const config = realConfig.getConfig();
      return { ...config, slack: { ...config.slack, botToken } };
    },
  };
});

const postMessage = vi.fn(
  async (_args: Record<string, unknown>) => ({ ok: true, ts: "1700000000.000100" }) as Record<string, unknown>,
);
const tokens: string[] = [];
vi.mock("@slack/web-api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@slack/web-api")>()),
  WebClient: class {
    chat = { postMessage };
    constructor(token: string) {
      tokens.push(token);
    }
  },
}));

const { handleMcpMessage } = await import("@/lib/mcp/protocol");
const { MCP_TOOLS } = await import("@/app/api/mcp/tools");

async function send(args: Record<string, unknown>) {
  const res = (await handleMcpMessage(
    { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "send_slack_message_as_bot", arguments: args } },
    MCP_TOOLS,
  )) as { result: { content: { text: string }[]; isError?: boolean } };
  return { text: res.result.content[0].text, isError: res.result.isError ?? false };
}

const ARGS = { channel: "C0123", text: "Deployed.", userRequest: 'Post "Deployed." to #deploys as the bot.' };

beforeEach(() => {
  botToken = "xoxb-test";
  postMessage.mockClear();
  tokens.length = 0;
});

describe("send_slack_message_as_bot", () => {
  it("posts with the bot token, in the thread when one is given", async () => {
    const res = await send({ ...ARGS, threadTs: "1699999999.000001" });
    expect(res.isError).toBe(false);
    expect(tokens).toEqual(["xoxb-test"]);
    expect(postMessage).toHaveBeenCalledWith({ channel: "C0123", text: "Deployed.", thread_ts: "1699999999.000001" });
    expect(JSON.parse(res.text)).toMatchObject({ channel: "C0123", ts: "1700000000.000100" });
  });

  it("sends nothing without the user's request quoted", async () => {
    const res = await send({ channel: "C0123", text: "Deployed." });
    expect(res.isError).toBe(true);
    expect(postMessage).not.toHaveBeenCalled();
  });

  it("sends nothing when no bot token is configured", async () => {
    botToken = "";
    const res = await send(ARGS);
    expect(res.isError).toBe(true);
    expect(res.text).toContain("slack.botToken");
    expect(postMessage).not.toHaveBeenCalled();
  });

  it("reports Slack's error", async () => {
    postMessage.mockImplementationOnce(async () => {
      throw Object.assign(new Error("An API error occurred: not_in_channel"), { data: { error: "not_in_channel" } });
    });
    const res = await send(ARGS);
    expect(res.isError).toBe(true);
    expect(res.text).toContain("not_in_channel");
  });
});
