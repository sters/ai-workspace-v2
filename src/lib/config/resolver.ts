import fs from "node:fs";
import path from "node:path";
import { parse as parseYaml } from "yaml";
import type { AppConfig, Opener, OperationTypeSettings } from "@/types/config";
import type { OperationType } from "@/types/operation";
import { CONFIG_DEFAULTS, OPERATION_TYPE_NAMES } from "./defaults";
import { substituteEnvVars } from "./env-substitution";
import { getWorkspaceConfigFilePath } from "./workspace-dir";

/**
 * Normalize a raw YAML-parsed config object: extract per-operation-type
 * override objects from `operations` into `operations.typeOverrides`.
 *
 * In the YAML file, users write:
 * ```yaml
 * operations:
 *   batchSize: 15
 *   review:
 *     model: sonnet
 * ```
 *
 * The YAML parser produces `{ operations: { batchSize: 15, review: { model: "sonnet" } } }`.
 * This function moves the `review` object into `operations.typeOverrides.review`.
 */
export function normalizeRawConfig(raw: Record<string, unknown>): Partial<AppConfig> {
  const result = { ...raw };

  if (result.operations && typeof result.operations === "object" && !Array.isArray(result.operations)) {
    const ops = { ...(result.operations as Record<string, unknown>) };
    const typeOverrides: Record<string, Partial<OperationTypeSettings>> = {};

    for (const key of Object.keys(ops)) {
      if (OPERATION_TYPE_NAMES.has(key) && ops[key] && typeof ops[key] === "object" && !Array.isArray(ops[key])) {
        typeOverrides[key] = ops[key] as Partial<OperationTypeSettings>;
        delete ops[key];
      }
    }

    if (Object.keys(typeOverrides).length > 0) {
      ops.typeOverrides = typeOverrides;
    }

    result.operations = ops;
  }

  // Legacy migration: convert deprecated `editor` / `terminal` top-level keys
  // into the new `openers` array. Only applied if `openers` isn't already set
  // (so explicit user values win and the migration is idempotent).
  const hasOpeners = Array.isArray((result as Record<string, unknown>).openers);
  const legacyEditor = typeof (result as Record<string, unknown>).editor === "string"
    ? ((result as Record<string, unknown>).editor as string)
    : null;
  const legacyTerminal = typeof (result as Record<string, unknown>).terminal === "string"
    ? ((result as Record<string, unknown>).terminal as string)
    : null;
  if (!hasOpeners && (legacyEditor || legacyTerminal)) {
    const migrated: Opener[] = [];
    if (legacyEditor) migrated.push({ name: "Editor (VSCode)", command: legacyEditor });
    if (legacyTerminal) migrated.push({ name: "Terminal", command: legacyTerminal });
    (result as Record<string, unknown>).openers = migrated;
    console.warn(
      "[app-config] Migrated legacy `editor` / `terminal` keys to `openers`. " +
        "Update config.yml to remove the deprecation warning.",
    );
  }
  // Drop legacy keys so they don't leak into the merged AppConfig.
  delete (result as Record<string, unknown>).editor;
  delete (result as Record<string, unknown>).terminal;

  return result as Partial<AppConfig>;
}

/**
 * Validate the `openers` array. Throws ConfigValidationError on the first
 * problem encountered (so the error message is actionable). Called by the
 * `/api/config` route — not at config load time, so a malformed `openers`
 * doesn't break unrelated parts of the dashboard.
 */
export function validateOpeners(value: unknown): asserts value is Opener[] {
  if (!Array.isArray(value)) {
    throw new ConfigValidationError("openers must be an array");
  }
  const seen = new Set<string>();
  for (let i = 0; i < value.length; i++) {
    const entry = value[i];
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      throw new ConfigValidationError(
        `openers[${i}] must be an object with name + command`,
      );
    }
    const e = entry as Record<string, unknown>;
    if (typeof e.name !== "string" || e.name.trim() === "") {
      throw new ConfigValidationError(
        `openers[${i}].name must be a non-empty string`,
      );
    }
    if (typeof e.command !== "string" || !e.command.includes("{path}")) {
      throw new ConfigValidationError(
        `openers[${i}].command must contain the "{path}" placeholder`,
      );
    }
    if (seen.has(e.name)) {
      throw new ConfigValidationError(
        `openers[${i}].name "${e.name}" is duplicated; names must be unique`,
      );
    }
    seen.add(e.name);
  }
}

/** Thrown when the `openers` array fails validation. */
export class ConfigValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConfigValidationError";
  }
}

/**
 * Load and parse a YAML config file. Returns a partial config object or null
 * if the file doesn't exist or fails to parse.
 */
