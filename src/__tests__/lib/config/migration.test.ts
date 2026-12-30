import { STEP_TYPES } from "@/types/pipeline";
import { describe, expect, it } from "bun:test";
import { migrateConfigContent, generateDefaultConfigContent } from "@/lib/config/migration";
import { CONFIG_DEFAULTS, KNOWN_CONFIG_KEYS } from "@/lib/config/defaults";

// The generated file documents each default as a commented-out line, and the
// migrator carries its own copy in KNOWN_CONFIG_KEYS. Both are hand-maintained
// strings, so a changed default silently leaves two copies stating the old one.
describe("migration: documented defaults match the real defaults", () => {
  const scalars = Object.entries(CONFIG_DEFAULTS.operations).filter(
    ([, v]) => typeof v === "number" || typeof v === "boolean",
  );

  it.each(scalars)("operations.%s is documented as %s in the generated config", (key, value) => {
    const line = generateDefaultConfigContent()
      .split("\n")
      .find((l) => new RegExp(`^#\\s+${key}:`).test(l));
    expect(line, `no generated line for operations.${key}`).toBeDefined();
    expect(line).toMatch(new RegExp(`^#\\s+${key}: ${value}\\b`));
  });

  it.each(scalars)("operations.%s's migrator hint states %s", (key, value) => {
    const def = KNOWN_CONFIG_KEYS.find((k) => k.section === "operations" && k.key === key);
    expect(def, `operations.${key} is missing from KNOWN_CONFIG_KEYS`).toBeDefined();
    expect(def!.defaultLine).toMatch(new RegExp(`^#\\s+${key}: ${value}\\b`));
  });
});

