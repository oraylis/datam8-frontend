import { expect, test } from "@playwright/test";

type TestWindow = Window & {
  __createNewCalls: unknown[];
  __openSolutionSettings: (() => void) | null;
  __mockSolutionPayload: ReturnType<typeof createMockSolutionPayload>;
  desktop: {
    isElectron: boolean;
    apiBase: string;
    token: string;
    window: { setSolutionPath: () => Promise<boolean> };
    solution: {
      pickOpenPath: () => Promise<string>;
      pickDirectory: () => Promise<string>;
      onOpenPath: () => () => void;
      onOpenSettings: (callback: () => void) => () => void;
      load: () => Promise<{ payload: ReturnType<typeof createMockSolutionPayload> | null }>;
      createNew: (payload: unknown) => Promise<{ solutionPath: string; payload: ReturnType<typeof createMockSolutionPayload> | null }>;
    };
    theme: {
      current: () => Promise<string>;
      onThemeChanged: () => () => void;
    };
  };
};

function createMockSolutionPayload() {
  return {
    solution: {
      schemaVersion: "2.0.0",
      basePath: "Base",
      modelPath: "Model",
      pluginsPath: "plugins",
      generatorTargets: [{ name: "default", isDefault: true, sourcePath: "generate", outputPath: "output" }],
    },
    baseEntities: [],
    modelEntities: [],
    folderEntities: [],
  };
}

async function mockSharedApi(page: import("@playwright/test").Page) {
  const payload = createMockSolutionPayload();

  await page.route("**/config", async (route) => {
    await route.fulfill({ json: { mode: "server" } });
  });
  await page.route("**/model/save", async (route) => {
    await route.fulfill({ status: 200, contentType: "application/json", body: "{}" });
  });
  await page.route("**/solution/inspect**", async (route) => {
    await route.fulfill({ json: { version: "v2" } });
  });
  await page.route("**/solution/full**", async (route) => {
    await route.fulfill({ json: payload });
  });
  await page.route("**/solution", async (route) => {
    if (route.request().method() === "PATCH") {
      payload.solution = { ...payload.solution, ...route.request().postDataJSON() };
      await route.fulfill({ json: payload.solution });
      return;
    }
    await route.continue();
  });
  await page.route(/\/plugins(?:\/.*)?$/, async (route) => {
    await route.fulfill({ json: { items: [] } });
  });
  await page.route("**/secrets/available", async (route) => {
    await route.fulfill({ json: { available: false } });
  });
}

async function initDesktopBridge(page: import("@playwright/test").Page) {
  await page.addInitScript(() => {
    const testWindow = window as TestWindow;
    testWindow.__createNewCalls = [];
    testWindow.__openSolutionSettings = null;
    testWindow.desktop = {
      isElectron: true,
      apiBase: "http://localhost:4320",
      token: "desktop-test-token",
      window: { setSolutionPath: async () => true },
      solution: {
        pickOpenPath: async () => "/tmp/mock.dm8s",
        pickDirectory: async () => "/tmp/projects",
        onOpenPath: () => () => {},
        onOpenSettings: (callback: () => void) => {
          testWindow.__openSolutionSettings = callback;
          return () => { testWindow.__openSolutionSettings = null; };
        },
        load: async () => ({ payload: testWindow.__mockSolutionPayload || null }),
        createNew: async (payload: unknown) => {
          testWindow.__createNewCalls.push(payload);
          return { solutionPath: "/tmp/projects/NewSolution.dm8s", payload: testWindow.__mockSolutionPayload || null };
        },
      },
      theme: {
        current: async () => "light",
        onThemeChanged: () => () => {},
      },
    };
    testWindow.__mockSolutionPayload = {
      solution: {
        schemaVersion: "2.0.0",
        basePath: "Base",
        modelPath: "Model",
        pluginsPath: "plugins",
        generatorTargets: [{ name: "default", isDefault: true, sourcePath: "generate", outputPath: "output" }],
      },
      baseEntities: [],
      modelEntities: [],
      folderEntities: [],
    };
  });
}

