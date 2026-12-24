import { describe, it, expect, vi, beforeEach, afterAll } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const filePath = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "aiw-settings-")), ".ai-workspace", "config.yml");
const mockResetConfig = vi.fn();

vi.mock("@/lib/config", () => ({
  getConfigFilePath: () => filePath,
  _resetConfig: () => mockResetConfig(),
}));

async function callGET() {
  const mod = await import("@/app/api/aiw-settings/route");
  const response = await mod.GET();
  return { status: response.status, data: await response.json() };
}

async function callPOST(body: Record<string, unknown>) {
  const mod = await import("@/app/api/aiw-settings/route");
  const request = new Request("http://localhost:3741/api/aiw-settings", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const response = await mod.POST(request);
  return { status: response.status, data: await response.json() };
}

beforeEach(() => {
  fs.rmSync(path.dirname(filePath), { recursive: true, force: true });
  mockResetConfig.mockReset();
});

afterAll(() => fs.rmSync(path.dirname(path.dirname(filePath)), { recursive: true, force: true }));

describe("GET /api/aiw-settings", () => {
  it("returns config content when file exists", async () => {
    fs.mkdirSync(path.dirname(filePath));
    fs.writeFileSync(filePath, "workspaceRoot: /path/to/workspace\n");

    const { status, data } = await callGET();
    expect(status).toBe(200);
    expect(data.filePath).toBe(filePath);
    expect(data.exists).toBe(true);
    expect(data.content).toBe("workspaceRoot: /path/to/workspace\n");
  });

  it("returns exists=false when file does not exist", async () => {
    const { status, data } = await callGET();
    expect(status).toBe(200);
    expect(data.exists).toBe(false);
    expect(data.content).toBeNull();
  });
});

describe("POST /api/aiw-settings", () => {
  it("writes valid YAML and resets config cache", async () => {
    const content = "workspaceRoot: /new/path\nserver:\n  port: 4000\n";
    const { status, data } = await callPOST({ content });
    expect(status).toBe(200);
    expect(data.ok).toBe(true);
    expect(fs.readFileSync(filePath, "utf-8")).toBe(content);
    expect(mockResetConfig).toHaveBeenCalled();
  });

  it("returns 400 when content is not a string", async () => {
    const { status, data } = await callPOST({ content: 123 });
    expect(status).toBe(400);
    expect(data.error).toContain("content is required");
  });

  it("returns 400 for invalid YAML", async () => {
    const { status, data } = await callPOST({ content: "key: [invalid: yaml:" });
    expect(status).toBe(400);
    expect(data.error).toContain("Invalid YAML");
  });

  it("returns 400 when YAML parses to a non-object", async () => {
    const { status, data } = await callPOST({ content: "just a string" });
    expect(status).toBe(400);
    expect(data.error).toContain("YAML mapping");
  });

  it("returns 400 for a list or several documents, which are no settings mapping", async () => {
    for (const content of ["- a\n- b", "a: 1\n---\nb: 2"]) {
      expect((await callPOST({ content })).status).toBe(400);
    }
    expect(fs.existsSync(filePath)).toBe(false);
  });

  it("accepts YAML comments-only content", async () => {
    const content = "# ai-workspace configuration\n# workspaceRoot: /path\n";
    const { status, data } = await callPOST({ content });
    expect(status).toBe(200);
    expect(data.ok).toBe(true);
  });
});
