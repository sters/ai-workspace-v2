/**
 * Prompt for `draft-inbox-reply`: write the reply a person could send to a
 * Slack conversation in their inbox. The draft is shown to them to edit and
 * send; the agent itself posts nothing.
 */

import { fenceFor } from "@/lib/change-comments";
import { NO_WORKSPACE_REFERENCES, STOP_WHEN_ANSWERED } from "./shared";

export const INBOX_REPLY_SCHEMA = {
  type: "object",
  properties: {
    draft: { type: "string", description: "The reply, ready to post as written." },
  },
  required: ["draft"],
  additionalProperties: false,
} as const;

export function buildInboxReplyPrompt(input: {
  /** The Slack user the reply is written as. */
  me: string;
  title: string;
  transcript: string;
  /** The workspace the conversation is being worked on in, if any. */
  workspacePath: string | null;
}): string {
  const fence = fenceFor(input.transcript);
  return `# Draft a Slack reply

You draft the reply that <@${input.me}> could send next in the conversation below (${input.title}). They will read your draft, edit it, and send it themselves.

## Conversation
Messages are \`@<user id>: <text>\`; <@${input.me}>'s own messages are theirs.
${fence}
${input.transcript}
${fence}

## How to draft
- Answer what is being asked of <@${input.me}>: a question, a request, a review. When the answer depends on facts you can check — a pull request's state, what the code does, a workspace's progress — check them with the read-only tools you have (\`gh\`, \`git\`, reading files${input.workspacePath ? `, the workspace at ${input.workspacePath}` : ""}, the ai-workspace tools that list and read workspaces) and give the facts, with links.
- When you cannot find out something the reply needs, write the reply around it and leave a short \`[[...]]\` placeholder saying what to fill in, rather than guessing.
- Write as <@${input.me}>, in the conversation's language and tone, as briefly as the answer allows. No greeting or sign-off beyond what the conversation itself uses.
- Post nothing, react to nothing, and change nothing anywhere — even where a tool would let you. The draft is your whole output.

${NO_WORKSPACE_REFERENCES}

${STOP_WHEN_ANSWERED}

## Result
Return JSON with "draft": the reply text in Slack's markup (\`*bold*\`, \`<url|text>\`), ready to post as written.`;
}
