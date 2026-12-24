import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { _resetWorkspaceRoot, setWorkspaceRoot } from "@/lib/config";
import { getVapidDetails } from "@/lib/web-push/vapid";

// Runs the installed web-push: its types come from a separate package, so a
// changed export passes the type check.
describe("getVapidDetails", () => {
  let root: string;

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "aiw-vapid-"));
    _resetWorkspaceRoot();
    setWorkspaceRoot(root);
  });

  afterEach(() => {
    _resetWorkspaceRoot();
    fs.rmSync(root, { recursive: true, force: true });
  });

  it("generates a key pair and saves it for the next start", () => {
    const { publicKey, privateKey } = getVapidDetails();
    expect(Buffer.from(publicKey, "base64url")).toHaveLength(65);
    const saved = JSON.parse(fs.readFileSync(path.join(root, ".ai-workspace", "vapid-keys.json"), "utf-8"));
    expect(saved).toEqual({ publicKey, privateKey });
  });
});