describe("migration: model support", () => {
  it("model is valid in operations section (not commented out)", () => {
    const input = ["operations:", "  model: sonnet", ""].join("\n");
    const result = migrateConfigContent(input);
    const lines = result.split("\n");
    const activeLine = lines.find((l) => /^\s{2}model: sonnet$/.test(l));
    expect(activeLine).toBeDefined();
  });

  it("arbitrary step type names inside steps block are not commented out", () => {
    const input = [
      "operations:",
      "  execute:",
      "    model: opus",
      "    steps:",
      "      my-custom-step:",
      "        model: haiku",
      "      another-step:",
      "        model: sonnet",
      "",
    ].join("\n");
    const result = migrateConfigContent(input);
    expect(result).toContain("      my-custom-step:");
    expect(result).toContain("        model: haiku");
    expect(result).toContain("      another-step:");
    expect(result).toContain("        model: sonnet");
  });

  it("unknown keys outside steps block are still commented out", () => {
    const input = [
      "operations:",
      "  review:",
      "    model: haiku",
      "    unknownKey: true",
      "    steps:",
      "      code-review:",
      "        model: sonnet",
      "",
    ].join("\n");
    const result = migrateConfigContent(input);
    expect(result).toContain("#     unknownKey: true");
    expect(result).toContain("      code-review:");
    expect(result).toContain("        model: sonnet");
  });

  it("adds suggest section when missing", () => {
    const input = ["operations:", "  bestOfN: 3", ""].join("\n");
    const result = migrateConfigContent(input);
    expect(result).toContain("# suggest:");
    expect(result).toContain("#   enabled: true");
  });

  it("preserves user-set suggest.enabled = false", () => {
    const input = ["suggest:", "  enabled: false", ""].join("\n");
    const result = migrateConfigContent(input);
    expect(result).toContain("suggest:");
    expect(result).toContain("  enabled: false");
  });

  it("documents the default pairing of every step type", () => {
    const result = migrateConfigContent("operations:\n  maxConcurrent: 3\n");
    // A step type missing here means the hint block drifted from STEP_DEFAULT_MODELS.
    const block = result.slice(
      result.indexOf("Built-in step defaults"),
      result.indexOf("Per-operation-type overrides"),
    );
    const named = new Set(block.match(/[a-z]+(?:-[a-z]+)+|\bexecute\b|\bresearch\b|(?<!-)\bverify\b(?!-)/g));
    for (const step of Object.values(STEP_TYPES)) expect(named, step).toContain(step);
    // The defaults pin full IDs, so no pairing names a bare alias.
    expect(result).not.toMatch(/# {3}# {3}(sonnet|haiku) \//);
  });
});

describe("migration: old config upgrade", () => {
  it("adds model line to old operations section missing it", () => {
    const input = [
      "operations:",
      "  maxConcurrent: 3",
      "  claudeTimeoutMinutes: 20",
      "  functionTimeoutMinutes: 3",
      "  defaultInteractionLevel: mid",
      "  bestOfN: 0",
      "",
    ].join("\n");
    const result = migrateConfigContent(input);
    expect(result).toContain("#   model:");
  });

  it.each([
    {
      name: "pre-model hint block",
      oldHint: [
        "#   # Per-operation-type overrides (any setting above except maxConcurrent):",
        "#   # <operation-type>:              # init / execute / review / create-pr / update-todo / etc.",
        "#   #   claudeTimeoutMinutes: 20",
        "#   #   functionTimeoutMinutes: 3",
        "#   #   defaultInteractionLevel: mid",
        "#   #   bestOfN: 0",
      ],
    },
    {
      name: "pre-effort hint block",
      oldHint: [
        "#   # Built-in step defaults (override via steps.<step-type>.model):",
        "#   #   sonnet: create-pr, coordinate-todos, review-todos, best-of-n-reviewer,",
        "#   #           plan-todo-from-review, discover-constraints, autonomous-gate,",
        "#   #           verify-readme, code-review",
        "#   #   haiku:  collect-reviews, verify-todo, deep-search",
        "#   #   (all others: CLI default)",
        "#   # Per-operation-type overrides (any setting above except maxConcurrent):",
        "#   # <operation-type>:              # init / execute / review / create-pr / update-todo / etc.",
        "#   #   model: <model>",
        "#   #   steps:",
        "#   #     <step-type>:",
        "#   #       model: <model>",
      ],
    },
  ])("replaces the $name with the current hint block", ({ oldHint }) => {
    const input = ["operations:", "  bestOfN: 0", ...oldHint, "", "editor: code {path}", ""].join("\n");
    const result = migrateConfigContent(input);
    expect(result).toContain("#   # Built-in step defaults");
    expect(result).toContain("cost-per-task");
    expect(result).toContain("#   #   model: <model>");
    expect(result).toContain("#   #   effort: high");
    expect(result).toContain("#   #       effort: low");
    // Exactly one hint block survives (the stale one is removed, not duplicated)
    const lines = result.split("\n");
    expect(lines.filter((l) => l.includes("Per-operation-type overrides"))).toHaveLength(1);
    // The migrated block must match the freshly generated one exactly. Asserting
    // equality rather than a line count keeps this from needing an edit every
    // time a step moves between rungs.
    const hintBlock = (content: string) => {
      const ls = content.split("\n");
      const start = ls.findIndex((l) => l.includes("Built-in step defaults"));
      let end = start + 1;
      while (end < ls.length && ls[end].startsWith("#   #")) end++;
      return ls.slice(start, end);
    };
    expect(hintBlock(result).length).toBeGreaterThan(1);
    expect(hintBlock(result)).toEqual(hintBlock(generateDefaultConfigContent()));
  });

  it("is idempotent: migrating generated default content is a no-op", () => {
    const content = generateDefaultConfigContent();
    expect(migrateConfigContent(content)).toBe(content);
  });

  it("is idempotent: migrating already-migrated content is a no-op", () => {
    const oldInput = [
      "operations:",
      "  bestOfN: 0",
      "#   # Per-operation-type overrides (any setting above except maxConcurrent):",
      "#   # <operation-type>:              # init / execute / review / create-pr / update-todo / etc.",
      "#   #   claudeTimeoutMinutes: 20",
      "#   #   functionTimeoutMinutes: 3",
      "#   #   defaultInteractionLevel: mid",
      "#   #   bestOfN: 0",
      "",
      "editor: code {path}",
      "",
    ].join("\n");
    const firstMigration = migrateConfigContent(oldInput);
    const secondMigration = migrateConfigContent(firstMigration);
    expect(secondMigration).toBe(firstMigration);
  });

  it("full old config migrates to include model and new hints", () => {
    // Simulates an old config.yml that was generated before model/steps support
    const oldConfig = [
      "# ai-workspace configuration",
      "# All fields are optional.",
      "",
      "# workspaceRoot: /path/to/ai-workspace",
      "",
      "# server:",
      "#   port: 3741",
      "#   chatPort: 3742",
      "",
      "# claude:",
      "#   path: null           # null = auto-detect",
      "",
      "# operations:",
      "#   maxConcurrent: 3",
      "#   claudeTimeoutMinutes: 20",
      "#   functionTimeoutMinutes: 3",
      "#   defaultInteractionLevel: mid   # low / mid / high",
      "#   bestOfN: 0                     # 0 = disabled, 2-5 = parallel candidates",
      "#   # Per-operation-type overrides (any setting above except maxConcurrent):",
      "#   # <operation-type>:              # init / execute / review / create-pr / update-todo / etc.",
      "#   #   claudeTimeoutMinutes: 20",
      "#   #   functionTimeoutMinutes: 3",
      "#   #   defaultInteractionLevel: mid",
      "#   #   bestOfN: 0",
      "",
      "# editor: code {path}",
      "# terminal: open -a Terminal {path}",
      "",
    ].join("\n");
    const result = migrateConfigContent(oldConfig);

    expect(result).toContain("#   model:");
    expect(result).toContain("#   #   model: <model>");
    expect(result).toContain("#   #   steps:");

    expect(migrateConfigContent(result)).toBe(result);
  });

  it("comments out an unknown key's values with it, so the file still parses", () => {
    const content = [
      "server:",
      "  port: 4000",
      "  unknown:",
      "    - x",
      "foo:",
      "  - a",
      "bar:",
      "- b",
      "chat:",
      "  model: opus",
      "",
    ].join("\n");
    const parsed = Bun.YAML.parse(migrateConfigContent(content));
    expect(parsed).toEqual({ server: { port: 4000 }, chat: { model: "opus" } });
  });

  it("keeps the settings of every operation type", () => {
    const content = "operations:\n  batchSize: 10\n  verify:\n    model: opus\n";
    expect(Bun.YAML.parse(migrateConfigContent(content))).toEqual({
      operations: { batchSize: 10, verify: { model: "opus" } },
    });
  });
});
