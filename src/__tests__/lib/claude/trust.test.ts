import { describe, it, expect, beforeEach, afterEach } from "bun:test";
import { mkdtemp, mkdir, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { trustDirectory } from "@/lib/claude/trust";

let tmp: string;
let claudeJson: string;

beforeEach(async () => {
  tmp = await mkdtemp(path.join(os.tmpdir(), "aiw-trust-"));
  claudeJson = path.join(tmp, ".claude.json");
});

afterEach(async () => {
  await rm(tmp, { recursive: true, force: true });
});

async function readProjects(): Promise<Record<string, Record<string, unknown>>> {
  return JSON.parse(await readFile(claudeJson, "utf-8")).projects;
}

describe("trustDirectory", () => {
  it("marks the directory trusted and keeps everything else in the file", async () => {
    const repo = path.join(tmp, "repo");
    await mkdir(repo);
    await writeFile(
      claudeJson,
      JSON.stringify({ numStartups: 3, projects: { "/other": { hasTrustDialogAccepted: false } } }),
    );

    await trustDirectory(repo, claudeJson);

    const config = JSON.parse(await readFile(claudeJson, "utf-8"));
    expect(config.numStartups).toBe(3);
    expect(config.projects["/other"]).toEqual({ hasTrustDialogAccepted: false });
    expect(config.projects[await realpath(repo)]).toEqual({
      hasTrustDialogAccepted: true,
    });
  });

  it("keeps the project's existing entry fields", async () => {
    const repo = path.join(tmp, "repo");
    await mkdir(repo);
    const real = await realpath(repo);
    await writeFile(claudeJson, JSON.stringify({ projects: { [real]: { allowedTools: ["Bash"] } } }));

    await trustDirectory(repo, claudeJson);

    expect((await readProjects())[real]).toEqual({ allowedTools: ["Bash"], hasTrustDialogAccepted: true });
  });

  it("records the resolved path, which is what Claude Code looks up", async () => {
    const repo = path.join(tmp, "repo");
    await mkdir(repo);
    const link = path.join(tmp, "link");
    await symlink(repo, link);
    await writeFile(claudeJson, "{}");

    await trustDirectory(link, claudeJson);

    const real = await realpath(repo);
    expect(Object.keys(await readProjects())).toEqual([real]);
  });

  it("loses no directory when several are trusted at once", async () => {
    const repos = ["a", "b", "c", "d"].map((n) => path.join(tmp, n));
    await Promise.all(repos.map((r) => mkdir(r)));
    await writeFile(claudeJson, "{}");

    await Promise.all(repos.map((r) => trustDirectory(r, claudeJson)));

    expect(Object.keys(await readProjects())).toHaveLength(4);
  });
});
