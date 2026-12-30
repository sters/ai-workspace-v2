import { describe, expect, it } from "bun:test";
import { parseJsonlChunk } from "@/lib/claude/jsonl";

describe("parseJsonlChunk", () => {
  it("skips a line that is not JSON and reads on", () => {
    expect(parseJsonlChunk('{"a":1}\nwarning: x\n{"b":2}\n')).toMatchObject({ values: [{ a: 1 }, { b: 2 }] });
    expect(parseJsonlChunk('[debug] x\n\nmore\n{"a":1}\n').values).toEqual([{ a: 1 }]);
  });

  it("keeps an unfinished line for the next chunk", () => {
    const first = parseJsonlChunk('{"a":1}\n{"b":');
    expect(first.values).toEqual([{ a: 1 }]);
    expect(parseJsonlChunk(first.rest + "2}\n").values).toEqual([{ b: 2 }]);
  });
});
