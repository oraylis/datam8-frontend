import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, test, type Locator, type Page } from "@playwright/test";

test.use({ viewport: { width: 1440, height: 1000 } });

async function selectOption(
  page: Page,
  dialog: Locator,
  field: string,
  value: string,
) {
  await dialog.getByRole("combobox", { name: field, exact: true }).click();
  await page.getByRole("option", { name: value, exact: true }).click();
}

async function expectCompactCards(page: Page) {
  const cards = page
    .getByRole("region", { name: "Quality configuration" })
    .getByRole("article");
  await expect(cards.first()).toBeVisible();
  await expect(
    cards.locator("input, textarea, code, [aria-expanded]"),
  ).toHaveCount(0);
  await expect(
    cards.getByText(
      /Show arguments|Hide arguments|Add argument|Edit expression/,
    ),
  ).toHaveCount(0);
}

const backend = path.resolve(
  import.meta.dirname,
  "../../../submodules/datam8-generator",
);
const python =
  process.env.DATAM8_TEST_PYTHON ||
  path.join(
    backend,
    ".venv",
    process.platform === "win32" ? "Scripts/python.exe" : "bin/python",
  );
let root: string, base: string, server: ChildProcess;
const fixture = `
import json, sys
from pathlib import Path
from datam8 import solution
root = Path(sys.argv[1]); solution.init_solution(root / 'Quality.dm8s')
p = root / 'Quality.dm8s'; s=json.loads(p.read_text()); s['generatorTargets']=[{'name':'quality','sourcePath':'generate/quality','outputPath':'output/quality','isDefault':True}]; p.write_text(json.dumps(s))
(root/'base/Zones.json').write_text(json.dumps({'type':'zones','zones':[{'name':'Raw','targetName':'raw','displayName':'Raw'}]}))
folder=root/'model/Raw'; folder.mkdir(parents=True,exist_ok=True)
(folder/'Customer.json').write_text(json.dumps({'id':12,'name':'Customer','attributes':[{'name':'Id','ordinalNumber':1,'attributeType':'Regular','dataType':{'type':'int','nullable':True},'dateAdded':'2026-01-01T00:00:00Z'}],'sources':[],'relationships':[],'transformations':[]}))
(folder/'Other.json').write_text(json.dumps({'id':13,'name':'Other','attributes':[{'name':'Id','ordinalNumber':1,'attributeType':'Regular','dataType':{'type':'int','nullable':True},'dateAdded':'2026-01-01T00:00:00Z'}],'sources':[],'relationships':[],'transformations':[]}))
mods=root/'generate/quality/__modules'; mods.mkdir(parents=True)
(mods.parent/'quality.jinja2').write_text('{{ data }}')
(mods/'payload.py').write_text('from pathlib import Path\\nimport json\\nfrom datam8.generate import register_payload,BasePayload\\n@register_payload("quality.jinja2")\\ndef quality(model, cache):\\n return [BasePayload(data=json.dumps(w.entity.quality.model_dump(mode="json",exclude_none=True)),output_path=Path(w.entity.name+".json")) for w in model.modelEntities.values() if w.entity.quality]\\n')
`;
test.beforeAll(async () => {
  root = mkdtempSync(path.join(tmpdir(), "datam8-quality-ui-"));
  const env = { ...process.env, PYTHONPATH: path.join(backend, "src") };
  execFileSync(python, ["-c", fixture, root], { cwd: backend, env });
  server = spawn(
    python,
    [
      "-u",
      "-m",
      "datam8",
      "serve",
      "--host",
      "127.0.0.1",
      "--port",
      "0",
      "--solution",
      path.join(root, "Quality.dm8s"),
    ],
    { cwd: backend, env, stdio: ["ignore", "pipe", "pipe"] },
  );
  base = await new Promise((resolve, reject) => {
    let output = "",
      errors = "";
    const timer = setTimeout(() => reject(new Error(errors)), 30000);
    server.stderr?.on("data", (d) => {
      errors += d;
    });
    server.stdout?.on("data", (d) => {
      output += d;
      for (const line of output.split("\n")) {
        try {
          const m = JSON.parse(line);
          if (m.type === "ready") {
            clearTimeout(timer);
            resolve(m.baseUrl);
          }
        } catch {
          /* Partial line. */
        }
      }
    });
    server.once("error", reject);
  });
});
test.afterAll(async () => {
  if (server?.exitCode === null) {
    await new Promise<void>((resolve) => {
      server.once("exit", () => resolve());
      if (process.platform === "win32") {
        execFileSync("taskkill", ["/PID", String(server.pid), "/T", "/F"], {
          windowsHide: true,
        });
      } else {
        server.kill();
      }
    });
  }
  if (root?.startsWith(path.join(tmpdir(), "datam8-quality-ui-")))
    rmSync(root, { recursive: true, force: true });
});
async function openQuality(page: Page) {
  await page.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    if (
      !/^\/(config|solution|model|entities|sources|plugins|version|health)(\/|\?|$)/.test(
        url.pathname,
      )
    )
      return route.continue();
    await route.fulfill({
      response: await route.fetch({
        url: `${base}${url.pathname}${url.search}`,
      }),
    });
  });
  await loadQuality(page);
}

