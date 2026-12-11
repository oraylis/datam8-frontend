import { expect, it } from "vitest";
import { derivePySourcePath } from "./EntityTransformationsEditor";

it.each([
  ["../Shared/old.py", "../Shared/New.py"],
  ["./old.py", "./New.py"],
  ["/external/shared/old.py", "/external/shared/New.py"],
  ["D:\\Shared\\old.py", "D:\\Shared\\New.py"],
])("preserves the directory in Function source %s", (source, expected) => {
  expect(derivePySourcePath("New", source)).toBe(expected);
});
