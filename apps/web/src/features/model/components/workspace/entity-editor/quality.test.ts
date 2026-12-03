import { describe, expect, it } from "vitest";
import { parseQualityJson, qualityErrors } from "./quality";

const base = {
  id: "required",
  execution: "enforcement",
  definition: { type: "sql", expression: "COALESCE(Id >= 0, FALSE)" },
};

describe("quality v2 structural checks", () => {
  it("supports both definitions and monitoring input", () => {
    expect(
      qualityErrors({
        checks: [
          { ...base, severity: "info", onViolation: "drop", enabled: false },
          {
            ...base,
            id: "native",
            execution: "monitoring",
            definition: {
              type: "native",
              format: "json",
              value: { items: [{ nested: [null, true] }] },
            },
            input: { type: "sql", query: "SELECT 1", onEmpty: "no_data" },
          },
          {
            ...base,
            id: "yaml",
            definition: { type: "native", format: "yaml", value: "  sample\n" },
          },
          {
            ...base,
            id: "text",
            definition: { type: "native", format: "text", value: "" },
          },
        ],
      }),
    ).toEqual([]);
  });

  it.each([
    { enabled: "false" },
    { severity: "warn" },
    { onViolation: "skip" },
    { id: "invalid id" },
    { execution: "monitoring", onViolation: "keep" },
    { input: { type: "sql", query: "SELECT 1" } },
    { definition: { type: "sql", expression: "  " } },
    { definition: { type: "sql", expression: "TRUE", arguments: {} } },
    { definition: { type: "native", format: "json", value: "[]" } },
    { definition: { type: "native", format: "json", value: [] } },
    { definition: { type: "native", format: "json", value: [{}] } },
    { definition: { type: "native", format: "yaml", value: [] } },
  ])("rejects invalid check %o", (patch) => {
    expect(qualityErrors({ checks: [{ ...base, ...patch }] })).not.toEqual([]);
  });

  it("rejects duplicate IDs, out of range rates and references", () => {
    expect(
      qualityErrors({
        checks: [base, base],
        maxFailureRatePct: 101,
        references: {},
      }),
    ).toEqual(
      expect.arrayContaining([
        expect.stringContaining("unique"),
        expect.stringContaining("between 0 and 100"),
        expect.stringContaining("Unsupported Quality field"),
      ]),
    );
  });
});

describe("parseQualityJson", () => {
  it("preserves nested lists and objects", () => {
    expect(
      parseQualityJson(
        '{"items":[null, {"nested":[true,0.25,"9007199254740993"]}]}',
      ),
    ).toEqual({ items: [null, { nested: [true, 0.25, "9007199254740993"] }] });
    expect(parseQualityJson('{"limit":1e3}')).toEqual({ limit: 1000 });
  });

  it.each(["9007199254740993", "1e400", "1e-400", "1.0000000000000001"])(
    "rejects lossy input %s",
    (number) => {
      expect(() => parseQualityJson(`{"a":[${number}]}`)).toThrow(
        "loss of precision",
      );
    },
  );

  it.each(["null", "3", '"text"', "[]", "[{}]"])(
    "rejects invalid root %s",
    (value) => {
      expect(() => parseQualityJson(value)).toThrow(
        "must be an object at the root",
      );
    },
  );

  it("rejects malformed JSON", () => {
    expect(() => parseQualityJson("{")).toThrow("Enter valid JSON.");
  });
});
