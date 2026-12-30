import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { checkPreExisting } from "@/lib/workspace/pre-existing-failure";

describe("checkPreExisting", () => {
  let repo: string;

  function git(...args: string[]): string {
    const identity = ["-c", "user.name=t", "-c", "user.email=t@t"];
    const result = Bun.spawnSync(["git", "-C", repo, ...identity, ...args]);
    if (!result.success) throw new Error(result.stderr.toString());
    return result.stdout.toString().trim();
  }
  const write = (file: string, text: string) => fs.writeFileSync(path.join(repo, file), text);
  const read = (file: string) => fs.readFileSync(path.join(repo, file), "utf-8");

  beforeEach(() => {
    repo = fs.mkdtempSync(path.join(os.tmpdir(), "aiw-preexisting-"));
    git("init", "-b", "main");
    git("config", "user.name", "t");
    git("config", "user.email", "t@t");
    write("a.txt", "base\n");
    git("add", ".");
    git("commit", "-m", "base");
    git("update-ref", "refs/remotes/origin/main", "HEAD");
    git("checkout", "-b", "feature");
    write("a.txt", "branch\n");
    git("commit", "-am", "branch");
  });
  afterEach(() => fs.rmSync(repo, { recursive: true, force: true }));

  it("tells a failure the merge-base shares from the branch's own", async () => {
    expect(await checkPreExisting("exit 1", repo, "main")).toBe("PRE-EXISTING");
    expect(await checkPreExisting("grep base a.txt", repo, "main")).toBe("FAIL");
  });

  it("returns to the branch and its uncommitted changes, even when the command rewrites files", async () => {
    write("a.txt", "edited\n");
    write("new.txt", "untracked\n");
    await checkPreExisting("echo generated > a.txt; exit 1", repo, "main");
    expect(git("branch", "--show-current")).toBe("feature");
    expect(read("a.txt")).toBe("edited\n");
    expect(read("new.txt")).toBe("untracked\n");
    expect(git("stash", "list")).toBe("");
  });

  it("leaves a stash that is not its own", async () => {
    write("a.txt", "someone else's\n");
    git("stash", "push", "-m", "other worktree");
    await checkPreExisting("exit 1", repo, "main");
    expect(git("stash", "list")).toContain("other worktree");
    expect(read("a.txt")).toBe("branch\n");
  });
});