async function loadSolutionFromDialogElectron(page: import("@playwright/test").Page) {
  await page.goto("/", { waitUntil: "domcontentloaded" });
  const sidebar = page.getByRole("complementary").first();
  await expect(sidebar).toBeVisible();
  await sidebar.getByRole("button", { name: "Open" }).first().click();
}

test("new solution sends initial settings to the backend create bridge", async ({ page }) => {
  await initDesktopBridge(page);
  await mockSharedApi(page);
  await loadSolutionFromDialogElectron(page);

  await page.locator("button:has-text('New')").first().click();
  await page.getByLabel("Solution name").fill("NewSolution");
  await page.getByRole("button", { name: "Browse" }).click();
  const target = page.getByRole("article", { name: "default" });
  await target.getByLabel("Source path").fill("templates/reports");
  await target.getByLabel("Output path").fill("reports");
  await expect(page.getByText("Creates /tmp/projects/NewSolution.dm8s.")).toBeVisible();
  await page.getByRole("button", { name: "Create Solution" }).click();

  const calls = await page.evaluate(() => (window as unknown as TestWindow).__createNewCalls);
  expect(calls).toHaveLength(1);
  expect(calls[0]).toEqual({
    saveDir: "/tmp/projects",
    solutionName: "NewSolution",
    settings: {
      basePath: "base",
      modelPath: "model",
      pluginsPath: "plugins",
      diagramPath: null,
      generatorTargets: [{ name: "default", isDefault: true, sourcePath: "templates/reports", outputPath: "reports" }],
    },
  });
});

test("new solution wizard only collapses solution paths", async ({ page }) => {
  await initDesktopBridge(page);
  await mockSharedApi(page);
  await loadSolutionFromDialogElectron(page);

  await page.locator("button:has-text('New')").first().click();

  const dialog = page.getByRole("dialog", { name: "Create New Solution" });
  const target = dialog.getByRole("article", { name: "default", exact: true });
  await expect(dialog.getByLabel("Solution directory")).toBeVisible();
  await expect(target.getByLabel("Name", { exact: true })).toBeVisible();
  for (const label of ["Base path", "Model path", "Plugins path", "Diagram path (optional)"]) {
    await expect(dialog.getByLabel(label, { exact: true })).toBeHidden();
  }
  await expect(target.getByLabel("Source path")).toBeEditable();
  await expect(target.getByLabel("Output path")).toBeEditable();
  const showPaths = dialog.getByRole("button", { name: "Show solution paths" });
  await expect(showPaths).toHaveAttribute("aria-expanded", "false");
  await showPaths.press("Enter");
  await expect(dialog.getByRole("button", { name: "Hide solution paths" })).toHaveAttribute("aria-expanded", "true");

  await expect(page.getByLabel("Base path")).toHaveValue("base");
  await expect(page.getByLabel("Model path")).toHaveValue("model");
  await expect(page.getByLabel("Plugins path")).toHaveValue("plugins");
  await expect(target.getByLabel("Source path")).toHaveValue("generate");
  await expect(target.getByLabel("Output path")).toHaveValue("output");
  await expect(page.getByRole("button", { name: "Add target" })).toBeVisible();
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await page.locator("button:has-text('New')").first().click();
  await expect(showPaths).toHaveAttribute("aria-expanded", "false");
});

for (const [theme, background] of [
  ["light", "rgb(251, 250, 251)"],
  ["dark", "rgb(24, 24, 24)"],
] as const) {
  test(`${theme}: both solution dialogs use the same surface`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: theme });
    await initDesktopBridge(page);
    await mockSharedApi(page);
    await loadSolutionFromDialogElectron(page);
    await page.locator("button:has-text('New')").first().click();

    const createDialog = page.getByRole("dialog", { name: "Create New Solution" });
    await expect(createDialog).toHaveCSS("background-color", background);
    await createDialog.getByRole("button", { name: "Cancel" }).click();

    await page.evaluate(() => (window as unknown as TestWindow).__openSolutionSettings?.());
    const settings = page.getByRole("dialog", { name: "Solution settings" });
    await expect(settings).toHaveCSS("background-color", background);
    if (theme === "dark") {
      const target = settings.getByRole("article", { name: "default", exact: true });
      await expect(target).toHaveCSS("background-color", "rgb(39, 39, 39)");
      await expect(target.getByLabel("Output path")).toHaveCSS("background-color", "rgb(33, 33, 33)");
    }
  });
}

