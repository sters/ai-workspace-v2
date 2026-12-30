import { CLAUDE_MODELS } from "@/types/claude";
import type { AppConfig, OperationTypeSettings } from "@/types/config";
import type { OperationType } from "@/types/operation";

export const CONFIG_DEFAULTS: AppConfig = {
  workspaceRoot: null,
  server: {
    port: 3741,
    chatPort: 3742,
    disableAccessLog: false,
  },
  claude: {
    path: null,
    trustClones: false,
    // Full IDs for the smaller models, as the step defaults pin them (`model.ts`).
    models: [CLAUDE_MODELS.OPUS, CLAUDE_MODELS.SONNET_5_6, CLAUDE_MODELS.HAIKU_5_5],
  },
  operations: {
    maxConcurrent: 3,
    // Sized to the review fan-out: `2..3 children per repo + 1 cross-repo`, so
    // 8 covers a two-repo workspace outright and leaves a three-repo one only
    // slightly queued. Raising it costs concurrency, not tokens — the same
    // children run either way, just compressed in time.
    maxGroupConcurrency: 8,
    claudeTimeoutMinutes: 20,
    functionTimeoutMinutes: 3,
    defaultInteractionLevel: "mid",
    // 15 absorbs a typical review follow-up round in one call; the batch
    // boundary is still worth keeping beyond that, since it is where the
    // executor gets fresh context and the remaining-work re-read (see
    // execute.ts) resumes a batch that ran long.
    batchSize: 15,
    fetchIntervalMinutes: 10,
    waitOutUsageLimit: true,
    typeOverrides: {},
  },
  chat: {
    model: null,
  },
  suggest: {
    enabled: true,
  },
  hooks: {
    sessionStartGitContext: true,
    blockDangerousBash: true,
  },
  slack: {
    enabled: false,
    botToken: "",
    appToken: "",
    allowedUserIds: [],
    chatModel: CLAUDE_MODELS.SONNET_5_6,
    chatEffort: "medium",
    chatHeartbeatMs: 1 * 60 * 1000,
    chatMaxTurnMs: 18 * 60 * 1000,
    chatProgressModel: CLAUDE_MODELS.HAIKU_5_5,
    memoryEnabled: true,
    inboxUserId: null,
    inboxBroadcastMentions: false,
    userToken: "",
  },
};

// A record rather than a list, so a new type cannot be left out.
const OPERATION_TYPES: Record<OperationType, true> = {
  init: true,
  "init-from-pr": true,
  execute: true,
  review: true,
  "create-pr": true,
  "update-todo": true,
  "update-readme": true,
  "add-repository": true,
  "validate-pr-comments": true,
  "check-pr-triage": true,
  "post-review-findings": true,
  "resolve-base-conflicts": true,
  "plan-verification": true,
  verify: true,
  "create-todo": true,
  delete: true,
  "workspace-prune": true,
  "operation-prune": true,
  "mcp-auth": true,
  "claude-login": true,
  batch: true,
  autonomous: true,
  search: true,
  discovery: true,
  "aggregate-suggestions": true,
  "prune-suggestions": true,
  "harvest-lessons": true,
  "plan-scheduled-task": true,
  "scheduled-task": true,
  "draft-inbox-reply": true,
  "slack-chat": true,
};

/** All valid OperationType values. Used to recognize per-operation sub-sections. */
export const OPERATION_TYPE_NAMES: ReadonlySet<string> = new Set(Object.keys(OPERATION_TYPES));

/** Setting keys that can be overridden per operation type. */
export const OVERRIDABLE_SETTINGS_KEYS = new Set<keyof OperationTypeSettings>([
  "claudeTimeoutMinutes",
  "functionTimeoutMinutes",
  "defaultInteractionLevel",
  "batchSize",
  "model",
  "effort",
  "steps",
]);

export const MODELS_LINE =
  "#   models: [<model>, ...]         # the models any model setting may name; others are ignored with a warning";

export const INBOX_USER_LINE =
  "#   inboxUserId: null               # Slack user ID whose mentions / DMs / threads the inbox collects; null = no inbox";
export const INBOX_BROADCAST_LINE =
  "#   inboxBroadcastMentions: false   # whether @here / @channel / @everyone alone put a message in the inbox";
export const USER_TOKEN_LINE =
  '#   userToken: "{ENV:AIW_SLACK_USER_TOKEN}"   # xoxp-... of that user; reads threads for reply drafts and sends replies as them';

export interface ConfigKeyDef {
  key: string;
  /** null = top-level key or section header */
  section: string | null;
  /** Default commented-out line to add when missing */
  defaultLine: string;
}