export function loadConfigFile(
  filePath: string,
): Partial<AppConfig> | null {
  try {
    if (!fs.existsSync(filePath)) return null;
    const raw = fs.readFileSync(filePath, "utf-8");
    const parsed = parseYaml(raw);
    if (!parsed || typeof parsed !== "object") return null;
    const substituted = substituteEnvVars(parsed) as Record<string, unknown>;
    return normalizeRawConfig(substituted);
  } catch (err) {
    console.warn(`[app-config] Failed to load config from ${filePath}:`, err);
    return null;
  }
}

function envOverrides(): Partial<AppConfig> {
  const result: Partial<AppConfig> = {};

  if (process.env.AIW_WORKSPACE_ROOT) {
    result.workspaceRoot = process.env.AIW_WORKSPACE_ROOT;
  }

  const port = process.env.AIW_PORT ? parseInt(process.env.AIW_PORT, 10) : undefined;
  const chatPort = process.env.AIW_CHAT_PORT
    ? parseInt(process.env.AIW_CHAT_PORT, 10)
    : undefined;
  const disableAccessLogEnv = process.env.AIW_DISABLE_ACCESS_LOG;
  const disableAccessLog =
    disableAccessLogEnv !== undefined
      ? disableAccessLogEnv === "true" || disableAccessLogEnv === "1"
      : undefined;
  if (
    (port !== undefined && !Number.isNaN(port)) ||
    (chatPort !== undefined && !Number.isNaN(chatPort)) ||
    disableAccessLog !== undefined
  ) {
    const serverOverride: Partial<AppConfig["server"]> = {};
    if (port !== undefined && !Number.isNaN(port)) serverOverride.port = port;
    if (chatPort !== undefined && !Number.isNaN(chatPort)) serverOverride.chatPort = chatPort;
    if (disableAccessLog !== undefined) serverOverride.disableAccessLog = disableAccessLog;
    result.server = serverOverride as AppConfig["server"];
  }

  if (process.env.AIW_CLAUDE_PATH) {
    const claudeOverride: Partial<AppConfig["claude"]> = { ...result.claude, path: process.env.AIW_CLAUDE_PATH };
    result.claude = claudeOverride as AppConfig["claude"];
  }

  return result;
}

/**
 * Merge config layers: defaults <- fileConfig <- envOverrides.
 * Only defined values override; undefined/missing keys fall through.
 */
export function mergeConfig(
  defaults: AppConfig,
  fileConfig: Partial<AppConfig> | null,
  env: Partial<AppConfig>,
): AppConfig {
  return restrictModels(mergeSources(defaults, fileConfig, env), defaults);
}

/** Drops, with a warning, each configured model `claude.models` does not name; the field falls back to its default. */
function restrictModels(cfg: AppConfig, defaults: AppConfig): AppConfig {
  const allowed = new Set(cfg.claude.models);
  const keep = <T extends string | null | undefined>(where: string, value: T, fallback: T): T => {
    // A field left at its code default is not the person's choice, so the list does not apply to it.
    if (!value || value === fallback || allowed.has(value)) return value;
    console.warn(`[app-config] ${where}: model "${value}" is not in claude.models; ignoring it.`);
    return fallback;
  };

  const typeOverrides: AppConfig["operations"]["typeOverrides"] = {};
  for (const [type, override] of Object.entries(cfg.operations.typeOverrides) as [OperationType, Partial<OperationTypeSettings>][]) {
    const { model, steps, ...rest } = override;
    const kept: Partial<OperationTypeSettings> = { ...rest };
    if (keep(`operations.${type}.model`, model, undefined)) kept.model = model;
    if (steps) {
      kept.steps = Object.fromEntries(
        Object.entries(steps).map(([step, { model: stepModel, ...stepRest }]) => [
          step,
          keep(`operations.${type}.steps.${step}.model`, stepModel, undefined) ? { ...stepRest, model: stepModel } : stepRest,
        ]),
      );
    }
    typeOverrides[type] = kept;
  }

  return {
    ...cfg,
    operations: {
      ...cfg.operations,
      model: keep("operations.model", cfg.operations.model, defaults.operations.model),
      typeOverrides,
    },
    chat: { ...cfg.chat, model: keep("chat.model", cfg.chat.model, defaults.chat.model) },
    slack: {
      ...cfg.slack,
      chatModel: keep("slack.chatModel", cfg.slack.chatModel, defaults.slack.chatModel),
      chatProgressModel: keep("slack.chatProgressModel", cfg.slack.chatProgressModel, defaults.slack.chatProgressModel),
    },
  };
}

