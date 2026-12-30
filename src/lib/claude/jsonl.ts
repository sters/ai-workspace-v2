/**
 * Incremental JSONL parsing that survives a line which is not JSON.
 * `Bun.JSONL.parseChunk` stops at one and never reads past it, so a stray line
 * on the CLI's stdout would end the stream there. Returns what was parsed and
 * the text still waiting for the rest of its line.
 */
export function parseJsonlChunk<T>(buffer: string): { values: T[]; rest: string } {
  const values: T[] = [];
  let rest = buffer;
  for (;;) {
    const result = Bun.JSONL.parseChunk(rest);
    values.push(...(result.values as T[]));
    rest = rest.slice(result.read);
    if (!result.error) return { values, rest };
    const badLine = rest.trimStart();
    const newline = badLine.indexOf("\n");
    if (newline === -1) return { values, rest };
    rest = badLine.slice(newline + 1);
  }
}