test("Edit menu opens a settings dialog and Cancel or Escape discards its draft", async ({ page }) => {
  await initDesktopBridge(page);
  await mockSharedApi(page);
  await loadSolutionFromDialogElectron(page);
  const open = () => page.evaluate(() => (window as unknown as TestWindow).__openSolutionSettings?.());
  const dialog = page.getByRole("dialog", { name: "Solution settings" });
  await open();
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Save settings" })).toBeDisabled();
  await dialog.getByLabel("Base path").fill("metadata");
  await open();
  await page.mouse.click(10, 10);
  await expect(dialog.getByLabel("Base path")).toHaveValue("metadata");
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog).toBeHidden();
  await open();
  await expect(dialog.getByLabel("Base path")).toHaveValue("Base");
  await dialog.getByLabel("Base path").fill("other");
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
});

test("a failed settings save keeps the draft and allows retry", async ({ page }) => {
  await initDesktopBridge(page);
  await mockSharedApi(page);
  await loadSolutionFromDialogElectron(page);
  await page.evaluate(() => (window as unknown as TestWindow).__openSolutionSettings?.());
  const dialog = page.getByRole("dialog", { name: "Solution settings" });
  await dialog.getByLabel("Base path").fill("metadata");
  await page.route("**/solution", (route) => route.fulfill({
    status: 409,
    json: { detail: "Save or discard pending model changes first" },
  }), { times: 1 });
  await dialog.getByRole("button", { name: "Save settings" }).click();
  await expect(dialog.getByRole("alert")).toHaveText("Save or discard pending model changes first");
  await expect(dialog.getByLabel("Base path")).toHaveValue("metadata");
  await dialog.getByLabel("Base path").press("Enter");
  await expect(dialog).toBeHidden();
});

test("settings explain how to recover when the backend rejects PATCH", async ({ page }) => {
  await initDesktopBridge(page);
  await mockSharedApi(page);
  await loadSolutionFromDialogElectron(page);
  await page.evaluate(() => (window as unknown as TestWindow).__openSolutionSettings?.());
  const dialog = page.getByRole("dialog", { name: "Solution settings" });
  await dialog.getByLabel("Base path").fill("metadata");
  await page.route("**/solution", (route) => route.fulfill({
    status: 405,
    json: { detail: "Method Not Allowed" },
  }), { times: 1 });
  await dialog.getByRole("button", { name: "Save settings" }).click();
  await expect(dialog.getByRole("alert")).toContainText("Restart DataM8 with CLI 2.2.0 or later.");
  await expect(dialog.getByLabel("Base path")).toHaveValue("metadata");
});

test("dialogs ignore outside clicks and still close via cancel", async ({ page }) => {
  await initDesktopBridge(page);
  await mockSharedApi(page);
  await loadSolutionFromDialogElectron(page);

  await page.locator("button:has-text('New')").first().click();
  const dialog = page.getByRole("dialog", { name: "Create New Solution" });
  await expect(dialog).toBeVisible();

  await page.mouse.click(10, 10);
  await expect(dialog).toBeVisible();

  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog).toBeHidden();
});

test("new solution keeps create button disabled until required fields are filled", async ({ page }) => {
  await initDesktopBridge(page);
  await mockSharedApi(page);
  await loadSolutionFromDialogElectron(page);

  await page.locator("button:has-text('New')").first().click();

  const createButton = page.getByRole("button", { name: "Create Solution" });
  await expect(createButton).toBeDisabled();

  await page.getByLabel("Solution name").fill("StepFlow");
  await expect(createButton).toBeDisabled();

  await page.getByLabel("Solution directory").fill("/tmp/projects");
  await expect(createButton).toBeEnabled();
});
