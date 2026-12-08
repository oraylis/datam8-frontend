import fs from 'node:fs';
import path from 'node:path';
import { expect } from '@playwright/test';
import { selectSolutionFile } from '../desktop-workspace-test-support.mjs';
import { readJson } from './fixture.mjs';
import { button, selectModel, waitFor } from './ui.mjs';

export function desktopMenu(app, menuLabel, itemLabel) {
  return app.evaluate(({ Menu }, { menuLabel, itemLabel }) => {
    const submenu = Menu.getApplicationMenu()?.items.find(item => item.label === menuLabel)?.submenu;
    const item = submenu?.items.find(entry => entry.label === itemLabel);
    if (!item || !item.enabled) throw new Error('Desktop command is unavailable: ' + itemLabel);
    item.click();
  }, { menuLabel, itemLabel });
}

export async function solutionLifecycle(app, page, fixture, report) {
  const parent = path.dirname(fixture.root);
  const name = 'WizardMetadata';
  const directory = path.join(parent, name);
  fs.mkdirSync(directory);
  const descriptor = path.join(directory, name + '.dm8s');
  const currentTitle = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getTitle());
  const wizard = page.getByRole('dialog', { name: 'Create New Solution' });
  await report.measure({ operation: 'new-solution', entityType: 'Solution', entity: name }, async () => {
    await page.getByTitle('New', { exact: true }).click();
    await wizard.getByLabel('Solution name').fill(name);
    await wizard.getByLabel('Solution directory').fill(directory);
    await button(wizard, 'Show solution paths').click();
    await wizard.getByLabel('Base path').fill('../Wizard Base');
    await wizard.getByLabel('Model path').fill(path.join(parent, 'Wizard Model'));
    await button(wizard, 'Create Solution').click();
  }, async () => {
    await expect(wizard).toBeHidden({ timeout: 60_000 });
    await expect.poll(currentTitle, { timeout: 60_000 }).toContain(descriptor);
    expect(readJson(descriptor)).toMatchObject({
      basePath: '../Wizard Base', modelPath: path.join(parent, 'Wizard Model'),
    });
    expect(fs.readdirSync(path.join(parent, 'Wizard Base')).length).toBeGreaterThan(0);
    expect(fs.statSync(path.join(parent, 'Wizard Model')).isDirectory()).toBe(true);
  });

  await report.measure({ operation: 'switch-solution', entityType: 'Solution', entity: path.basename(fixture.solution) }, async () => {
    await selectSolutionFile(app, fixture.solution);
    await page.getByTitle('Open', { exact: true }).click();
    await expect.poll(currentTitle, { timeout: 60_000 }).toContain(fixture.solution);
    await selectModel(page, 'Customer');
  }, () => expect(page.getByPlaceholder('Describe this entity', { exact: true }))
    .toHaveValue(fixture.entities.get('Customer').description));

  const dialog = page.getByRole('dialog', { name: 'Solution settings' });
  const relativeOutput = '../' + path.basename(fixture.externalOutput);
  await report.measure({
    operation: 'edit-settings', entityType: 'Solution', entity: 'Generator target paths',
    files: [path.basename(fixture.solution)],
  }, async () => {
    await desktopMenu(app, 'Edit', 'Solution settings…');
    await expect(dialog.getByLabel('Base path')).toHaveValue('Base');
    const target = dialog.getByRole('article', { name: 'test', exact: true });
    await expect(target.getByLabel('Output path')).toHaveValue(fixture.externalOutput);
    await target.getByLabel('Output path').fill(relativeOutput);
    await button(dialog, 'Save settings').click();
  }, async () => {
    await expect(dialog).toBeHidden({ timeout: 30_000 });
    await waitFor(() => readJson(fixture.solution).generatorTargets.find(target => target.name === 'test')?.outputPath)
      .toBe(relativeOutput);
    await desktopMenu(app, 'Edit', 'Solution settings…');
    await expect(dialog.getByRole('article', { name: 'test', exact: true }).getByLabel('Output path')).toHaveValue(relativeOutput);
    await button(dialog, 'Cancel').click();
  });
}
