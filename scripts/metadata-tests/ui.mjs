import fs from 'node:fs';
import path from 'node:path';
import { expect } from '@playwright/test';
import { entityFile, fixturePath, readJson } from './fixture.mjs';

const fileUnreadable = Symbol('File is temporarily unreadable');

export const waitFor = (read, description) => expect.poll(() => {
  try {
    return read();
  } catch (error) {
    if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error;
    return fileUnreadable;
  }
}, { message: description, timeout: 30_000 });

export const button = (scope, name) => scope.getByRole('button', { name, exact: true });
export const option = (page, name) => page.getByRole('option', { name, exact: true });
export const attributeRows = page => page.locator('.entity-attributes-table > .value-row:not(:first-child)');

export async function measureRequired(report, ...args) {
  if (!await report.measure(...args)) throw new Error('Skipping dependent operations after a failed persistence check.');
  return true;
}

export async function findAttributeRow(rows, name) {
  for (let index = 0; index < await rows.count(); index++) {
    const row = rows.nth(index);
    if (await row.locator('input').first().inputValue() === name) return row;
  }
  throw new Error('Attribute row not found: ' + name);
}

export function field(scope, label) {
  return scope.getByText(label, { exact: true }).locator('..').getByRole('textbox').first();
}

export async function fillAndBlur(input, value) {
  await input.fill(value);
  await input.press('Tab');
}

export async function choose(page, control, label) {
  await control.click();
  await option(page, label).click();
}

export async function modelNavigation(page, filter = '') {
  await dismissBlockingDialogs(page);
  const modelTab = page.getByRole('tab', { name: 'Model', exact: true });
  if (!await modelTab.isVisible().catch(() => false)) {
    const showNavigation = button(page, 'Show navigation');
    if (await showNavigation.isVisible().catch(() => false)) await showNavigation.click();
  }
  await modelTab.click();
  await page.getByRole('textbox', { name: 'Filter model entities' }).fill(filter);
}

export async function dismissBlockingDialogs(page) {
  const openPopups = page.locator('[role="menu"], [role="listbox"]');
  for (let index = await openPopups.count() - 1; index >= 0; index--) {
    const popup = openPopups.nth(index);
    if (await popup.isVisible().catch(() => false)) await page.keyboard.press('Escape');
  }
  const dialogs = page.locator('[role="dialog"], [role="alertdialog"]');
  for (let index = await dialogs.count() - 1; index >= 0; index--) {
    const dialog = dialogs.nth(index);
    if (!await dialog.isVisible().catch(() => false)) continue;
    const cancel = button(dialog, 'Cancel');
    if (await cancel.count()) await cancel.click();
    else await page.keyboard.press('Escape');
  }
}

export async function selectModel(page, name) {
  await modelNavigation(page, name);
  await button(page.locator('.tree--model'), name).click();
  await button(page, 'Overview').click();
  await expect(page.getByPlaceholder('Entity name', { exact: true })).toHaveValue(name);
}

export async function switchModelTab(page, name) {
  await page.locator('.worktab').filter({ has: page.getByText(name, { exact: true }) }).click();
  await button(page, 'Overview').click();
  await expect(page.getByPlaceholder('Entity name', { exact: true })).toHaveValue(name);
}

async function entityMenu(page, name, menuItem) {
  await selectModel(page, name);
  await button(page.locator('.tree--model'), name).click({ button: 'right' });
  await page.getByRole('menuitem', { name: menuItem }).click();
}

export async function folderMenu(page, folder, menuItem) {
  await modelNavigation(page);
  await button(page.locator('.tree--model'), folder).click({ button: 'right' });
  await page.getByRole('menuitem', { name: menuItem }).click();
}

export async function selectFolder(page, folder) {
  await modelNavigation(page);
  await button(page.locator('.tree--model'), folder).click();
  await expect(field(page, 'Folder Name')).toHaveValue(folder);
}

export async function assignProperty(page, property, value, label = 'Add property', scope = page) {
  await scope.getByRole('button', { name: label, exact: true }).click();
  const menu = page.getByRole('menu').filter({ hasText: label });
  await choose(page, menu.getByRole('combobox').nth(0), property);
  await choose(page, menu.getByRole('combobox').nth(1), value);
  await button(menu, 'Add').click();
}

