import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";

const repoRoot = path.resolve(import.meta.dirname, "../../..");
const python = process.env.DATAM8_TEST_PYTHON || path.join(
  repoRoot, "submodules/datam8-generator/.venv", process.platform === "win32" ? "Scripts/python.exe" : "bin/python",
);
let root: string;
let server: ChildProcess;
let baseUrl: string;

const fixturePath = (relativePath: string, ...segments: string[]) => {
  const [head, ...tail] = relativePath.split("/");
  if (head === "Model") return path.join(root, "external", "Entities", ...tail, ...segments);
  if (head === "Base") return path.join(root, "Definitions", ...tail, ...segments);
  return path.join(root, "Solution", relativePath, ...segments);
};

const readJson = (relativePath: string) => JSON.parse(readFileSync(fixturePath(relativePath), "utf8"));

test.beforeAll(async () => {
  root = mkdtempSync(path.join(realpathSync.native(tmpdir()), "datam8-base-rename-"));
  cpSync(path.join(repoRoot, "scripts/fixtures/job_solution"), path.join(root, "Solution"), { recursive: true });
  const writeJson = (relativePath: string, content: unknown) => {
    const target = fixturePath(relativePath);
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, JSON.stringify(content), "utf8");
  };
  writeJson("TestSolution.dm8s", {
    ...readJson("TestSolution.dm8s"), modelPath: "../external/Entities", basePath: fixturePath("Base"),
  });
  writeJson("Base/Zones.json", { type: "zones", zones: [{ name: "Core", targetName: "core", displayName: "Core" }] });
  writeJson("Base/DataTypes.json", { type: "dataTypes", dataTypes: [{ name: "int", targets: { test: "int" } }] });
  writeJson("Base/AttributeTypes.json", {
    type: "attributeTypes", attributeTypes: [{ name: "ID", displayName: "Identifier", defaultType: "int" }],
  });
  writeJson("Base/Properties.json", {
    type: "properties",
    properties: ["write_mode", "status", "destination"].map((name) => ({ name, displayName: name, scopes: [{ type: "entity" }] })),
  });
  writeJson("Base/PropertyValues.json", {
    type: "propertyValues",
    propertyValues: [{ property: "write_mode", name: "merge" }, { property: "status", name: "merge" }],
  });
  writeJson("Base/Custom/SelectedValues.json", {
    type: "propertyValues", propertyValues: [{ property: "write_mode", name: "custom" }],
  });
  writeJson("Base/Custom/SelectedTypes.json", {
    type: "dataTypes", dataTypes: [{ name: "custom_type", targets: { test: "string" } }],
  });
  writeJson("Model/Core/Customer.json", {
    id: 1, name: "Customer",
    attributes: [{ ordinalNumber: 1, name: "Id", attributeType: "ID", dataType: { type: "int", nullable: false }, dateAdded: "2026-01-01T00:00:00Z" }],
    sources: [], relationships: [], transformations: [],
    properties: [{ property: "write_mode", value: "merge" }, { property: "status", value: "merge" }],
  });
  writeJson("Base/DataProducts.json", {
    type: "dataProducts", dataProducts: [{ name: "Product", dataModules: [{ name: "Module" }] }],
  });
  const folderMeta = {
    id: 201, name: "Before", path: "Core/Before", displayName: "Folder label",
    description: "Original description", dataProduct: "Product", dataModule: "Module",
    properties: [{ property: "write_mode", value: "merge" }],
  };
  writeJson("Model/Core/Before/.properties.json", { type: "folders", folders: [folderMeta] });
  writeJson("Model/Core/Before/Details/.properties.json", {
    type: "folders", folders: [{ ...folderMeta, id: 202, name: "Details", path: "Core/Before/Details" }],
  });
  writeJson("Model/Core/BeforeArchive/.properties.json", {
    type: "folders", folders: [{ ...folderMeta, id: 203, name: "BeforeArchive", path: "Core/BeforeArchive" }],
  });
  writeJson("Model/Core/Before/Customer.json", { ...readJson("Model/Core/Customer.json"), id: 2 });
  writeJson("Model/Core/Before/Details/Customer.json", { ...readJson("Model/Core/Customer.json"), id: 3 });
  for (const [id, name, source] of [[10, "FunctionEntity", "clean.py"], [11, "LegacyEntity", "legacy.py"], [17, "RenameDraftEntity", "rename-draft.py"]] as const) {
    writeJson(`Model/Core/${name}.json`, {
      ...readJson("Model/Core/Customer.json"), id, name,
      properties: [],
      transformations: [{ stepNo: 1, name: "Clean", kind: "function", function: { source } }],
    });
    const file = fixturePath("Model/Core", id === 11 ? `${name}/${source}` : source);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, `# ${name}\ndef transform(df):\n    return df\n`, "utf8");
  }
  writeJson("Model/Core/CreationEntity.json", {
    ...readJson("Model/Core/Customer.json"), id: 12, name: "CreationEntity",
    properties: [],
    transformations: [{ stepNo: 1, name: "existing", kind: "builtin" }],
  });
  writeJson("Model/Core/FunctionCreateEntity.json", {
    ...readJson("Model/Core/Customer.json"), id: 13, name: "FunctionCreateEntity",
    properties: [], transformations: [],
  });
  writeFileSync(fixturePath("Model/Core/existing.py"), "# keep existing content", "utf8");
  for (const [id, name] of [[14, "SharedWriter"], [15, "SharedReader"], [16, "SharedDelete"]] as const) {
    writeJson(`Model/Core/${name}.json`, {
      ...readJson("Model/Core/Customer.json"), id, name, properties: [],
      transformations: id === 16 ? [] : [
        { stepNo: 1, name: "Normalize", kind: "function", function: { source: "../Shared/normalize.py" } },
      ],
    });
  }
  mkdirSync(fixturePath("Model/Shared"), { recursive: true });
  writeFileSync(fixturePath("Model/Shared/normalize.py"), "# shared original\n", "utf8");
  server = spawn(python, [
    "-u", "-m", "datam8", "serve", "--host", "127.0.0.1", "--port", "0", "--solution", fixturePath("TestSolution.dm8s"),
  ], { cwd: repoRoot, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
  baseUrl = await new Promise<string>((resolve, reject) => {
    let output = "";
    let errors = "";
    const timeout = setTimeout(() => reject(new Error(`Backend readiness timed out: ${errors}`)), 30_000);
    server.stderr?.on("data", (data) => { errors += data.toString(); });
    server.stdout?.on("data", (data) => {
      output += data.toString();
      for (const line of output.split(/\r?\n/)) {
        try {
          const message = JSON.parse(line);
          if (message.type === "ready") {
            clearTimeout(timeout);
            resolve(message.baseUrl);
          }
        } catch { /* Wait for a complete readiness line. */ }
      }
    });
    server.once("error", (error) => { clearTimeout(timeout); reject(error); });
    server.once("exit", (code) => { clearTimeout(timeout); reject(new Error(`Backend exited ${code}: ${errors}`)); });
  });
});