function mergeSources(
  defaults: AppConfig,
  fileConfig: Partial<AppConfig> | null,
  env: Partial<AppConfig>,
): AppConfig {
  const file = fileConfig ?? {};

  function pick<T>(envVal: T | undefined, fileVal: T | undefined, def: T): T {
    if (envVal !== undefined) return envVal;
    if (fileVal !== undefined) return fileVal;
    return def;
  }

  // Merge typeOverrides from file config (env doesn't support per-type overrides)
  const fileTypeOverrides = file.operations?.typeOverrides ?? {};
  const defaultTypeOverrides = defaults.operations.typeOverrides ?? {};
  const mergedTypeOverrides: AppConfig["operations"]["typeOverrides"] = {};

  // Collect all operation type keys from both defaults and file
  const allTypeKeys = new Set([
    ...Object.keys(defaultTypeOverrides),
    ...Object.keys(fileTypeOverrides),
  ]);

  for (const typeKey of allTypeKeys) {
    const defOverride = defaultTypeOverrides[typeKey as OperationType];
    const fileOverride = fileTypeOverrides[typeKey as OperationType];
    if (fileOverride || defOverride) {
      mergedTypeOverrides[typeKey as OperationType] = {
        ...defOverride,
        ...fileOverride,
      };
    }
  }

  return {
    workspaceRoot: pick(env.workspaceRoot, file.workspaceRoot, defaults.workspaceRoot),
    server: {
      port: pick(env.server?.port, file.server?.port, defaults.server.port),
      chatPort: pick(env.server?.chatPort, file.server?.chatPort, defaults.server.chatPort),
      disableAccessLog: pick(
        env.server?.disableAccessLog,
        file.server?.disableAccessLog,
        defaults.server.disableAccessLog,
      ),
    },
    claude: {
      path: pick(env.claude?.path, file.claude?.path, defaults.claude.path),
      trustClones: pick(env.claude?.trustClones, file.claude?.trustClones, defaults.claude.trustClones),
      models: pick(env.claude?.models, file.claude?.models, defaults.claude.models),
    },
    operations: {
      maxConcurrent: pick(
        env.operations?.maxConcurrent,
        file.operations?.maxConcurrent,
        defaults.operations.maxConcurrent,
      ),
      maxGroupConcurrency: pick(
        env.operations?.maxGroupConcurrency,
        file.operations?.maxGroupConcurrency,
        defaults.operations.maxGroupConcurrency,
      ),
      claudeTimeoutMinutes: pick(
        env.operations?.claudeTimeoutMinutes,
        file.operations?.claudeTimeoutMinutes,
        defaults.operations.claudeTimeoutMinutes,
      ),
      functionTimeoutMinutes: pick(
        env.operations?.functionTimeoutMinutes,
        file.operations?.functionTimeoutMinutes,
        defaults.operations.functionTimeoutMinutes,
      ),
      defaultInteractionLevel: pick(
        env.operations?.defaultInteractionLevel,
        file.operations?.defaultInteractionLevel,
        defaults.operations.defaultInteractionLevel,
      ),
      batchSize: pick(
        env.operations?.batchSize,
        file.operations?.batchSize,
        defaults.operations.batchSize,
      ),
      fetchIntervalMinutes: pick(
        env.operations?.fetchIntervalMinutes,
        file.operations?.fetchIntervalMinutes,
        defaults.operations.fetchIntervalMinutes,
      ),
      waitOutUsageLimit: pick(
        env.operations?.waitOutUsageLimit,
        file.operations?.waitOutUsageLimit,
        defaults.operations.waitOutUsageLimit,
      ),
      model: pick(
        env.operations?.model,
        file.operations?.model,
        defaults.operations.model,
      ),
      effort: pick(
        env.operations?.effort,
        file.operations?.effort,
        defaults.operations.effort,
      ),
      typeOverrides: mergedTypeOverrides,
    },
    chat: {
      model: pick(env.chat?.model, file.chat?.model, defaults.chat.model),
    },
    // openers is an array — file fully replaces defaults if present (no per-entry merging).
    openers: env.openers ?? file.openers ?? defaults.openers,
    suggest: {
      enabled: pick(env.suggest?.enabled, file.suggest?.enabled, defaults.suggest.enabled),
    },
    hooks: {
      sessionStartGitContext: pick(
        env.hooks?.sessionStartGitContext,
        file.hooks?.sessionStartGitContext,
        defaults.hooks.sessionStartGitContext,
      ),
      blockDangerousBash: pick(
        env.hooks?.blockDangerousBash,
        file.hooks?.blockDangerousBash,
        defaults.hooks.blockDangerousBash,
      ),
    },
    slack: {
      enabled: pick(env.slack?.enabled, file.slack?.enabled, defaults.slack.enabled),
      botToken: pick(env.slack?.botToken, file.slack?.botToken, defaults.slack.botToken),
      appToken: pick(env.slack?.appToken, file.slack?.appToken, defaults.slack.appToken),
      // Arrays: file replaces defaults entirely (no per-element merge).
      allowedUserIds: env.slack?.allowedUserIds ?? file.slack?.allowedUserIds ?? defaults.slack.allowedUserIds,
      chatModel: pick(env.slack?.chatModel, file.slack?.chatModel, defaults.slack.chatModel),
      chatEffort: pick(env.slack?.chatEffort, file.slack?.chatEffort, defaults.slack.chatEffort),
      chatHeartbeatMs: pick(env.slack?.chatHeartbeatMs, file.slack?.chatHeartbeatMs, defaults.slack.chatHeartbeatMs),
      chatMaxTurnMs: pick(env.slack?.chatMaxTurnMs, file.slack?.chatMaxTurnMs, defaults.slack.chatMaxTurnMs),
      chatProgressModel: pick(env.slack?.chatProgressModel, file.slack?.chatProgressModel, defaults.slack.chatProgressModel),
      memoryEnabled: pick(env.slack?.memoryEnabled, file.slack?.memoryEnabled, defaults.slack.memoryEnabled),
      inboxUserId: pick(env.slack?.inboxUserId, file.slack?.inboxUserId, defaults.slack.inboxUserId),
      inboxBroadcastMentions: pick(env.slack?.inboxBroadcastMentions, file.slack?.inboxBroadcastMentions, defaults.slack.inboxBroadcastMentions),
      userToken: pick(env.slack?.userToken, file.slack?.userToken, defaults.slack.userToken),
      inboxReactions: env.slack?.inboxReactions ?? file.slack?.inboxReactions ?? defaults.slack.inboxReactions,
    },
  };
}

