import { describe, expect, it } from "bun:test";
import { isLocalOrigin, isTrustedOrigin } from "@/lib/web/origin";

describe("isLocalOrigin", () => {
  it.each([
    [null, true],
    ["http://localhost:3741", true],
    ["http://127.0.0.1:3741", true],
    ["http://[::1]:3741", true],
    ["https://evil.example.com", false],
    ["http://localhost.evil.example.com", false],
    ["not a url", false],
  ])("%s → %s", (origin, expected) => {
    expect(isLocalOrigin(origin)).toBe(expected);
  });
});

describe("isTrustedOrigin", () => {
  const from = (headers: Record<string, string>) =>
    isTrustedOrigin(new Request("http://x/", { method: "POST", headers }));

  it("takes the UI under any name of this machine, whatever the port", () => {
    expect(from({ origin: "http://dev-box:3741", host: "dev-box:3742" })).toBe(true);
    expect(
      from({ origin: "https://aiw.example.com", host: "localhost:3741", "x-forwarded-host": "aiw.example.com" }),
    ).toBe(true);
    expect(from({})).toBe(true);
  });

  it("refuses another site's page", () => {
    expect(from({ origin: "https://evil.example.com", host: "localhost:3741" })).toBe(false);
    expect(from({ origin: "null", host: "localhost:3741" })).toBe(false);
  });
});