test.afterAll(async () => {
  if (server && server.exitCode === null) {
    await new Promise<void>((resolve) => {
      server.once("exit", () => resolve());
      if (process.platform === "win32") {
        execFileSync("taskkill", ["/PID", String(server.pid), "/T", "/F"], { windowsHide: true });
      } else server.kill();
    });
  }
  if (root) {
    const resolvedRoot = path.resolve(root);
    if (path.dirname(resolvedRoot) !== realpathSync.native(tmpdir()) || !path.basename(resolvedRoot).startsWith("datam8-base-rename-")) {
      throw new Error(`Unexpected test directory: ${resolvedRoot}`);
    }
    rmSync(resolvedRoot, { recursive: true, force: true });
  }
});

test.afterEach(async ({ page }) => {
  await page.unrouteAll({ behavior: "wait" });
});

async function openFixture(page: Page) {
  const serverErrors: string[] = [];
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await page.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    if (!/^\/(config|solution|model|entities|functions|plugins|secrets|version|health)(\/|$)/.test(url.pathname)) {
      await route.continue();
      return;
    }
    const response = await route.fetch({ url: `${baseUrl}${url.pathname}${url.search}` });
    if (response.status() >= 500) serverErrors.push(`${response.status()} ${url.pathname}`);
    await route.fulfill({ response });
  });
  await page.goto("/", { waitUntil: "domcontentloaded" });
  await page.getByPlaceholder("Absolute path to .dm8s").fill(fixturePath("TestSolution.dm8s"));
  await page.getByRole("button", { name: "Load", exact: true }).click();
  await expect(page.getByText("Select solution (.dm8s)")).toBeHidden();
  return { serverErrors, pageErrors };
}