/** Registry of all known config keys, in canonical order. */
export const KNOWN_CONFIG_KEYS: ConfigKeyDef[] = [
  { key: "workspaceRoot", section: null, defaultLine: "# workspaceRoot: /path/to/ai-workspace" },
  { key: "server", section: null, defaultLine: "# server:" },
  { key: "port", section: "server", defaultLine: "#   port: 3741" },
  { key: "chatPort", section: "server", defaultLine: "#   chatPort: 3742" },
  {
    key: "disableAccessLog",
    section: "server",
    defaultLine: "#   disableAccessLog: false   # true silences the web server's API access log",
  },
  { key: "claude", section: null, defaultLine: "# claude:" },
  { key: "path", section: "claude", defaultLine: "#   path: null           # null = auto-detect" },
  {
    key: "trustClones",
    section: "claude",
    defaultLine:
      "#   trustClones: false   # true marks each clone trusted in ~/.claude.json, so chats open without the add-dir trust prompt",
  },
  { key: "models", section: "claude", defaultLine: MODELS_LINE },
  { key: "operations", section: null, defaultLine: "# operations:" },
  { key: "maxConcurrent", section: "operations", defaultLine: "#   maxConcurrent: 3" },
  {
    key: "maxGroupConcurrency",
    section: "operations",
    defaultLine:
      "#   maxGroupConcurrency: 8         # Claude children started at once within one parallel group (per group, so it multiplies with maxConcurrent)",
  },
  { key: "claudeTimeoutMinutes", section: "operations", defaultLine: "#   claudeTimeoutMinutes: 20" },
  { key: "functionTimeoutMinutes", section: "operations", defaultLine: "#   functionTimeoutMinutes: 3" },
  {
    key: "defaultInteractionLevel",
    section: "operations",
    defaultLine: "#   defaultInteractionLevel: mid   # low / mid / high",
  },
  {
    key: "batchSize",
    section: "operations",
    defaultLine: "#   batchSize: 15                  # TODO groups per batch in execute operations",
  },
  {
    key: "fetchIntervalMinutes",
    section: "operations",
    defaultLine:
      "#   fetchIntervalMinutes: 10       # reuse a clone fetched less than N minutes ago when setting up a worktree (0 = always fetch)",
  },
  {
    key: "waitOutUsageLimit",
    section: "operations",
    defaultLine:
      "#   waitOutUsageLimit: true        # on a usage limit, wait for the reset and retry the Claude child instead of failing",
  },
  {
    key: "model",
    section: "operations",
    defaultLine: "#   model: null                    # null = per-step default; one of claude.models",
  },
  {
    key: "effort",
    section: "operations",
    defaultLine: "#   effort: null                   # null = per-step default (low / medium / high / xhigh / max)",
  },
  { key: "chat", section: null, defaultLine: "# chat:" },
  {
    key: "model",
    section: "chat",
    defaultLine:
      "#   model: null                    # default model for interactive chat, one of claude.models (null = CLI default)",
  },
  { key: "suggest", section: null, defaultLine: "# suggest:" },
  {
    key: "enabled",
    section: "suggest",
    defaultLine: "#   enabled: true                  # false disables the post-operation workspace-suggestion feature",
  },
  { key: "hooks", section: null, defaultLine: "# hooks:" },
  {
    key: "sessionStartGitContext",
    section: "hooks",
    defaultLine: "#   sessionStartGitContext: true   # inject git branch+status into SessionStart",
  },
  {
    key: "blockDangerousBash",
    section: "hooks",
    defaultLine:
      "#   blockDangerousBash: true        # PreToolUse(Bash) blocks rm -rf /, git push --force, git reset --hard",
  },
  { key: "slack", section: null, defaultLine: "# slack:" },
  {
    key: "enabled",
    section: "slack",
    defaultLine: "#   enabled: false                  # opt-in; spawns a Socket Mode bot process",
  },
  {
    key: "botToken",
    section: "slack",
    defaultLine: '#   botToken: "{ENV:AIW_SLACK_BOT_TOKEN}"   # xoxb-... ; supports {ENV:VAR} substitution',
  },
  {
    key: "appToken",
    section: "slack",
    defaultLine: '#   appToken: "{ENV:AIW_SLACK_APP_TOKEN}"   # xapp-... ; Socket Mode app-level token',
  },
  {
    key: "allowedUserIds",
    section: "slack",
    defaultLine: "#   allowedUserIds: []              # Slack user IDs allowed to invoke commands; empty = none",
  },
  {
    key: "chatModel",
    section: "slack",
    defaultLine:
      "#   chatModel: <model>              # model for read-only conversation (non-init mentions), one of claude.models; null = CLI default",
  },
  {
    key: "chatEffort",
    section: "slack",
    defaultLine:
      "#   chatEffort: medium              # conversation effort level (low / medium / high / max, null = CLI default)",
  },
  {
    key: "chatHeartbeatMs",
    section: "slack",
    defaultLine:
      "#   chatHeartbeatMs: 60000          # post interim progress to the thread every N ms while a turn runs",
  },
  {
    key: "chatMaxTurnMs",
    section: "slack",
    defaultLine: "#   chatMaxTurnMs: 1080000          # hard cap per turn (ms) before giving up (18 min)",
  },
  {
    key: "chatProgressModel",
    section: "slack",
    defaultLine:
      "#   chatProgressModel: <model>      # model that summarizes interim progress to one line, one of claude.models; null = disable",
  },
  {
    key: "memoryEnabled",
    section: "slack",
    defaultLine: "#   memoryEnabled: true             # per-user memory the conversation can read/write via sqlite3",
  },
  { key: "inboxUserId", section: "slack", defaultLine: INBOX_USER_LINE },
  { key: "inboxBroadcastMentions", section: "slack", defaultLine: INBOX_BROADCAST_LINE },
  { key: "userToken", section: "slack", defaultLine: USER_TOKEN_LINE },
];

/**
 * Legacy top-level keys that the migrator should recognize (and therefore not
 * comment out as "unknown") but should never add to a new or partial config
 * file. `openers` (and the older `editor` / `terminal`, converted to it by
 * `normalizeRawConfig`) is read once by a database migration to seed the
 * `openers` table; `watcher` is read once by the worker to seed the built-in
 * PR watcher task.
 */
export const LEGACY_TOP_LEVEL_KEYS: ReadonlySet<string> = new Set(["editor", "terminal", "openers", "watcher"]);
