import { describe, expect, it } from "vitest";

import { toggleInList } from "../src/lib/utils.ts";

describe("toggleInList (shared array-membership toggle)", () => {
  it("appends the item when absent, without mutating the input list", () => {
    const list = ["a", "b"];
    const result = toggleInList(list, "c");
    expect(result).toEqual(["a", "b", "c"]);
    expect(list).toEqual(["a", "b"]); // input untouched
  });

  it("removes the item when present, without mutating the input list", () => {
    const list = ["a", "b", "c"];
    const result = toggleInList(list, "b");
    expect(result).toEqual(["a", "c"]);
    expect(list).toEqual(["a", "b", "c"]); // input untouched
  });

  it("toggles back and forth like the inlined sites (add -> remove round-trip)", () => {
    let selected: string[] = [];
    selected = toggleInList(selected, "perm-1");
    selected = toggleInList(selected, "perm-2");
    expect(selected).toEqual(["perm-1", "perm-2"]);
    selected = toggleInList(selected, "perm-1");
    expect(selected).toEqual(["perm-2"]);
    selected = toggleInList(selected, "perm-2");
    expect(selected).toEqual([]);
  });

  it("removes all duplicate occurrences, matching the original filter semantics", () => {
    expect(toggleInList(["a", "x", "a", "b"], "a")).toEqual(["x", "b"]);
  });

  it("accepts an empty list and adds to it", () => {
    expect(toggleInList([], "first")).toEqual(["first"]);
  });

  it("is generic over element types (not limited to strings)", () => {
    const ids = [1, 2, 3];
    expect(toggleInList(ids, 2)).toEqual([1, 3]);
    expect(toggleInList(ids, 4)).toEqual([1, 2, 3, 4]);
  });

  it("accepts readonly input arrays", () => {
    const frozen = Object.freeze(["a", "b"]);
    expect(toggleInList(frozen, "b")).toEqual(["a"]);
    expect(toggleInList(frozen, "c")).toEqual(["a", "b", "c"]);
  });
});
