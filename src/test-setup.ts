import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// Use in-memory SQLite for all tests
import { _setDbPath, _resetDb } from "@/lib/db";
_setDbPath(":memory:");

// Set up a temporary workspace root so config.ts doesn't warn about missing AIW_WORKSPACE_ROOT
const testRoot = fs.mkdtempSync(path.join(os.tmpdir(), "ai-workspace-test-"));
fs.mkdirSync(path.join(testRoot, "workspace"), { recursive: true });
process.env.AIW_WORKSPACE_ROOT = testRoot;

// Fixture repositories commit a lot, and a developer's global commit.gpgsign would sign each one.
// Bun hands a child the environment the process started with unless `env` is given, so a test
// that spawns git passes `process.env` for this to reach it.
Object.assign(process.env, {
  GIT_CONFIG_COUNT: "1",
  GIT_CONFIG_KEY_0: "commit.gpgsign",
  GIT_CONFIG_VALUE_0: "false",
});

afterAll(() => {
  _resetDb();
  fs.rmSync(testRoot, { recursive: true, force: true });
});

if (typeof document !== "undefined") await import("./test-setup-dom");
