import type { Quality } from "../../../generated-schema-types";

export type QualityCheck = Quality["checks"][number];
const record = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v);
const identifier = (v: unknown): v is string =>
  typeof v === "string" && /^[A-Za-z][A-Za-z0-9_]*$/.test(v);
const nonblank = (v: unknown): v is string =>
  typeof v === "string" && !!v.trim();

const numberError =
  "Native JSON contains a number that cannot be saved without loss of precision.";

function unsafeNumber(value: unknown): boolean {
  if (typeof value === "number")
    return (
      !Number.isFinite(value) ||
      (Number.isInteger(value) && !Number.isSafeInteger(value))
    );
  if (Array.isArray(value)) return value.some(unsafeNumber);
  return record(value) && Object.values(value).some(unsafeNumber);
}

// Compare decimal values, allowing equivalent notation such as 1e3 and 1000.
function decimalValue(token: string): string {
  const [mantissa, exponent = "0"] = token.toLowerCase().split("e");
  const [integer, fraction = ""] = mantissa.replace(/^-/, "").split(".");
  const digits = (integer + fraction).replace(/^0+/, "");
  if (!digits) return "0";
  const significant = digits.replace(/0+$/, "");
  const power =
    BigInt(exponent) -
    BigInt(fraction.length) +
    BigInt(digits.length - significant.length);
  return `${token.startsWith("-") ? "-" : ""}${significant}e${power}`;
}

export function parseQualityJson(
  text: string,
): Record<string, unknown> | unknown[] {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new Error("Enter valid JSON.");
  }
  if (!record(value) && !Array.isArray(value))
    throw new Error("Native JSON must be an object or array.");
  if (unsafeNumber(value)) throw new Error(numberError);
  // JSON.parse has already checked the syntax. Skip strings before inspecting
  // number tokens, including decimals that round to zero or to another value.
  const numbers =
    text
      .replace(/"(?:\\.|[^"\\])*"/g, "")
      .match(/-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/g) ?? [];
  for (const token of numbers) {
    if (decimalValue(token) !== decimalValue(JSON.stringify(Number(token))))
      throw new Error(numberError);
  }
  return value;
}

const unknownKeys = (data: Record<string, unknown>, keys: string[]) =>
  Object.keys(data).some((key) => !keys.includes(key));

export function qualityErrors(value: unknown): string[] {
  if (value === undefined) return [];
  if (!record(value) || !Array.isArray(value.checks))
    return ["Quality requires a checks list."];
  const errors: string[] = [];
  if (unknownKeys(value, ["checks", "maxFailureRatePct"]))
    errors.push("Unsupported Quality field.");
  if (
    "maxFailureRatePct" in value &&
    (typeof value.maxFailureRatePct !== "number" ||
      !Number.isFinite(value.maxFailureRatePct) ||
      value.maxFailureRatePct < 0 ||
      value.maxFailureRatePct > 100)
  )
    errors.push(
      "Failure percentage must be a finite number between 0 and 100.",
    );

  const seen = new Set<string>();
  for (const check of value.checks) {
    if (!record(check)) {
      errors.push("Each quality check must be an object.");
      continue;
    }
    const label = typeof check.id === "string" ? check.id : "New check";
    const invalid = (message: string) => errors.push(`${label}: ${message}`);
    if (!identifier(check.id)) invalid("Invalid check ID.");
    else {
      if (seen.has(label)) invalid("ID must be unique.");
      seen.add(label);
    }
    if (
      unknownKeys(check, [
        "id",
        "execution",
        "enabled",
        "description",
        "severity",
        "onViolation",
        "definition",
        "input",
      ])
    )
      invalid("Unsupported check field.");
    if (check.execution !== "enforcement" && check.execution !== "monitoring")
      invalid("Select an execution mode.");
    if ("enabled" in check && typeof check.enabled !== "boolean")
      invalid("Enabled must be a boolean.");
    if ("description" in check && typeof check.description !== "string")
      invalid("Description must be a string.");
    if (
      "severity" in check &&
      !["error", "warning", "info"].some(
        (severity) => severity === check.severity,
      )
    )
      invalid("Select a severity.");
    if (
      "onViolation" in check &&
      (check.execution !== "enforcement" ||
        !["keep", "drop", "quarantine", "fail"].some(
          (action) => action === check.onViolation,
        ))
    )
      invalid(
        "On violation is only available for enforcement and requires a valid action.",
      );

    const definition = check.definition;
    if (!record(definition)) invalid("Provide a SQL or native definition.");
    else if (definition.type === "sql") {
      if (!nonblank(definition.expression)) invalid("Enter a SQL expression.");
      if (unknownKeys(definition, ["type", "expression", "dialect"]))
        invalid("Unsupported SQL definition field.");
      if ("dialect" in definition && !nonblank(definition.dialect))
        invalid("SQL dialect must be a nonblank string.");
    } else if (definition.type === "native") {
      if (unknownKeys(definition, ["type", "format", "value"]))
        invalid("Unsupported native definition field.");
      if (definition.format === "json") {
        if (!record(definition.value) && !Array.isArray(definition.value))
          invalid("Native JSON must be an object or array.");
        else if (unsafeNumber(definition.value)) invalid(numberError);
      } else if (definition.format === "yaml" || definition.format === "text") {
        if (typeof definition.value !== "string")
          invalid("Native YAML and text must be strings.");
      } else invalid("Select a native format.");
    } else invalid("Provide a SQL or native definition.");

    if ("input" in check) {
      const input = check.input;
      if (
        check.execution !== "monitoring" ||
        !record(input) ||
        input.type !== "sql" ||
        !nonblank(input.query)
      )
        invalid("SQL input requires monitoring and a nonblank query.");
      else {
        if (unknownKeys(input, ["type", "query", "onEmpty"]))
          invalid("Unsupported SQL input field.");
        if (
          "onEmpty" in input &&
          input.onEmpty !== "evaluate" &&
          input.onEmpty !== "no_data"
        )
          invalid("On empty input must be evaluate or no_data.");
      }
    }
  }
  return errors;
}
