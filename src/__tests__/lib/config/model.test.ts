import { describe, expect, it, beforeEach, afterEach } from "bun:test";
import { resolveModel, STEP_DEFAULT_MODELS } from "@/lib/config/model";
import { CONFIG_DEFAULTS } from "@/lib/config/defaults";
import { _resetConfig, _setConfigFilePath } from "@/lib/config/resolver";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { stringify } from "yaml";

function writeTempConfig(config: Record<string, unknown>): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "model-test-"));
  const filePath = path.join(dir, "config.yml");
  fs.writeFileSync(filePath, stringify(config), "utf-8");
  return filePath;
}

describe("resolveModel", () => {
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

  function setConfig(config: Record<string, unknown>) {
    tmpConfigPath = writeTempConfig(config);
    _setConfigFilePath(tmpConfigPath);
    _resetConfig();
  }

  it("returns undefined when no model is configured", () => {
    setConfig({});
    expect(resolveModel("execute")).toBeUndefined();
  });

  it("returns operation type model over global", () => {
    setConfig({
      operations: {
        model: "claude-sonnet-5-6",
        execute: { model: "opus" },
      },
    });
    expect(resolveModel("execute")).toBe("opus");
    // Other operation types still fall back to global
    expect(resolveModel("review")).toBe("claude-sonnet-5-6");
  });

  it("returns step model over operation type model", () => {
    setConfig({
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
    expect(resolveModel("review", "code-review")).toBe("opus");
    // Other steps fall back to operation type model
    expect(resolveModel("review", "verify-todo")).toBe("claude-sonnet-5-6");
    // No step specified falls back to operation type model
    expect(resolveModel("review")).toBe("claude-sonnet-5-6");
  });

  it("returns explicitModel over step model (highest priority)", () => {
    setConfig({
      operations: {
        review: {
          model: "claude-sonnet-5-6",
          steps: {
            "code-review": { model: "opus" },
          },
        },
      },
    });
    expect(resolveModel("review", "code-review", "haiku")).toBe("haiku");
  });

  it("falls back to global when operation type has no model", () => {
    setConfig({
      operations: {
        model: "claude-haiku-5-5",
        review: {
          steps: {
            "code-review": { model: "opus" },
          },
        },
      },
    });
    // Step with explicit model
    expect(resolveModel("review", "code-review")).toBe("opus");
    // No step or step without model falls back to global
    expect(resolveModel("review")).toBe("claude-haiku-5-5");
    expect(resolveModel("review", "verify-todo")).toBe("claude-haiku-5-5");
  });
});

describe("code defaults", () => {
  it("name only models in the default model list", () => {
    const used = [
      ...Object.values(STEP_DEFAULT_MODELS),
      CONFIG_DEFAULTS.slack.chatModel,
      CONFIG_DEFAULTS.slack.chatProgressModel,
    ];
    expect(used.filter((m) => m && !CONFIG_DEFAULTS.claude.models.includes(m))).toEqual([]);
  });
});
