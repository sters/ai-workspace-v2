import { beforeEach, describe, expect, it } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { _resetConfig, _resetWorkspaceRoot, setWorkspaceRoot } from "@/lib/config";
import { _resetDb, _setDbPath, getDb } from "@/lib/db";
import { listInboxReactions, listOpeners, setInboxReactions, setOpeners } from "@/lib/db/settings-lists";

/** A fresh database under a workspace root whose config.yml reads `configYml`. */
function freshDb(configYml?: string) {
  _resetDb();
  _resetConfig();
  _resetWorkspaceRoot();
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "aiw-settings-lists-"));
  if (configYml !== undefined) {
    fs.mkdirSync(path.join(root, ".ai-workspace"), { recursive: true });
    fs.writeFileSync(path.join(root, ".ai-workspace", "config.yml"), configYml);
  }
  setWorkspaceRoot(root);
  _setDbPath(":memory:");
  getDb();
}

describe("db/settings-lists", () => {
  beforeEach(() => freshDb());

  it("starts with the default reactions", () => {
    expect(listInboxReactions()).toEqual(["+1", "eyes", "ok_men"]);
  });

  it("keeps the reactions in the order given, each once", () => {
    setInboxReactions(["pray", "+1", "pray"]);
    expect(listInboxReactions()).toEqual(["pray", "+1"]);
    setInboxReactions([]);
    expect(listInboxReactions()).toEqual([]);
  });

  it("starts with the default openers when config.yml names none", () => {
    expect(listOpeners().map((o) => o.name)).toEqual(["Editor (VSCode)", "Terminal"]);
  });

  it("takes the openers config.yml had, leaving out entries that would not open anything", () => {
    freshDb(
      [
        "openers:",
        "  - name: Cursor",
        "    command: cursor {path}",
        "  - name: Broken",
        "    command: cursor",
        "",
      ].join("\n"),
    );
    expect(listOpeners()).toEqual([{ name: "Cursor", command: "cursor {path}" }]);
  });

  it("takes the legacy editor key as an opener", () => {
    freshDb("editor: zed {path}\n");
    expect(listOpeners()).toEqual([{ name: "Editor (VSCode)", command: "zed {path}" }]);
  });

  it("keeps the openers in the order given", () => {
    setOpeners([
      { name: "B", command: "b {path}" },
      { name: "A", command: "a {path}" },
    ]);
    expect(listOpeners().map((o) => o.name)).toEqual(["B", "A"]);
  });
});