async function loadQuality(page: Page) {
  await page.goto("/");
  await page
    .getByPlaceholder("Absolute path to .dm8s")
    .fill(path.join(root, "Quality.dm8s"));
  await page.getByRole("button", { name: "Load", exact: true }).click();
  await expect(page.getByText("Select solution (.dm8s)")).toBeHidden();
  await page.getByText("Customer", { exact: true }).first().dblclick();
  await page.getByRole("button", { name: "Quality", exact: true }).click();
}

const readQuality = () =>
  JSON.parse(readFileSync(path.join(root, "model/Raw/Customer.json"), "utf8"))
    .quality;
const readCheck = (id: string) =>
  readQuality()?.checks?.find((rule: { id: string }) => rule.id === id);
const dialogNamed = (page: Page, name: string) =>
  page.getByRole("dialog", { name, exact: true });

async function addCheck(page: Page, type: "Native" | "SQL expression") {
  await page
    .getByRole("button", { name: "Add quality check", exact: true })
    .click();
  await page.getByRole("menuitem", { name: type, exact: true }).click();
  return dialogNamed(page, "Add quality check");
}

async function editCheck(page: Page, id: string) {
  await page.getByRole("button", { name: `Edit ${id}`, exact: true }).click();
  return dialogNamed(page, "Edit quality check");
}

async function saveCheck(dialog: Locator) {
  await dialog.getByRole("button", { name: "Save check", exact: true }).click();
  await expect(dialog).toBeHidden();
}

async function generateAndCompare(page: Page) {
  await page
    .getByRole("button", { name: "Toggle generator", exact: true })
    .click();
  await page.getByRole("button", { name: "Generate", exact: true }).click();
  await expect
    .poll(() => {
      try {
        return JSON.parse(
          readFileSync(path.join(root, "output/quality/Customer.json"), "utf8"),
        );
      } catch {
        return null;
      }
    })
    .toEqual(readQuality());
}

async function deleteCheck(page: Page, id: string) {
  await page.getByRole("button", { name: `Delete ${id}`, exact: true }).click();
  await expect.poll(() => readCheck(id)).toBeUndefined();
}

test("native JSON, YAML and text roundtrip in the detail dialog and backend", async ({
  page,
}) => {
  await openQuality(page);
  let dialog = await addCheck(page, "Native");
  await dialog.getByLabel("Check ID").fill("native_roundtrip");
  await selectOption(page, dialog, "Severity", "Info");
  await expect(
    dialog.getByRole("combobox", { name: "On violation" }),
  ).toHaveText("Default: Keep");
  await selectOption(page, dialog, "On violation", "Drop");
  await dialog.getByRole("tab", { name: "JSON", exact: true }).click();
  const raw = dialog.getByLabel("Native JSON", { exact: true });
  for (const invalid of [
    "{",
    "null",
    "3",
    '{"limit":9007199254740993}',
    "[1e400]",
    "[1e-400]",
    "[1.0000000000000001]",
  ]) {
    await raw.fill(invalid);
    await expect(
      dialog.getByRole("button", { name: "Save check" }),
    ).toBeDisabled();
    await expect(dialog.getByRole("tab", { name: "Fields" })).toBeDisabled();
  }
  const value = [null, 2.5, { data: [true, "secret value"] }];
  await raw.fill(JSON.stringify(value));
  await dialog.getByRole("tab", { name: "Fields" }).click();
  await expect(
    dialog.getByRole("combobox", { name: "JSON root type" }),
  ).toHaveText("Array");
  await dialog.getByLabel("Value for [1]", { exact: true }).fill("3.5");
  await saveCheck(dialog);
  value[1] = 3.5;
  await expect
    .poll(() => readCheck("native_roundtrip"))
    .toMatchObject({
      definition: { type: "native", format: "json", value },
      severity: "info",
      onViolation: "drop",
    });
  await expectCompactCards(page);
  const card = page.getByRole("article", {
    name: "native_roundtrip",
    exact: true,
  });
  await expect(card).toContainText("Info");
  await expect(card).not.toContainText("secret value");
  await page
    .getByRole("button", { name: "Duplicate native_roundtrip", exact: true })
    .click();
  dialog = dialogNamed(page, "Add quality check");
  await expect(dialog.getByLabel("Check ID")).toHaveValue("native_roundtrip_1");
  await selectOption(page, dialog, "Native format", "YAML");
  const yaml = "custom: |\n  preserved indentation\n";
  await dialog.getByLabel("Native YAML", { exact: true }).fill(yaml);
  await dialog
    .getByRole("checkbox", { name: "Enabled", exact: true })
    .uncheck();
  await saveCheck(dialog);
  await expect
    .poll(() => readCheck("native_roundtrip_1"))
    .toMatchObject({
      enabled: false,
      definition: { type: "native", format: "yaml", value: yaml },
    });
  await expect(
    page.getByRole("article", { name: "native_roundtrip_1" }),
  ).toContainText("Disabled");
  await loadQuality(page);
  dialog = await editCheck(page, "native_roundtrip_1");
  await expect(dialog.getByLabel("Native YAML", { exact: true })).toHaveValue(
    yaml,
  );
  await selectOption(page, dialog, "Native format", "Text");
  const nativeText = "  arbitrary input\n";
  await dialog.getByLabel("Native text", { exact: true }).fill(nativeText);
  await saveCheck(dialog);
  await expect
    .poll(() => readCheck("native_roundtrip_1")?.definition)
    .toEqual({ type: "native", format: "text", value: nativeText });
  await generateAndCompare(page);
  await deleteCheck(page, "native_roundtrip");
  await deleteCheck(page, "native_roundtrip_1");
});

