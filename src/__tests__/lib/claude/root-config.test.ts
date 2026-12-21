import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { rootConfigArgs } from "@/lib/claude/root-config";
import { _resetConfig, _resetWorkspaceRoot, setWorkspaceRoot } from "@/lib/config";

describe("rootConfigArgs", () => {
  let root: string;
  let ws: string;

  const write = (rel: string, value: unknown) => {
    const p = path.join(root, rel);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, JSON.stringify(value));
    return p;
  };

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "aiw-root-config-"));
    ws = path.join(root, "workspace", "ws1");
    fs.mkdirSync(ws, { recursive: true });
    setWorkspaceRoot(root);
    _resetConfig();
  });

  afterEach(() => {
    _resetConfig();
    _resetWorkspaceRoot();
    fs.rmSync(root, { recursive: true, force: true });
  });

  it("adds nothing for a CLI started from the root, which reads them itself", async () => {
    write(".claude/settings.local.json", { permissions: { allow: ["WebFetch"] } });
    write(".mcp.json", { mcpServers: {} });
    expect(await rootConfigArgs(root)).toEqual([]);
    expect(await rootConfigArgs(`${root}/`)).toEqual([]);
  });

  it("adds nothing when the root has no config", async () => {
    expect(await rootConfigArgs(ws)).toEqual([]);
  });

  it("passes the root's only settings file and its MCP config to a CLI started elsewhere", async () => {
    const local = write(".claude/settings.local.json", { permissions: { allow: ["WebFetch"] } });
    const mcp = write(".mcp.json", { mcpServers: {} });
    expect(await rootConfigArgs(ws)).toEqual(["--mcp-config", mcp, "--settings", local]);
  });

  // The CLI reads only the last --settings, so both files go in as one.
  it("merges both settings files as the CLI layers them: lists combined, local wins a single value", async () => {
    write(".claude/settings.json", { model: "shared-model", permissions: { allow: ["Read", "WebFetch"] } });
    write(".claude/settings.local.json", { model: "local-model", permissions: { allow: ["WebFetch", "Bash(ls)"] } });

    const args = await rootConfigArgs(ws);
    expect(args[0]).toBe("--settings");
    expect(JSON.parse(fs.readFileSync(args[1], "utf-8"))).toEqual({
      model: "local-model",
      permissions: { allow: ["Read", "WebFetch", "Bash(ls)"] },
    });
  });

  it("leaves an unreadable pair for the CLI to report, passing the local file", async () => {
    fs.mkdirSync(path.join(root, ".claude"), { recursive: true });
    fs.writeFileSync(path.join(root, ".claude", "settings.json"), "{ nope");
    const local = write(".claude/settings.local.json", {});
    expect(await rootConfigArgs(ws)).toEqual(["--settings", local]);
  });
});
