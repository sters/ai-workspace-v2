import type { ClaudeEffort, ClaudeModel } from "./claude";
import type { OperationType } from "./operation";
import type { InteractionLevel } from "./prompts";

/** Per-step settings within an operation type override. */
export interface StepSettings {
  model?: ClaudeModel;
  effort?: ClaudeEffort;
}

/** Settings that can be overridden per operation type. */
export interface OperationTypeSettings {
  claudeTimeoutMinutes: number;
  functionTimeoutMinutes: number;
  defaultInteractionLevel: InteractionLevel;
  /** Number of TODO groups to process per batch in execute operations. */
  batchSize: number;
  /** Default Claude model for this operation type. */
  model?: ClaudeModel;
  /** Default Claude CLI --effort level for this operation type. */
  effort?: ClaudeEffort;
  /** Per-step model / effort overrides within this operation type. */
  steps?: Record<string, StepSettings>;
}

export interface AppConfig {
  workspaceRoot: string | null;

  server: {
    port: number;
    chatPort: number;
    /** Silence the web server's API access log. */
    disableAccessLog: boolean;
  };

  claude: {
    path: string | null;
    /** Mark each clone trusted in ~/.claude.json when a worktree is set up from it, so `--add-dir` of its worktrees asks nothing. */
    trustClones: boolean;
    /**
     * The models config may name and a scheduled task may pin. A configured
     * model outside it is ignored with a warning; code defaults are not checked.
     */
    models: ClaudeModel[];
  };

  operations: OperationTypeSettings & {
    maxConcurrent: number;
    /**
     * Max Claude children started concurrently within one parallel group.
     * Applies per group, not globally, so it multiplies with `maxConcurrent`.
     */
    maxGroupConcurrency: number;
    /**
     * A clone fetched less than this many minutes ago is used as it is when a
     * worktree is set up from it. 0 fetches every time.
     */
    fetchIntervalMinutes: number;
    /**
     * When a Claude child fails on an exhausted usage allowance, wait for the
     * reset and run it again instead of failing the operation.
     */
    waitOutUsageLimit: boolean;
    /** Per-operation-type setting overrides. Keys are OperationType values. */
    typeOverrides: Partial<Record<OperationType, Partial<OperationTypeSettings>>>;
  };

  /** Settings for the interactive WebSocket chat sessions. */
  chat: {
    /** Default Claude model. null = CLI default. */
    model: ClaudeModel | null;
  };

  /** External tools that can open a workspace path (editor, terminal, etc.). */
  openers: Opener[];

  /** Background workspace-suggestion feature (incidental observations from operation transcripts). */
  suggest: {
    /** When false, no suggestions are generated after operations complete. */
    enabled: boolean;
  };

  /** Auto-managed Claude Code hooks written into .claude/settings.local.json. */
  hooks: {
    /** Inject `git branch` + `git status --short` as SessionStart additionalContext. */
    sessionStartGitContext: boolean;
    /** Block `rm -rf /...`, `git push --force` (without --force-with-lease), `git reset --hard`. */
    blockDangerousBash: boolean;
  };

  /**
   * Slack bot integration. When enabled, a separate Bun process opens a Socket
   * Mode connection and answers mentions. Token strings support `{ENV:VAR_NAME}`
   * substitution at config load time.
   */
  slack: {
    /** Master switch. When false, the slack-server process is not spawned. */
    enabled: boolean;
    /** Bot User OAuth Token (`xoxb-...`). */
    botToken: string;
    /** App-Level Token (`xapp-...`) used to open the Socket Mode connection. */
    appToken: string;
    /**
     * Slack user IDs (e.g. `U01234ABC`) allowed to invoke commands.
     * Empty array = no one is allowed (fail closed). Mentions from
     * non-allowed users are silently ignored.
     */
    allowedUserIds: string[];
    /**
     * Model for the conversation (mentions that aren't a command).
     * null = CLI default.
     */
    chatModel: ClaudeModel | null;
    /** Claude CLI --effort level for the read-only conversation. null = CLI default. */
    chatEffort: ClaudeEffort | null;
    /**
     * Interval (ms) at which a still-running conversation turn posts an interim
     * progress snapshot back to the Slack thread. Default 60000 (1 min).
     */
    chatHeartbeatMs: number;
    /**
     * Hard cap (ms) on a single conversation turn. When exceeded the turn is
     * killed and reported as timed out (the CLI session is persisted so the
     * thread can resume). Default 1080000 (18 min).
     */
    chatMaxTurnMs: number;
    /**
     * Model used to compress an interim progress snapshot into a one-line
     * status before posting it to the thread. Default "haiku" (cheap). null
     * disables summarization — heartbeats then post only a bare "still working"
     * marker instead of any assistant text.
     */
    chatProgressModel: ClaudeModel | null;
    /**
     * When true, the read-only conversation is given a per-Slack-user memory
     * database (`.ai-workspace/slack-memory.sqlite`) it can read/write via the
     * `sqlite3` CLI to recall/persist facts across threads. Default true.
     */
    memoryEnabled: boolean;
    /**
     * The Slack user whose inbox the bot keeps, from the messages the app
     * receives on their behalf (its user-scoped `message.*` subscriptions).
     * Messages received for anyone else are dropped. null = no inbox.
     */
    inboxUserId: string | null;
    /** Whether `@here` / `@channel` / `@everyone` alone put a message in the inbox. Default false. */
    inboxBroadcastMentions: boolean;
    /**
     * That user's OAuth token (`xoxp-...`): reads a thread for a reply draft
     * and posts the reply as them. Empty = the inbox only collects.
     */
    userToken: string;
    /** Emoji names (no colons) offered on an inbox item to react with as the user and mark it done. */
    inboxReactions: string[];
  };
}

/**
 * A user-defined external tool (editor, terminal, browser, ...) that can be
 * launched to open a workspace or repository path.
 *
 * Names must be unique across `openers`. The `command` must contain the
 * `{path}` placeholder which is replaced with the target absolute path.
 */
export interface Opener {
  /** Unique display name. Shown in the "Open in..." menu. */
  name: string;
  /** Shell command. `{path}` is replaced with the target path. */
  command: string;
}
