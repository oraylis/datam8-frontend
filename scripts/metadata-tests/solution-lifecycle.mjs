import fs from 'node:fs';
import path from 'node:path';
import { expect } from '@playwright/test';
import { readJson } from './fixture.mjs';
import { button, waitFor } from './ui.mjs';

export function desktopMenu(app, menuLabel, itemLabel) {
  return app.evaluate(({ Menu }, { menuLabel, itemLabel }) => {
    const submenu = Menu.getApplicationMenu()?.items.find(item => item.label === menuLabel)?.submenu;
    const item = submenu?.items.find(entry => entry.label === itemLabel);
    if (!item || !item.enabled) throw new Error('Desktop command is unavailable: ' + itemLabel);
    item.click();
  }, { menuLabel, itemLabel });
}

export async function solutionLifecycle(app, page, fixture, report) {
  const name = path.basename(fixture.root);
  const directory = fixture.root;
  const descriptor = fixture.solution;
  const currentTitle = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getTitle());
  const wizard = page.getByRole('dialog', { name: 'Create New Solution' });
  await report.measure({ operation: 'new-solution', entityType: 'Solution', entity: name, diagnostic: true }, async () => {
    await page.getByTitle('New', { exact: true }).click();
    await wizard.getByLabel('Solution name').fill(name);
    await wizard.getByLabel('Solution directory').fill(directory);
    await button(wizard, 'Show solution paths').click();
    await wizard.getByLabel('Base path').fill(path.relative(directory, fixture.baseRoot));
    await wizard.getByLabel('Model path').fill(fixture.modelRoot);
    await wizard.getByLabel('Output path').fill(path.relative(directory, fixture.externalOutput));
    await button(wizard, 'Create Solution').click();
  }, async () => {
    await expect(wizard).toBeHidden({ timeout: 60_000 });
    await expect.poll(currentTitle, { timeout: 60_000 }).toContain(descriptor);
    expect(readJson(descriptor)).toMatchObject({
      basePath: path.relative(directory, fixture.baseRoot),
      modelPath: fixture.modelRoot,
      generatorTargets: [{ name: 'default', outputPath: path.relative(directory, fixture.externalOutput) }],
    });
    expect(fs.readdirSync(fixture.baseRoot).length).toBeGreaterThan(0);
    expect(fs.statSync(fixture.modelRoot).isDirectory()).toBe(true);
  });

  const dialog = page.getByRole('dialog', { name: 'Solution settings' });
  await report.measure({
    operation: 'edit-settings', entityType: 'Solution', entity: 'Generator target paths',
    files: [path.basename(fixture.solution)],
  }, async () => {
    await desktopMenu(app, 'Edit', 'Solution settings…');
    await expect(dialog.getByLabel('Base path')).toHaveValue(path.relative(directory, fixture.baseRoot));
    await expect(dialog.getByLabel('Model path')).toHaveValue(fixture.modelRoot);
    const target = dialog.getByRole('article', { name: 'default', exact: true });
    await expect(target.getByLabel('Output path')).toHaveValue(path.relative(directory, fixture.externalOutput));
    await target.getByLabel('Output path').fill(fixture.externalOutput);
    await button(dialog, 'Save settings').click();
  }, async () => {
    await expect(dialog).toBeHidden({ timeout: 30_000 });
    await waitFor(() => readJson(fixture.solution).generatorTargets.find(target => target.name === 'default')?.outputPath)
      .toBe(fixture.externalOutput);
    await desktopMenu(app, 'Edit', 'Solution settings…');
    await expect(dialog.getByRole('article', { name: 'default', exact: true }).getByLabel('Output path')).toHaveValue(fixture.externalOutput);
    await button(dialog, 'Cancel').click();
  });
}
