import { describe, expect, it } from "vitest";
import { pageCampusData, parsePageArgs } from "../../../../scripts/campus-pagination.ts";

describe("bounded cached query pages", () => {
  it("preserves all top-level collections and metadata across byte-limited Unicode pages", () => {
    const data = { revision: 3, items: Array.from({ length: 120 }, (_, id) => ({ id, body: "合成正文".repeat(300) })), warnings: ["覆盖未知"], sources: [{ scope: "one" }] };
    const collected = { items: [] as unknown[], warnings: [] as unknown[], sources: [] as unknown[] };
    let cursor: string | undefined;
    let pages = 0;
    do {
      const page = pageCampusData(data, "account:tasks.list", { pageSize: 100, cursor });
      expect(Buffer.byteLength(JSON.stringify(page))).toBeLessThan(65536);
      const result = page.data as typeof data;
      expect(result.revision).toBe(3);
      for (const key of ["items", "warnings", "sources"] as const) collected[key].push(...result[key]);
      cursor = page.page.nextCursor ?? undefined;
      pages++;
    } while (cursor);
    expect(pages).toBeGreaterThan(2);
    expect(collected).toEqual({ items: data.items, warnings: data.warnings, sources: data.sources });
  });
  it("rejects expired/cross-account cursors, invalid page arguments and oversized individual records", () => {
    const page = pageCampusData([1, 2], "one", { pageSize: 1 });
    const cursor = page.page.nextCursor!;
    expect(() => pageCampusData([1, 2, 3], "one", { pageSize: 1, cursor })).toThrow("CURSOR_EXPIRED");
    expect(() => pageCampusData([1, 2], "two", { pageSize: 1, cursor })).toThrow("CURSOR_EXPIRED");
    expect(() => pageCampusData([1], "one", { pageSize: 1, cursor: "invalid" })).toThrow("INVALID_CURSOR");
    expect(() => pageCampusData(["x".repeat(65536)], "one", { pageSize: 1 })).toThrow("RECORD_TOO_LARGE");
    for (const args of [{ pageSize: 0 }, { pageSize: 101 }, { pageSize: 1.5 }, { cursor: null }, { sql: "SELECT" }]) expect(() => parsePageArgs(args)).toThrow("INVALID_REQUEST");
    expect(parsePageArgs({})).toBeNull();
  });
});