test("solution settings save generator targets through the backend and reopen with the saved values", async ({ page }) => {
  await page.addInitScript(() => {
    window.desktop = {
      solution: {
        onOpenSettings: (callback) => {
          window.addEventListener("test-open-settings", callback);
          return () => window.removeEventListener("test-open-settings", callback);
        },
      },
    };
  });
  const { serverErrors, pageErrors } = await openFixture(page);
  const open = () => page.evaluate(() => window.dispatchEvent(new Event("test-open-settings")));
  const dialog = page.getByRole("dialog", { name: "Solution settings" });
  const original = readJson("TestSolution.dm8s");
  const originalTarget = original.generatorTargets[0];
  const alternateModel = path.join(root, "Alternative entities");
  cpSync(fixturePath("Model"), alternateModel, { recursive: true });
  await open();
  await expect(dialog.getByLabel("Model path")).toHaveValue("../external/Entities");
  await dialog.getByLabel("Model path").fill(alternateModel);
  await expect(dialog.getByRole("button", { name: `Remove target ${originalTarget.name}` })).toBeDisabled();
  await expect(dialog.getByRole("article", { name: originalTarget.name }).getByLabel("Source path")).toBeEditable();
  await dialog.getByRole("button", { name: "Add target" }).click();
  const name = dialog.getByRole("textbox", { name: "Name", exact: true }).last();
  await expect(name).toBeFocused();
  await name.clear();
  await name.pressSequentially("reporting");
  await expect(name).toHaveValue("reporting");
  await dialog.getByRole("radio", { name: "Default target" }).last().check();
  await dialog.getByRole("button", { name: `Remove target ${originalTarget.name}` }).click();
  await expect(dialog.getByRole("radio", { name: "Default target" })).toBeChecked();
  await dialog.getByRole("article", { name: "reporting" }).getByLabel("Output path").fill("reports");
  await dialog.getByRole("button", { name: "Save settings" }).click();
  await expect(dialog).toBeHidden();
  expect(readJson("TestSolution.dm8s")).toMatchObject({
    modelPath: alternateModel,
    basePath: fixturePath("Base"),
    generatorTargets: [{ name: "reporting", isDefault: true, sourcePath: "generate", outputPath: "reports" }],
  });
  await open();
  await expect(dialog.getByRole("article", { name: "reporting" }).getByLabel("Output path")).toHaveValue("reports");
  await expect(dialog.getByLabel("Model path")).toHaveValue(alternateModel);
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await page.getByRole("button", { name: "SharedWriter", exact: true }).click();
  const description = page.getByPlaceholder("Describe this entity");
  await description.fill("Edited in the new model directory");
  await description.press("Tab");
  await expect.poll(() => JSON.parse(readFileSync(path.join(alternateModel, "Core/SharedWriter.json"), "utf8")).description)
    .toBe("Edited in the new model directory");
  expect(readJson("Model/Core/SharedWriter.json").description).toBeUndefined();
  expect(serverErrors).toEqual([]);
  expect(pageErrors).toEqual([]);
  writeFileSync(fixturePath("TestSolution.dm8s"), JSON.stringify(original), "utf8");
  const reload = await page.request.post(`${baseUrl}/model/reload`);
  expect(reload.ok()).toBe(true);
});

