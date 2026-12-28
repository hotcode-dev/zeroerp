import { describe, expect, it } from "bun:test";
import { parseJsonObject } from "../src/json-utils.ts";

describe("parseJsonObject (shared defensive JSONB parser)", () => {
  it("passes through an already-materialized object untouched", () => {
    const obj = { a: 1, nested: { b: 2 } };
    expect(parseJsonObject(obj)).toBe(obj);
  });

  it("parses a JSON object string", () => {
    expect(parseJsonObject('{"a":1,"b":"x"}')).toEqual({ a: 1, b: "x" });
  });

  it("returns {} for null, undefined, and empty-string inputs", () => {
    expect(parseJsonObject(null)).toEqual({});
    expect(parseJsonObject(undefined)).toEqual({});
    expect(parseJsonObject("")).toEqual({});
  });

  it("returns {} for malformed JSON", () => {
    expect(parseJsonObject("{not json")).toEqual({});
  });

  it("returns {} for JSON primitives and null literals", () => {
    expect(parseJsonObject("42")).toEqual({});
    expect(parseJsonObject("true")).toEqual({});
    expect(parseJsonObject('"str"')).toEqual({});
    expect(parseJsonObject("null")).toEqual({});
  });

  it("returns {} for non-string, non-object inputs", () => {
    expect(parseJsonObject(42)).toEqual({});
    expect(parseJsonObject(true)).toEqual({});
  });

  it("passes through arrays as-is (matches all four prior private copies)", () => {
    const arr = [1, 2, 3];
    expect(parseJsonObject(arr) as unknown).toBe(arr);
    const parsed = parseJsonObject("[1,2,3]") as unknown;
    expect(Array.isArray(parsed)).toBe(true);
    expect(parsed).toEqual([1, 2, 3]);
  });
});
