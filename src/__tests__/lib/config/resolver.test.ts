import { describe, expect, it, beforeEach, afterEach, spyOn } from "bun:test";
import { mergeConfig, getOperationConfig, _resetConfig, _setConfigFilePath } from "@/lib/config/resolver";
import { CONFIG_DEFAULTS } from "@/lib/config/defaults";
import type { AppConfig } from "@/types/config";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

function writeTempConfig(config: Record<string, unknown>): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "resolver-test-"));
  const filePath = path.join(dir, "config.yml");
  fs.writeFileSync(filePath, Bun.YAML.stringify(config), "utf-8");
  return filePath;
}

// mergeConfig picks env > file > default through one shared helper for every
// scalar field, and app-config.test.ts covers that chain. What is left here is
// the behaviour that helper does *not* give you for free.
describe("mergeConfig", () => {
  // For these settings an explicit null is a value, not an absence.
  it("file config can null out chat.model", () => {
    const result = mergeConfig(CONFIG_DEFAULTS, { chat: { model: null } } as Partial<AppConfig>, {});
    expect(result.chat.model).toBeNull();
  });

  it("takes a key or a step written without a value as not set", () => {
    const file = { operations: { batchSize: null, typeOverrides: { execute: { steps: { execute: null } } } } };
    const result = mergeConfig(CONFIG_DEFAULTS, file as unknown as Partial<AppConfig>, {});
    expect(result.operations.batchSize).toBe(CONFIG_DEFAULTS.operations.batchSize);
    expect(result.operations.typeOverrides.execute?.steps).toEqual({ execute: {} });
  });
});

describe("model list", () => {
  it("ignores, with a warning, every configured model the list does not name", () => {
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    const result = mergeConfig(
      CONFIG_DEFAULTS,
      {
        operations: {
          model: "sonnet",
          typeOverrides: { review: { model: "gpt", steps: { "code-review": { model: "haiku", effort: "low" } } } },
        },
        chat: { model: "claude-haiku-5-5" },
        slack: { chatModel: "sonnet", chatProgressModel: "haiku" },
      } as unknown as Partial<AppConfig>,
      {},
    );
    const warnings = warn.mock.calls.length;
    warn.mockRestore();

    expect(result.operations.model).toBeUndefined();
    expect(result.operations.typeOverrides.review?.model).toBeUndefined();
    expect(result.operations.typeOverrides.review?.steps?.["code-review"]).toEqual({ effort: "low" });
    expect(result.chat.model).toBe("claude-haiku-5-5");
    expect(result.slack.chatModel).toBe(CONFIG_DEFAULTS.slack.chatModel);
    expect(result.slack.chatProgressModel).toBe(CONFIG_DEFAULTS.slack.chatProgressModel);
    expect(warnings).toBe(5);
  });

  it("accepts a model that a configured list adds, leaving fields at their code default alone", () => {
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    const result = mergeConfig(
      CONFIG_DEFAULTS,
      { claude: { models: ["claude-opus-5-5"] }, chat: { model: "claude-opus-5-5" } } as Partial<AppConfig>,
      {},
    );
    const warnings = warn.mock.calls.length;
    warn.mockRestore();
    expect(result.claude.models).toEqual(["claude-opus-5-5"]);
    expect(result.chat.model).toBe("claude-opus-5-5");
    expect(result.slack.chatModel).toBe(CONFIG_DEFAULTS.slack.chatModel);
    expect(warnings).toBe(0);
  });
});

describe("getOperationConfig", () => {
  let tmpConfigPath: string | null = null;

  beforeEach(() => {
    _resetConfig();
  });

  afterEach(() => {
    _resetConfig();
    _setConfigFilePath(null);
    if (tmpConfigPath) {
      try {
        fs.rmSync(path.dirname(tmpConfigPath), { recursive: true, force: true });
      } catch {
        /* ignore */
      }
      tmpConfigPath = null;
    }
  });

  it("returns model and steps from type override", () => {
    tmpConfigPath = writeTempConfig({
      operations: {
        model: "claude-haiku-5-5",
        review: {
          model: "claude-sonnet-5-6",
          steps: {
            "code-review": { model: "opus" },
          },
        },
      },
    });
    _setConfigFilePath(tmpConfigPath);
    _resetConfig();

    const cfg = getOperationConfig("review");
    expect(cfg.model).toBe("claude-sonnet-5-6");
    expect(cfg.steps?.["code-review"]?.model).toBe("opus");
  });

  it("falls back to global model when no type override model", () => {
    tmpConfigPath = writeTempConfig({
      operations: {
        model: "claude-haiku-5-5",
      },
    });
    _setConfigFilePath(tmpConfigPath);
    _resetConfig();

    const cfg = getOperationConfig("execute");
    expect(cfg.model).toBe("claude-haiku-5-5");
    expect(cfg.steps).toBeUndefined();
  });
});