for (const scenario of [
  { kind: "propertyValues", title: "Selected Values", file: "Base/Custom/SelectedValues.json", name: "Value1", label: "Value Name *" },
  { kind: "dataTypes", title: "Selected Types", file: "Base/Custom/SelectedTypes.json", name: "DataType1", label: "Name *" },
]) {
  test(`adding ${scenario.kind} retains the selected custom collection with a real backend`, async ({ page, request }) => {
    const { serverErrors, pageErrors } = await openFixture(page);
    const originalFiles = readdirSync(fixturePath("Base"), { recursive: true }).sort();
    const before = readJson(scenario.file)[scenario.kind];
    const otherFile = scenario.kind === "propertyValues" ? "Base/PropertyValues.json" : "Base/DataTypes.json";
    const otherBytes = readFileSync(fixturePath(otherFile), "utf8");
    const createRequests: string[] = [];
    page.on("request", (req) => {
      if (req.method() === "PUT" && new URL(req.url()).pathname.startsWith(`/entities/${scenario.kind}/`)) {
        createRequests.push(new URL(req.url()).searchParams.get("sourceFile") || "");
      }
    });
    await page.getByRole("tab", { name: "Base", exact: true }).click();
    await page.getByRole("button", { name: scenario.title, exact: true }).click();
    await Promise.all([
      page.waitForResponse((response) => response.url().endsWith("/model/save") && response.ok(), { timeout: 15_000 }),
      page.locator(".base-list__header").getByRole("button", { name: "Add", exact: true }).click(),
    ]);

    await expect.poll(() => readJson(scenario.file)[scenario.kind].map((row: { name: string }) => row.name))
      .toEqual([...before.map((row: { name: string }) => row.name), scenario.name]);
    expect(createRequests.map((file) => path.normalize(file))).toEqual([fixturePath(scenario.file)]);
    expect(readFileSync(fixturePath(otherFile), "utf8")).toBe(otherBytes);
    expect(readdirSync(fixturePath("Base"), { recursive: true }).sort()).toEqual(originalFiles);
    expect(await (await request.get(`${baseUrl}/model/unsaved`)).json()).toMatchObject({ count: 0 });

    const reloaded = page.waitForResponse((response) => new URL(response.url()).pathname === "/solution/full" && response.ok());
    await page.getByRole("button", { name: "Reload", exact: true }).first().click();
    await reloaded;
    await page.getByRole("button", { name: scenario.title, exact: true }).click();
    await page.getByRole("table", { name: "Base items" }).getByText(scenario.name, { exact: true }).click();
    await expect(page.locator(".base-editor label").filter({ hasText: scenario.label }).locator("..").getByRole("textbox").first())
      .toHaveValue(scenario.name);
    expect(readJson(scenario.file)[scenario.kind]).toHaveLength(before.length + 1);
    expect(serverErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
  });
}

test("changing a Property Value name or property saves the original file and references with a real backend", async ({ page, request }) => {
  const { serverErrors, pageErrors } = await openFixture(page);
  await page.getByRole("tab", { name: "Base", exact: true }).click();
  await page.getByRole("button", { name: "Property Values", exact: true }).click();
  const group = page.locator(".base-list-table__group").filter({ hasText: "write_mode" });
  await group.getByText("merge", { exact: true }).click();

  const originalFiles = readdirSync(fixturePath("Base"), { recursive: true }).sort();
  const nameInput = page.locator(".base-editor label").filter({ hasText: "Value Name *" }).locator("..").getByRole("textbox");
  for (const newName of ["append", "merge"]) {
    const saved = page.waitForResponse((response) => response.url().endsWith("/model/save") && response.ok());
    await nameInput.fill(newName);
    await nameInput.press("Tab");
    await saved;
    await expect.poll(() => readJson("Base/PropertyValues.json").propertyValues).toEqual([
      { property: "write_mode", name: newName }, { property: "status", name: "merge" },
    ]);
    await expect.poll(() => readJson("Model/Core/Customer.json").properties).toEqual([
      { property: "write_mode", value: newName }, { property: "status", value: "merge" },
    ]);
    expect(readdirSync(fixturePath("Base"), { recursive: true }).sort()).toEqual(originalFiles);
    await expect(page.locator(".sidebar__save-pill--bulk-saved")).toBeVisible();
  }

  const propertyInput = page.locator(".base-editor label").filter({ hasText: /^Property \*$/ }).locator("..").getByRole("combobox");
  for (const newProperty of ["destination", "write_mode"]) {
    const saved = page.waitForResponse((response) => response.url().endsWith("/model/save") && response.ok());
    await propertyInput.click();
    await page.getByRole("option", { name: newProperty, exact: true }).click();
    await saved;
    await expect.poll(() => readJson("Base/PropertyValues.json").propertyValues).toEqual([
      { property: newProperty, name: "merge" }, { property: "status", name: "merge" },
    ]);
    await expect.poll(() => readJson("Model/Core/Customer.json").properties).toEqual([
      { property: newProperty, value: "merge" }, { property: "status", value: "merge" },
    ]);
    expect(readdirSync(fixturePath("Base"), { recursive: true }).sort()).toEqual(originalFiles);
    await expect(page.locator(".sidebar__save-pill--bulk-saved")).toBeVisible();
  }

  await expect.poll(async () => (await request.get(`${baseUrl}/model/unsaved`)).json()).toMatchObject({ count: 0 });
  expect((await request.post(`${baseUrl}/model/reload`)).ok()).toBe(true);
  const persisted = await request.get(`${baseUrl}/entities/propertyValues/write_mode/merge`);
  expect(persisted.ok()).toBe(true);
  expect((await persisted.json()).items[0].entity).toMatchObject({ property: "write_mode", name: "merge" });
  await expect.poll(async () => (await request.get(`${baseUrl}/model/unsaved`)).json()).toMatchObject({ count: 0 });
  expect(serverErrors).toEqual([]);
  expect(pageErrors).toEqual([]);
});

test("renaming a folder moves its own metadata and descendants with a real backend", async ({ page, request }) => {
  const { serverErrors, pageErrors } = await openFixture(page);
  const originalMeta = readJson("Model/Core/Before/.properties.json").folders[0];
  const childMeta = readJson("Model/Core/Before/Details/.properties.json").folders[0];
  const neighbourBytes = readFileSync(fixturePath("Model/Core/BeforeArchive/.properties.json"), "utf8");
  const metadataWrites: Array<Record<string, unknown>> = [];
  page.on("request", (req) => {
    if (req.method() === "PATCH" && new URL(req.url()).pathname === "/entities/folders/Core/Before") {
      metadataWrites.push(req.postDataJSON());
    }
  });
  await page.getByRole("button", { name: "Before", exact: true }).click();
  const description = page.getByPlaceholder("Optional description", { exact: true });
  await description.fill("Edited before renaming");
  await description.press("Tab");
  await expect.poll(() => readJson("Model/Core/Before/.properties.json").folders[0].description).toBe("Edited before renaming");
  const folderName = page.getByPlaceholder("Folder name", { exact: true });
  await folderName.fill("After");
  await folderName.press("Tab");

  await expect.poll(() => existsSync(fixturePath("Model/Core/After/.properties.json"))).toBe(true);
  await expect.poll(() => existsSync(fixturePath("Model/Core/Before"))).toBe(false);
  expect(readJson("Model/Core/After/.properties.json").folders).toEqual([
    { ...originalMeta, name: "After", path: "Core/After", description: "Edited before renaming" },
  ]);
  expect(readJson("Model/Core/After/Details/.properties.json").folders).toEqual([
    { ...childMeta, path: "Core/After/Details" },
  ]);
  expect(readJson("Model/Core/After/Customer.json").id).toBe(2);
  expect(readJson("Model/Core/After/Details/Customer.json").id).toBe(3);
  expect(readFileSync(fixturePath("Model/Core/BeforeArchive/.properties.json"), "utf8")).toBe(neighbourBytes);
  expect(metadataWrites.at(-1)).toMatchObject({ name: "Before", path: "Core/Before", description: "Edited before renaming" });
  await expect(folderName).toHaveValue("After");
  await expect(page.locator(".tree__node-label.tree__child--active")).toHaveText("After");

  const reloaded = page.waitForResponse((response) => new URL(response.url()).pathname === "/solution/full" && response.ok());
  await page.getByRole("button", { name: "Reload", exact: true }).first().click();
  await reloaded;
  await expect(folderName).toHaveCount(0);
  await expect(page.getByRole("button", { name: "After", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Before", exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "After", exact: true }).click();
  await expect(folderName).toHaveValue("After");
  await expect(description).toHaveValue("Edited before renaming");
  const response = await request.get(`${baseUrl}/entities/folders/Core/After`);
  expect(response.ok()).toBe(true);
  expect((await response.json()).items[0].entity).toMatchObject({
    id: 201, name: "After", path: "Core/After", dataProduct: "Product", dataModule: "Module",
  });
  expect(await (await request.get(`${baseUrl}/model/unsaved`)).json()).toMatchObject({ count: 0 });
  expect(serverErrors).toEqual([]);
  expect(pageErrors).toEqual([]);
});

test("entity rename keeps the Python draft dirty after a Function conflict and can retry", async ({ page }) => {
  await openFixture(page);
  const renamed = "RenamedDraftEntity";
  const draft = "# unsaved Python draft\n";
  const source = fixturePath("Model/Core/rename-draft.py");
  const original = readFileSync(source, "utf8");
  let rejectUpdate = true;
  await page.route("**/functions/17/1", async (route) => {
    if (rejectUpdate && route.request().method() === "POST") {
      await route.fulfill({ status: 409, json: { message: "Function write conflict" } });
    } else {
      await route.fallback();
    }
  });
  const isFunctionUpdate = (response: import("@playwright/test").Response) =>
    new URL(response.url()).pathname === "/functions/17/1" && response.request().method() === "POST";

  await page.getByRole("button", { name: "RenameDraftEntity", exact: true }).click();
  await page.getByRole("button", { name: "Transformations", exact: true }).click();
  await page.getByTitle("Toggle code").click();
  const code = page.getByRole("textbox", { name: "Transformation 1 source code" });
  await expect(code).toHaveValue(original);
  await page.getByRole("button", { name: "Overview", exact: true }).click();
  const name = page.getByPlaceholder("Entity name", { exact: true });
  // Enter the name while the section change is pending so the edits share one autosave.
  await name.evaluate((element, value) => {
    const sections = element.closest(".panel__body")!.querySelectorAll<HTMLButtonElement>(".section-nav button");
    [...sections].find((button) => button.textContent === "Transformations")!.click();
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(element, value);
    element.dispatchEvent(new Event("input", { bubbles: true }));
  }, renamed);
  await expect(code).toHaveValue(original);
  const conflict = page.waitForResponse(isFunctionUpdate);
  await code.fill(draft);
  await code.press("Tab");
  const rejected = await conflict;
  expect(rejected.status()).toBe(409);
  expect(rejected.request().postDataJSON()).toEqual({ sourceCode: draft });

  expect(readJson(`Model/Core/${renamed}.json`).name).toBe(renamed);
  expect(existsSync(fixturePath("Model/Core/RenameDraftEntity.json"))).toBe(false);
  expect(readFileSync(source, "utf8")).toBe(original);
  await expect(page.locator(".panel__title-text--entity")).toHaveText(renamed);
  const tab = page.locator(".worktab--active").filter({ hasText: renamed });
  await expect(tab.locator(".worktab__dot")).toBeVisible();
  await expect(code).toHaveValue(draft);
  await expect(page.getByRole("alert")).toContainText("Function write conflict");

  rejectUpdate = false;
  const retried = page.waitForResponse(isFunctionUpdate, { timeout: 10_000 });
  await page.getByRole("button", { name: "Overview", exact: true }).click();
  expect((await retried).ok()).toBe(true);
  await expect(name).toHaveValue(renamed);
  await expect.poll(() => readFileSync(source, "utf8")).toBe(draft);
  await expect(tab.locator(".worktab__dot")).toHaveCount(0);
});

test("entity rename retains functions and entity deletion removes them with a real backend", async ({ page, request }) => {
  const { serverErrors, pageErrors } = await openFixture(page);
  for (const [id, name, source] of [[10, "FunctionEntity", "clean.py"], [11, "LegacyEntity", "LegacyEntity/legacy.py"]] as const) {
    const functionFile = fixturePath("Model/Core", source);
    const original = readFileSync(functionFile, "utf8");
    await page.getByRole("button", { name, exact: true }).click();
    const renamed = `${name}Renamed`;
    await page.getByPlaceholder("Entity name", { exact: true }).fill(renamed);
    await page.getByPlaceholder("Entity name", { exact: true }).press("Tab");
    await expect.poll(() => existsSync(fixturePath(`Model/Core/${renamed}.json`))).toBe(true);
    await expect.poll(() => existsSync(fixturePath(`Model/Core/${name}.json`))).toBe(false);
    await expect(page.locator(".tree__child--entity.tree__child--active")).toHaveText(renamed);
    expect(readFileSync(functionFile, "utf8")).toBe(original);
    expect(readJson(`Model/Core/${renamed}.json`).transformations[0].function.source).toBe(source);
    await page.getByPlaceholder("Describe this entity").fill("Edited after function rename");
    await page.getByPlaceholder("Describe this entity").press("Tab");
    await expect.poll(() => readJson(`Model/Core/${renamed}.json`).description).toBe("Edited after function rename");
    expect(readJson(`Model/Core/${renamed}.json`).transformations[0].function.source).toBe(source);
    const reloaded = page.waitForResponse((response) => new URL(response.url()).pathname === "/solution/full" && response.ok());
    await page.getByRole("button", { name: "Reload", exact: true }).first().click();
    await reloaded;
    await expect(page.getByRole("button", { name: renamed, exact: true })).toBeVisible();
    const loaded = await request.get(`${baseUrl}/functions/${id}/1`);
    expect(loaded.ok()).toBe(true);
    expect((await loaded.json()).item.source_code).toBe(original);
    await page.getByRole("button", { name: renamed, exact: true }).click({ button: "right" });
    await page.getByRole("menuitem", { name: /^Delete/ }).click();
    const saved = page.waitForResponse((response) =>
      new URL(response.url()).pathname === "/model/save" && response.request().method() === "POST",
    );
    await page.getByRole("dialog").getByRole("button", { name: "Delete", exact: true }).click();
    expect((await saved).ok()).toBe(true);
    expect(existsSync(fixturePath(`Model/Core/${renamed}.json`))).toBe(false);
    expect(existsSync(functionFile)).toBe(false);
    if (id === 11) expect(existsSync(path.dirname(functionFile))).toBe(false);
    const reloadedAfterDelete = page.waitForResponse((response) => new URL(response.url()).pathname === "/solution/full" && response.ok());
    await page.getByRole("button", { name: "Reload", exact: true }).first().click();
    await reloadedAfterDelete;
    await expect(page.getByRole("button", { name: renamed, exact: true })).toHaveCount(0);
  }
  expect(await (await request.get(`${baseUrl}/model/unsaved`)).json()).toMatchObject({ count: 0 });
  expect(serverErrors).toEqual([]);
  expect(pageErrors).toEqual([]);
});

test("failed API function creation leaves the transformation and existing file unchanged", async ({ page }) => {
  const { serverErrors, pageErrors } = await openFixture(page);
  const entityFile = fixturePath("Model/Core/CreationEntity.json");
  const original = readFileSync(entityFile, "utf8");
  let attempts = 0;
  await page.route("**/functions/**", async (route) => {
    const url = new URL(route.request().url());
    if (route.request().method() === "POST" && /^\/functions\/\d+$/.test(url.pathname)) {
      attempts += 1;
      await route.fulfill({ status: 400, contentType: "application/json", body: JSON.stringify({ message: "Function source already exists. Choose another name." }) });
    } else {
      await route.continue();
    }
  });
  await page.getByRole("button", { name: "CreationEntity", exact: true }).click();
  await page.getByRole("button", { name: "Transformations", exact: true }).click();
  const kind = page.locator(".value-row").getByRole("combobox");
  await kind.click();
  await page.getByRole("option", { name: "function", exact: true }).click();
  await expect.poll(() => attempts).toBe(1);
  await expect(page.getByRole("alert")).toContainText("Function source already exists. Choose another name.");
  await expect(kind).toHaveText("builtin");
  await page.getByRole("button", { name: "Customer", exact: true }).first().click();
  expect(readFileSync(entityFile, "utf8")).toBe(original);
  expect(readFileSync(fixturePath("Model/Core/existing.py"), "utf8")).toBe("# keep existing content");
  expect(serverErrors).toEqual([]);
  expect(pageErrors).toEqual([]);
});

test("function creation and deletion use the backend API", async ({ page }) => {
  const { serverErrors, pageErrors } = await openFixture(page);
  await page.getByRole("button", { name: "FunctionCreateEntity", exact: true }).click();
  await page.getByRole("button", { name: "Transformations", exact: true }).click();
  await page.getByRole("button", { name: "Add Step", exact: true }).click();

  const createRequest = page.waitForRequest((request) => request.method() === "POST" && new URL(request.url()).pathname === "/functions/13");
  const row = page.locator(".value-row").last();
  await row.getByRole("combobox").click();
  await page.getByRole("option", { name: "function", exact: true }).click();
  const create = await createRequest;
  expect(create.postDataJSON()).toMatchObject({ stepNo: 1, name: "Step1", source: "Step1.py", sourceCode: "" });

  const sourceFile = fixturePath("Model/Core/Step1.py");
  const transformations = () => {
    try {
      return readJson("Model/Core/FunctionCreateEntity.json").transformations;
    } catch {
      return undefined;
    }
  };
  await expect.poll(() => existsSync(sourceFile)).toBe(true);
  await expect.poll(() => transformations()?.[0]?.kind).toBe("function");
  await row.getByTitle("Toggle code").click();
  const code = row.getByRole("textbox", { name: "Transformation 1 source code" });
  await code.fill("# created and edited\n");
  await code.press("Tab");
  await expect.poll(() => readFileSync(sourceFile, "utf8")).toBe("# created and edited\n");

  const deleteRequest = page.waitForRequest((request) => request.method() === "DELETE" && new URL(request.url()).pathname === "/functions/13/1");
  await row.getByTitle("Remove").click();
  await deleteRequest;
  await expect.poll(() => existsSync(sourceFile)).toBe(false);
  await expect.poll(() => transformations()).toEqual([]);
  expect(serverErrors).toEqual([]);
  expect(pageErrors).toEqual([]);
});

test("renaming a shared Function saves the move before writing the edited source", async ({ page }) => {
  const { serverErrors, pageErrors } = await openFixture(page);
  const mutations: Array<{ path: string; status: number }> = [];
  page.on("response", (response) => {
    const pathname = new URL(response.url()).pathname;
    if (response.request().method() === "POST" && /^(\/functions\/14\/|\/model\/save$)/.test(pathname)) {
      mutations.push({ path: pathname, status: response.status() });
    }
  });

  await page.getByRole("button", { name: "SharedWriter", exact: true }).click();
  await page.getByRole("button", { name: "Transformations", exact: true }).click();
  await page.getByTitle("Toggle code").click();
  const code = page.getByRole("textbox", { name: "Transformation 1 source code" });
  await expect(code).toHaveValue("# shared original\n");
  const name = page.getByRole("textbox", { name: "Transformation 1 name" });
  await name.fill("Renamed");
  await code.fill("# saved after move\n");
  await code.press("Tab");

  const movedFile = fixturePath("Model/Shared/Renamed.py");
  await expect.poll(() => existsSync(movedFile) && readFileSync(movedFile, "utf8")).toBe("# saved after move\n");
  expect(readJson("Model/Core/SharedWriter.json").transformations[0]).toMatchObject({
    name: "Renamed", function: { source: "../Shared/Renamed.py" },
  });
  expect(readFileSync(fixturePath("Model/Shared/normalize.py"), "utf8")).toBe("# shared original\n");
  expect(readJson("Model/Core/SharedReader.json").transformations[0].function.source).toBe("../Shared/normalize.py");
  await expect.poll(() => mutations.map((mutation) => mutation.path)).toContain("/functions/14/1");
  const paths = mutations.map((mutation) => mutation.path);
  expect(paths.filter((pathname) => pathname.endsWith("/move"))).toEqual(["/functions/14/1/move"]);
  expect(paths.indexOf("/functions/14/1/move")).toBeLessThan(paths.indexOf("/model/save"));
  expect(paths.indexOf("/model/save")).toBeLessThan(paths.indexOf("/functions/14/1"));
  expect(mutations.every((mutation) => mutation.status < 400)).toBe(true);

  await page.getByRole("button", { name: "Add Step", exact: true }).click();
  const rows = page.locator(".entity-transformations-table .value-row");
  const second = rows.nth(1);
  await second.getByRole("combobox").click();
  await page.getByRole("option", { name: "function", exact: true }).click();
  await expect(second.getByRole("combobox")).toHaveText("function");
  const height = (await second.boundingBox())!.height;
  await rows.first().getByTitle("Drag to reorder").dragTo(second, { targetPosition: { x: 10, y: height - 4 } });
  const reorderedCode = page.getByRole("textbox", { name: "Transformation 2 source code" });
  await expect(reorderedCode).toHaveValue("# saved after move\n");
  await page.getByRole("button", { name: "Toggle generator" }).click();
  await reorderedCode.fill("# edited before Generate\n");
  const generated = page.waitForResponse((response) =>
    new URL(response.url()).pathname === "/model/generate" && response.request().method() === "POST",
  );
  await page.locator(".generator-panel").getByRole("button", { name: "Generate" }).click();
  expect((await generated).ok()).toBe(true);
  expect(readFileSync(movedFile, "utf8")).toBe("# edited before Generate\n");
  expect(readFileSync(fixturePath("Model/Core/Step2.py"), "utf8")).toBe("");
  expect(readJson("Model/Core/SharedWriter.json").transformations.map((step: { name: string }) => step.name))
    .toEqual(["Step2", "Renamed"]);
  expect(readFileSync(fixturePath("Output/generated/hello.txt"), "utf8").trim()).toBe("Hello world");
  expect(serverErrors).toEqual([]);
  expect(pageErrors).toEqual([]);
});

test("deleting a shared Function removes only the selected reference", async ({ page, request }) => {
  const source = "../Shared/retained.py";
  const created = await request.post(`${baseUrl}/functions/16`, {
    data: { stepNo: 1, name: "Retained", source, sourceCode: "# shared source\n" },
  });
  expect(created.ok()).toBe(true);
  const reader = readJson("Model/Core/SharedReader.json");
  const attached = await request.patch(`${baseUrl}/entities/modelEntities/Core/SharedReader`, {
    data: { transformations: [...reader.transformations, { stepNo: 2, name: "Retained", kind: "function", function: { source } }] },
  });
  expect(attached.ok()).toBe(true);
  expect((await request.post(`${baseUrl}/model/save`)).ok()).toBe(true);
  await openFixture(page);
  await page.getByRole("button", { name: "SharedDelete", exact: true }).click();
  await page.getByRole("button", { name: "Transformations", exact: true }).click();
  const deleted = page.waitForResponse((response) =>
    response.request().method() === "DELETE" && new URL(response.url()).pathname === "/functions/16/1",
  );
  const saved = page.waitForResponse((response) =>
    new URL(response.url()).pathname === "/model/save" && response.ok(),
  );
  await page.getByTitle("Remove").click();
  expect((await deleted).ok()).toBe(true);
  await saved;
  expect(readJson("Model/Core/SharedDelete.json").transformations).toEqual([]);
  expect(readJson("Model/Core/SharedReader.json").transformations[1].function.source).toBe(source);
  expect(readFileSync(fixturePath("Model/Shared/retained.py"), "utf8")).toBe("# shared source\n");
});

test("an external Function edit reports a conflict and leaves the editor draft intact", async ({ page }) => {
  await openFixture(page);
  await page.getByRole("button", { name: "SharedReader", exact: true }).click();
  await page.getByRole("button", { name: "Transformations", exact: true }).click();
  await page.locator(".entity-transformations-table .value-row").first().getByTitle("Toggle code").click();
  const code = page.getByRole("textbox", { name: "Transformation 1 source code" });
  await expect(code).toHaveValue("# shared original\n");
  const source = fixturePath("Model/Shared/normalize.py");
  const writes: number[] = [];
  page.on("response", (response) => {
    if (response.request().method() === "POST" && new URL(response.url()).pathname === "/functions/15/1") {
      writes.push(response.status());
    }
  });
  writeFileSync(source, "# external edit\n", "utf8");
  try {
    await code.fill("# unsaved editor changes\n");
    await code.press("Tab");
    await expect.poll(() => writes).toEqual([409]);
    await expect(page.getByRole("alert")).toContainText("Files changed on disk");
    await expect(code).toHaveValue("# unsaved editor changes\n");
    expect(readFileSync(source, "utf8")).toBe("# external edit\n");
  } finally {
    writeFileSync(source, "# shared original\n", "utf8");
  }
});