/**
 * Get resolved settings for a specific operation type.
 * Per-type overrides take precedence over the global defaults.
 */
export function getOperationConfig(type: OperationType): OperationTypeSettings {
  const cfg = getConfig();
  const overrides = cfg.operations.typeOverrides?.[type];
  return {
    claudeTimeoutMinutes: overrides?.claudeTimeoutMinutes ?? cfg.operations.claudeTimeoutMinutes,
    functionTimeoutMinutes: overrides?.functionTimeoutMinutes ?? cfg.operations.functionTimeoutMinutes,
    defaultInteractionLevel: overrides?.defaultInteractionLevel ?? cfg.operations.defaultInteractionLevel,
    batchSize: overrides?.batchSize ?? cfg.operations.batchSize,
    model: overrides?.model ?? cfg.operations.model,
    effort: overrides?.effort ?? cfg.operations.effort,
    steps: overrides?.steps,
  };
}

const globalStore = globalThis as unknown as {
  __aiwAppConfig?: AppConfig | null;
  __aiwConfigFilePath?: string;
  __aiwWorkspaceRoot?: string;
};

/**
 * Set the workspace root early in startup. Must be called before getConfig().
 * This determines where config.yml and db.sqlite are stored.
 */
export function setWorkspaceRoot(root: string): void {
  globalStore.__aiwWorkspaceRoot = path.resolve(root);
}

/**
 * Get the workspace root, if set. Falls back to env var or cwd.
 */
export function getResolvedWorkspaceRoot(): string {
  if (globalStore.__aiwWorkspaceRoot) return globalStore.__aiwWorkspaceRoot;
  if (process.env.AIW_WORKSPACE_ROOT) return path.resolve(process.env.AIW_WORKSPACE_ROOT);
  return process.cwd();
}

/**
 * Get the active config file path based on current workspace root.
 * If `_setConfigFilePath()` was used (for testing), that takes precedence.
 */
export function getConfigFilePath(): string {
  if (globalStore.__aiwConfigFilePath) return globalStore.__aiwConfigFilePath;
  return getWorkspaceConfigFilePath(getResolvedWorkspaceRoot());
}

/**
 * Get the resolved app config (cached). Priority: env > config.yml > defaults.
 */
export function getConfig(): AppConfig {
  if (globalStore.__aiwAppConfig) return globalStore.__aiwAppConfig;
  const filePath = getConfigFilePath();
  const fileConfig = loadConfigFile(filePath);
  globalStore.__aiwAppConfig = mergeConfig(CONFIG_DEFAULTS, fileConfig, envOverrides());
  return globalStore.__aiwAppConfig;
}

/** Reset the cached config so the next getConfig() call reloads from disk. */
export function _resetConfig(): void {
  globalStore.__aiwAppConfig = null;
}

/** Reset the workspace root (for testing). */
export function _resetWorkspaceRoot(): void {
  delete globalStore.__aiwWorkspaceRoot;
}

/** Override the config file path (for testing). Pass null to restore default. */
export function _setConfigFilePath(p: string | null): void {
  if (p === null) {
    delete globalStore.__aiwConfigFilePath;
  } else {
    globalStore.__aiwConfigFilePath = p;
  }
}
