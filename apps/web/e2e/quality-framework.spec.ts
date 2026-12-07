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
  await expect(cards.getByRole("button", { name: /^Duplicate / })).toHaveCount(
    0,
  );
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
gate_probe = json.loads((folder/'Other.json').read_text())
gate_probe.update(id=14, name='GateProbe', quality={'checks': [
    {'id': f'probe_{i}', 'execution': 'enforcement', 'definition': {'type': 'sql', 'expression': 'Id IS NOT NULL'}}
    for i in range(32)
]})
(folder/'GateProbe.json').write_text(json.dumps(gate_probe))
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
async function openQuality(page: Page, entity = "Customer") {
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
  await loadQuality(page, entity);
}

async function loadQuality(page: Page, entity = "Customer") {
  await page.goto("/");
  await page
    .getByPlaceholder("Absolute path to .dm8s")
    .fill(path.join(root, "Quality.dm8s"));
  await page.getByRole("button", { name: "Load", exact: true }).click();
  await expect(page.getByText("Select solution (.dm8s)")).toBeHidden();
  await page.getByText(entity, { exact: true }).first().dblclick();
  await page.getByRole("button", { name: "Quality", exact: true }).click();
}

const readQuality = (entity = "Customer") =>
  JSON.parse(
    readFileSync(path.join(root, "model/Raw", `${entity}.json`), "utf8"),
  ).quality;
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
  const severity = dialog.getByRole("combobox", {
    name: "Severity",
    exact: true,
  });
  const violation = dialog.getByRole("combobox", {
    name: "On violation",
    exact: true,
  });
  const severityBox = await severity.boundingBox();
  const violationBox = await violation.boundingBox();
  expect(
    severityBox &&
      violationBox &&
      severityBox.y === violationBox.y &&
      severityBox.x < violationBox.x,
  ).toBe(true);
  await severity.focus();
  await page.keyboard.press("Tab");
  await expect(violation).toBeFocused();
  await page.setViewportSize({ width: 580, height: 900 });
  const narrowSeverity = await severity.boundingBox();
  const narrowViolation = await violation.boundingBox();
  expect(
    narrowSeverity && narrowViolation && narrowSeverity.y < narrowViolation.y,
  ).toBe(true);
  await page.setViewportSize({ width: 1440, height: 1000 });
  await expect(violation).toHaveText("Quarantine");
  await selectOption(page, dialog, "Severity", "Info");
  await expect(violation).toHaveText("Keep");
  await selectOption(page, dialog, "On violation", "Keep");
  await selectOption(page, dialog, "Severity", "Error");
  await expect(violation).toHaveText("Keep");
  await selectOption(page, dialog, "On violation", "Use severity default");
  await expect(violation).toHaveText("Quarantine");
  await selectOption(page, dialog, "Severity", "Info");
  await selectOption(page, dialog, "On violation", "Drop");
  await expect(
    dialog.getByRole("combobox", { name: "JSON root type" }),
  ).toHaveCount(0);
  await page.setViewportSize({ width: 1440, height: 760 });
  const body = dialog.locator(".quality-rule-scroll");
  const configuration = dialog.getByRole("region", {
    name: "Native JSON configuration",
  });
  const scrollsVertically = (locator: Locator) =>
    locator.evaluate(
      (element) => element.scrollHeight > element.clientHeight + 1,
    );
  const fieldsHeight = await configuration.evaluate(
    (element) => element.clientHeight,
  );
  await expect.poll(() => scrollsVertically(body)).toBe(false);

  await dialog.getByRole("tab", { name: "JSON", exact: true }).click();
  const raw = dialog.getByLabel("Native JSON", { exact: true });
  await expect(raw).toHaveValue("{}");
  await expect
    .poll(() => configuration.evaluate((element) => element.clientHeight))
    .toBeLessThanOrEqual(fieldsHeight);
  await expect.poll(() => scrollsVertically(raw)).toBe(false);
  await expect.poll(() => scrollsVertically(body)).toBe(false);

  const emptyHeight = await raw.evaluate((element) => element.clientHeight);
  const jsonWithItems = (count: number) =>
    JSON.stringify(
      { items: Array.from({ length: count }, (_, i) => i) },
      null,
      2,
    );
  await raw.fill(jsonWithItems(6));
  await expect
    .poll(() => raw.evaluate((element) => element.clientHeight))
    .toBeGreaterThan(emptyHeight);
  await expect.poll(() => scrollsVertically(raw)).toBe(false);
  await raw.fill(jsonWithItems(80));
  await expect.poll(() => scrollsVertically(raw)).toBe(true);
  await raw.fill("{}");
  await expect.poll(() => scrollsVertically(body)).toBe(false);
  await page.setViewportSize({ width: 1440, height: 1000 });

  await raw.fill("[{}]");
  await expect(
    dialog.getByText("Native JSON must be an object at the root.", {
      exact: true,
    }),
  ).toBeVisible();
  for (const invalid of [
    "{",
    "null",
    "3",
    "[]",
    '{"limit":9007199254740993}',
    '{"items":[1e400]}',
    '{"items":[1e-400]}',
    '{"items":[1.0000000000000001]}',
  ]) {
    await raw.fill(invalid);
    await expect(
      dialog.getByRole("button", { name: "Save check" }),
    ).toBeDisabled();
    await expect(dialog.getByRole("tab", { name: "Fields" })).toBeDisabled();
  }
  const nested = { data: [true, "secret value"] };
  await raw.fill(JSON.stringify({ items: [null, 2.5, nested] }));
  await dialog.getByRole("tab", { name: "Fields" }).click();
  await dialog.getByLabel("Value for items[1]", { exact: true }).fill("3.5");
  await dialog
    .getByRole("button", { name: "Duplicate items[2]", exact: true })
    .click();
  await dialog
    .getByLabel("Value for items[3].data[1]", { exact: true })
    .fill("copy");
  await dialog
    .getByRole("button", { name: "Move items[3] up", exact: true })
    .click();
  await dialog
    .getByRole("button", { name: "Remove items[0]", exact: true })
    .click();
  await dialog
    .getByRole("button", { name: "Add item to items", exact: true })
    .click();
  const value = { items: [3.5, { data: [true, "copy"] }, nested, ""] };
  await dialog.getByRole("tab", { name: "JSON", exact: true }).click();
  expect(JSON.parse(await raw.inputValue())).toEqual(value);
  await saveCheck(dialog);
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
  await expect(card.getByText("Native", { exact: true })).toHaveClass(
    /source-kind--external/,
  );
  await expect(card).toContainText("Info");
  await expect(card).not.toContainText("secret value");
  dialog = await addCheck(page, "Native");
  await dialog.getByLabel("Check ID").fill("native_yaml");
  await selectOption(page, dialog, "On violation", "Drop");
  await selectOption(page, dialog, "On violation", "Use severity default");
  await selectOption(page, dialog, "Native format", "YAML");
  const yaml = "custom: |\n  preserved indentation\n";
  await dialog.getByLabel("Native YAML", { exact: true }).fill(yaml);
  await dialog
    .getByRole("checkbox", { name: "Enabled", exact: true })
    .uncheck();
  await saveCheck(dialog);
  await expect
    .poll(() => readCheck("native_yaml"))
    .toMatchObject({
      enabled: false,
      definition: { type: "native", format: "yaml", value: yaml },
    });
  expect(readCheck("native_yaml")).not.toHaveProperty("onViolation");
  await expect(
    page.getByRole("article", { name: "native_yaml" }),
  ).toContainText("Disabled");
  await loadQuality(page);
  dialog = await editCheck(page, "native_roundtrip");
  await dialog.getByRole("tab", { name: "JSON", exact: true }).click();
  expect(
    JSON.parse(
      await dialog.getByLabel("Native JSON", { exact: true }).inputValue(),
    ),
  ).toEqual(value);
  await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
  dialog = await editCheck(page, "native_yaml");
  await expect(dialog.getByLabel("Native YAML", { exact: true })).toHaveValue(
    yaml,
  );
  await selectOption(page, dialog, "Native format", "Text");
  const nativeText = "  arbitrary input\n";
  await dialog.getByLabel("Native text", { exact: true }).fill(nativeText);
  await saveCheck(dialog);
  await expect
    .poll(() => readCheck("native_yaml")?.definition)
    .toEqual({ type: "native", format: "text", value: nativeText });
  await generateAndCompare(page);
  await deleteCheck(page, "native_roundtrip");
  await deleteCheck(page, "native_yaml");
});

