import { beforeEach, describe, expect, it } from "bun:test";
import { _resetDb, _setDbPath, getDb } from "@/lib/db";
import { GET, PUT } from "@/app/api/openers/route";

const put = (openers: unknown) =>
  PUT(new Request("http://localhost/", { method: "PUT", body: JSON.stringify({ openers }) }));
const names = async () => ((await (await GET()).json()).openers as { name: string }[]).map((o) => o.name);

describe("/api/openers", () => {
  beforeEach(() => {
    _resetDb();
    _setDbPath(":memory:");
    getDb();
  });

  it("replaces the list", async () => {
    expect((await put([{ name: " Cursor ", command: "cursor {path}" }])).status).toBe(200);
    expect(await names()).toEqual(["Cursor"]);
  });

  it("refuses a command without {path} or a repeated name, keeping the list", async () => {
    const before = await names();
    const noPath = await put([{ name: "Bad", command: "cursor" }]);
    expect(noPath.status).toBe(400);
    expect(JSON.stringify(await noPath.json())).toContain("{path}");
    expect(
      (
        await put([
          { name: "A", command: "a {path}" },
          { name: "A", command: "b {path}" },
        ])
      ).status,
    ).toBe(400);
    expect(await names()).toEqual(before);
  });
});