export function modelActions(page, fixture, report) {
  const descriptor = (operation, entity, files = [entityFile(entity)], details) => ({
    operation, entityType: 'model', entity: entity.name, files, details,
  });
  const absolute = entity => fixturePath(fixture, entityFile(entity));
  const read = entity => readJson(absolute(entity));
  const signature = content => ({
    attributes: content.attributes.map(({ name, attributeType, dataType, ordinalNumber, properties }) => ({
      name, attributeType, dataType, ordinalNumber, properties: properties ?? [],
    })),
    properties: content.properties ?? [],
    sources: content.sources ?? [],
    relationships: content.relationships ?? [],
    transformations: content.transformations ?? [],
  });

  async function create(name, folder) {
    const entity = { name, folder, displayName: name, description: 'Created ' + name };
    const saved = await report.measure(descriptor('create', entity, undefined, { folder }), async () => {
      await modelNavigation(page);
      await page.getByTitle('Add Entity', { exact: true }).click();
      const wizard = page.getByRole('dialog', { name: 'Create Model Entity' });
      await wizard.getByPlaceholder('EntityName', { exact: true }).fill(name);
      await wizard.getByPlaceholder('Readable Name', { exact: true }).fill(name);
      await wizard.getByPlaceholder('Describe this entity...', { exact: true }).fill(entity.description);
      await wizard.getByPlaceholder('No folder selected').fill(folder);
      await button(wizard, 'Next').click();
      await button(wizard, 'Next').click();
      await button(wizard, 'Add Attribute').click();
      const attribute = wizard.locator('.entity-wizard__attribute-card');
      await attribute.getByRole('textbox').fill('PrimaryKey');
      await choose(page, attribute.getByRole('combobox').nth(0), 'int');
      await choose(page, attribute.getByRole('combobox').nth(1), 'Label');
      await button(wizard, 'Next').click();
      await button(wizard, 'Create Entity').click();
    }, async () => {
      await expect(page.getByRole('dialog', { name: 'Create Model Entity' })).toBeHidden({ timeout: 30_000 });
      await waitFor(() => read(entity), entityFile(entity)).toMatchObject({ name, description: entity.description });
      entity.id = read(entity).id;
      await selectModel(page, name);
    });
    if (!saved) return undefined;
    fixture.entities.set(name, entity);
    return entity;
  }

  async function update(entity, description, displayName) {
    await selectModel(page, entity.name);
    const original = read(entity);
    const saved = await report.measure(descriptor('update', entity, undefined, { description, displayName }), async () => {
      if (displayName !== undefined) await page.getByPlaceholder('Display name', { exact: true }).fill(displayName);
      await fillAndBlur(page.getByPlaceholder('Describe this entity', { exact: true }), description);
    }, async () => {
      await waitFor(() => read(entity), entityFile(entity)).toMatchObject({
        id: entity.id, description, ...(displayName === undefined ? {} : { displayName }),
      });
      const persisted = read(entity);
      expect(signature(persisted)).toEqual(signature(original));
      expect(persisted.displayName).toBe(displayName ?? original.displayName);
      await expect(page.getByPlaceholder('Describe this entity', { exact: true })).toHaveValue(description);
      if (displayName !== undefined) {
        await expect(page.getByPlaceholder('Display name', { exact: true })).toHaveValue(displayName);
      }
    });
    if (!saved) return false;
    entity.description = description;
    if (displayName !== undefined) entity.displayName = displayName;
    return true;
  }

  async function rename(entity, name) {
    const renamed = { ...entity, name };
    await selectModel(page, entity.name);
    const saved = await report.measure(descriptor('rename', entity, [entityFile(entity), entityFile(renamed)], { newName: name }), async () => {
      await fillAndBlur(page.getByPlaceholder('Entity name', { exact: true }), name);
    }, async () => {
      await waitFor(() => read(renamed), entityFile(renamed)).toMatchObject({ name, id: entity.id });
      await waitFor(() => fs.existsSync(absolute(entity)), entityFile(entity)).toBe(false);
      await selectModel(page, name);
    });
    if (!saved) return false;
    fixture.entities.delete(entity.name);
    entity.name = name;
    fixture.entities.set(name, entity);
    return true;
  }

  async function clone(entity) {
    let name = entity.name + '_copy';
    for (let n = 2; fixture.entities.has(name); n++) name = entity.name + '_copy' + n;
    const clone = { name, folder: entity.folder, displayName: name, description: entity.description };
    const saved = await report.measure(descriptor('clone', entity, [entityFile(clone)], { cloneName: name }), async () => {
      await entityMenu(page, entity.name, /^Duplicate/);
    }, async () => {
      await waitFor(() => read(clone), entityFile(clone)).toMatchObject({ name, description: entity.description });
      clone.id = read(clone).id;
      expect(clone.id).not.toBe(entity.id);
      expect(read(clone).attributes).toEqual(read(entity).attributes);
      await selectModel(page, clone.name);
    });
    if (!saved) return undefined;
    fixture.entities.set(name, clone);
    return clone;
  }

  async function move(entity, folder, functionFiles = []) {
    const moved = { ...entity, folder };
    const saved = await report.measure(descriptor('move', entity, [entityFile(entity), entityFile(moved), ...functionFiles], { from: entity.folder, to: folder }), async () => {
      await entityMenu(page, entity.name, /^Move to/);
      const dialog = page.getByRole('dialog', { name: 'Move entity', exact: true });
      await dialog.getByPlaceholder('No folder selected').fill(folder);
      await button(dialog, 'Move').click();
    }, async () => {
      await waitFor(() => read(moved), entityFile(moved)).toMatchObject({ name: entity.name, id: entity.id });
      await waitFor(() => fs.existsSync(absolute(entity)), entityFile(entity)).toBe(false);
      await selectModel(page, entity.name);
    });
    if (!saved) return false;
    entity.folder = folder;
    return true;
  }

  async function remove(entity) {
    const saved = await report.measure(descriptor('delete', entity), async () => {
      await entityMenu(page, entity.name, /^Delete/);
      await button(page.getByRole('dialog', { name: /Delete 1 entities/ }), 'Delete').click();
    }, async () => {
      await waitFor(() => fs.existsSync(absolute(entity)), entityFile(entity)).toBe(false);
      await expect(button(page.locator('.tree--model'), entity.name)).toHaveCount(0);
    });
    if (!saved) return false;
    fixture.entities.delete(entity.name);
    return true;
  }

  return { create, update, rename, clone, move, remove, read, descriptor };
}
