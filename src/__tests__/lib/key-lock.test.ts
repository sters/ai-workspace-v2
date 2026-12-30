import { describe, expect, it } from "bun:test";
import { KeyLock } from "@/lib/key-lock";

describe("KeyLock", () => {
  it("runs one key's functions one at a time, in order, past a failure", async () => {
    const lock = new KeyLock();
    const log: string[] = [];
    const step = (name: string, ms: number, fail = false) =>
      lock.run("a", async () => {
        log.push(`${name}+`);
        await Bun.sleep(ms);
        log.push(`${name}-`);
        if (fail) throw new Error(name);
        return name;
      });

    const results = await Promise.allSettled([step("1", 10, true), step("2", 1), step("3", 0)]);

    expect(log).toEqual(["1+", "1-", "2+", "2-", "3+", "3-"]);
    expect(results.map((r) => r.status)).toEqual(["rejected", "fulfilled", "fulfilled"]);
  });

  it("does not make different keys wait on each other", async () => {
    const lock = new KeyLock();
    const blocked = Promise.withResolvers<void>();
    const first = lock.run("a", () => blocked.promise);
    expect(await lock.run("b", async () => "done")).toBe("done");
    blocked.resolve();
    await first;
  });
});