test("SQL definition and custom SQL input stay in the detail dialog and autosave", async ({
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
    .getByRole("checkbox", { name: "Custom SQL Input" })
    .check();
  await dialog
    .getByRole("combobox", { name: "Execution", exact: true })
    .click();
  await expect(
    page.getByRole("option", { name: "Enforcement", exact: true }),
  ).toBeDisabled();
  await page.keyboard.press("Escape");
  const query =
    "SELECT Id, Email AS contact_email FROM {target} WHERE IsActive = true";
  const sqlQuery = dialog.getByLabel("SQL query", { exact: true });
  const newExpression = dialog.getByLabel("SQL expression", { exact: true });
  await sqlQuery.fill(query);
  const queryBox = await sqlQuery.boundingBox();
  const expressionBox = await newExpression.boundingBox();
  expect(queryBox && expressionBox && queryBox.y < expressionBox.y).toBe(true);
  await selectOption(page, dialog, "On empty input", "Skip check and mark as no data");
  await newExpression.fill("contact_email IS NOT NULL");
  await saveCheck(dialog);
  await expect
    .poll(() => readCheck("id_completeness"))
    .toMatchObject({
      definition: {
        type: "sql",
        expression: "contact_email IS NOT NULL",
        dialect: "spark",
      },
      input: { type: "sql", query, onEmpty: "no_data" },
    });
  await expectCompactCards(page);
  const card = page.getByRole("article", {
    name: "id_completeness",
    exact: true,
  });
  await expect(card.getByText("SQL", { exact: true })).toHaveClass(
    /source-kind--internal/,
  );
  await expect(card).not.toContainText("contact_email");
  await expect(card).toContainText("Custom SQL Input");
  dialog = await editCheck(page, "id_completeness");
  const expression = dialog.getByLabel("SQL expression", { exact: true });
  await selectOption(page, dialog, "Definition", "Native");
  await expect(expression).toHaveCount(0);
  await expect(
    dialog.getByRole("combobox", { name: "On violation" }),
  ).toHaveCount(0);
  await expect(dialog.getByLabel("SQL query", { exact: true })).toHaveValue(
    query,
  );
  await selectOption(page, dialog, "Definition", "SQL expression");
  await expect(expression).toHaveValue("contact_email IS NOT NULL");
  await expression.fill("LENGTH(contact_email) > 0");
  await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
  expect(readCheck("id_completeness").definition.expression).toBe(
    "contact_email IS NOT NULL",
  );
  const rate = page.getByRole("spinbutton", {
    name: "Maximum failure rate (%)",
    exact: true,
  });
  await rate.fill("-1");
  await page
    .getByRole("button", { name: "Toggle generator", exact: true })
    .click();
  await page.getByRole("button", { name: "Generate", exact: true }).click();
  await expect(
    page.getByText("Resolve unsaved changes before generating."),
  ).toBeVisible();
  expect(readQuality().maxFailureRatePct).toBeUndefined();
  await rate.fill("5");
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

test("the Quality gate stays below long check lists and saves the optional limit", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1000, height: 720 });
  await openQuality(page, "GateProbe");
  const gate = page.getByRole("region", { name: "Quality gate", exact: true });
  const rate = gate.getByRole("spinbutton", {
    name: "Maximum failure rate (%)",
    exact: true,
  });
  const first = page.getByRole("article", { name: "probe_0", exact: true });
  const last = page.getByRole("article", { name: "probe_31", exact: true });
  const scrollPane = page.locator(".panel__body--entity-editor");

  await expect(rate).toHaveAccessibleDescription("No limit set");
  await expect(first).toBeInViewport();
  await expect(gate).toBeInViewport({ ratio: 1 });
  const gateBox = await gate.boundingBox();
  const paneBox = await scrollPane.boundingBox();
  expect(
    gateBox && paneBox && gateBox.y >= paneBox.y + paneBox.height - 1,
  ).toBe(true);

  await scrollPane.evaluate((panel) => {
    panel.scrollTop = panel.scrollHeight;
  });
  await expect(last).toBeInViewport({ ratio: 1 });
  await expect(first).not.toBeInViewport();
  await expect(gate).toBeInViewport({ ratio: 1 });
  expect(await gate.boundingBox()).toEqual(gateBox);
  await expect(
    page.getByRole("button", { name: "Quality", exact: true }),
  ).toBeInViewport();

  await rate.fill("2.5");
  await expect(rate).toHaveAccessibleDescription("Stops above 2.5%");
  await rate.press("Tab");
  await expect.poll(() => readQuality("GateProbe").maxFailureRatePct).toBe(2.5);

  await rate.fill("0");
  await expect(rate).toHaveAccessibleDescription("Stops on any error");
  await rate.press("Tab");
  await expect.poll(() => readQuality("GateProbe").maxFailureRatePct).toBe(0);

  await loadQuality(page, "GateProbe");
  await expect(rate).toHaveValue("0");
  await rate.fill("");
  await expect(rate).toHaveAccessibleDescription("No limit set");
  await rate.press("Tab");
  await expect
    .poll(() => readQuality("GateProbe").maxFailureRatePct)
    .toBeUndefined();
  await expect.poll(() => readQuality("GateProbe").checks.length).toBe(32);
});