test("SQL definition and aggregate input stay in the detail dialog and autosave", async ({
  page,
}) => {
  await openQuality(page);
  let dialog = await addCheck(page, "SQL expression");
  await dialog.getByLabel("Check ID").fill("id_completeness");
  await dialog.getByLabel("SQL dialect").fill("spark");
  await expect(
    dialog.getByRole("button", { name: "Save check" }),
  ).toBeDisabled();
  await selectOption(page, dialog, "Execution", "Monitoring");
  await expect(
    dialog.getByRole("combobox", { name: "On violation" }),
  ).toHaveCount(0);
  await dialog
    .getByRole("checkbox", { name: "Aggregated check with SQL" })
    .check();
  await dialog
    .getByRole("combobox", { name: "Execution", exact: true })
    .click();
  await expect(
    page.getByRole("option", { name: "Enforcement", exact: true }),
  ).toBeDisabled();
  await page.keyboard.press("Escape");
  const query =
    "SELECT COUNT(*) AS checked_rows, COUNT(Id) AS measured_value FROM {target}";
  await dialog.getByLabel("SQL Query", { exact: true }).fill(query);
  await dialog
    .getByLabel("SQL Expression", { exact: true })
    .fill("measured_value >= 0.95");
  await selectOption(page, dialog, "On empty input", "Report NO_DATA");
  await saveCheck(dialog);
  await expect
    .poll(() => readCheck("id_completeness"))
    .toMatchObject({
      definition: {
        type: "sql",
        expression: "measured_value >= 0.95",
        dialect: "spark",
      },
      input: { type: "sql", query, onEmpty: "no_data" },
    });
  await expectCompactCards(page);
  const card = page.getByRole("article", {
    name: "id_completeness",
    exact: true,
  });
  await expect(card).not.toContainText("measured_value");
  await expect(card).toContainText("Aggregate monitoring");
  dialog = await editCheck(page, "id_completeness");
  await selectOption(page, dialog, "Definition", "Native");
  await expect(
    dialog.getByLabel("SQL Expression", { exact: true }),
  ).toHaveCount(0);
  await selectOption(page, dialog, "Definition", "SQL expression");
  await expect(
    dialog.getByLabel("SQL Expression", { exact: true }),
  ).toHaveValue("measured_value >= 0.95");
  await dialog
    .getByLabel("SQL Expression", { exact: true })
    .fill("measured_value > 0");
  await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
  expect(readCheck("id_completeness").definition.expression).toBe(
    "measured_value >= 0.95",
  );
  await page.getByLabel("Maximum failure rate (%)").fill("-1");
  await page
    .getByRole("button", { name: "Toggle generator", exact: true })
    .click();
  await page.getByRole("button", { name: "Generate", exact: true }).click();
  await expect(
    page.getByText("Resolve unsaved changes before generating."),
  ).toBeVisible();
  expect(readQuality().maxFailureRatePct).toBeUndefined();
  await page.getByLabel("Maximum failure rate (%)").fill("5");
  await page.getByRole("button", { name: "Generate", exact: true }).click();
  await expect.poll(() => readQuality().maxFailureRatePct).toBe(5);
  await expect
    .poll(() => {
      try {
        return JSON.parse(
          readFileSync(path.join(root, "output/quality/Customer.json"), "utf8"),
        );
      } catch {
        return null;
      }
    })
    .toEqual(readQuality());
  await deleteCheck(page, "id_completeness");
});
