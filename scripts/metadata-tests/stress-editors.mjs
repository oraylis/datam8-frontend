import fs from 'node:fs';
import path from 'node:path';
import { expect } from '@playwright/test';
import { entityFile, readJson } from './fixture.mjs';
import {
  assignProperty, button, choose, field, fillAndBlur, folderMenu,
  modelNavigation, selectFolder, selectModel, waitFor,
} from './ui.mjs';

export function stressEditors(page, fixture, model, report) {
  const subject = fixture.entities.get('Fixture0002');
  const target = fixture.entities.get('Fixture0001');
  const properties = 'Base/Properties.json';
  let baseName, baseDisplay, folderName;
  let attributeName;

  async function base(index, random) {
    await page.getByRole('tab', { name: 'Base', exact: true }).click();
    await page.getByRole('textbox', { name: 'Filter base entities' }).fill('');
    await button(page.locator('.sidebar__scrollable'), 'Properties').click();
    const editor = page.locator('.base-editor');
    const list = page.getByRole('table', { name: 'Base items' });
    const read = () => readJson(path.join(fixture.root, properties)).properties;
    const action = baseName ? ['update', 'rename'][random(2)] : 'create';
    await report.measure({
      operation: action, entityType: 'Properties', entity: baseName ?? 'Property1', files: [properties],
      details: { index },
    }, async () => {
      if (action === 'create') {
        await button(page.locator('.base-list__header'), 'Add').click();
      } else {
        await list.getByTitle(baseDisplay, { exact: true }).click();
        await fillAndBlur(field(editor, action === 'rename' ? 'Name *' : 'Display Name *'),
          action === 'rename' ? 'StressProperty' + index : 'Stress property ' + index);
      }
    }, async () => {
      if (action === 'create') {
        baseName = 'Property1';
        baseDisplay = baseName;
      } else if (action === 'rename') baseName = 'StressProperty' + index;
      else baseDisplay = 'Stress property ' + index;
      await waitFor(() => read().find(item => item.name === baseName)).toMatchObject({ name: baseName, displayName: baseDisplay });
    });
  }

  async function attributes(index, random) {
    await selectModel(page, subject.name);
    await button(page, 'Attributes').click();
    const table = page.locator('.entity-attributes-table');
    const rows = table.locator('.value-row');
    const before = model.read(subject).attributes;
    const attrIndex = before.findIndex(item => item.name === attributeName);
    const action = attrIndex < 0 ? 'create' : ['update', 'rename', 'reorder', 'delete'][random(4)];
    const row = rows.nth(attrIndex < 0 ? before.length : attrIndex);
    const nextName = 'StressColumn' + index;
    const nextType = before[attrIndex]?.dataType?.type === 'text' ? 'int' : 'text';
    await report.measure({
      ...model.descriptor(action, subject), entityType: 'Attribute', details: { attributeName, nextName, nextType, index },
    }, async () => {
      switch (action) {
        case 'create':
          await button(page, 'Add Attribute').click();
          break;
        case 'update':
          await choose(page, row.getByRole('combobox').first(), nextType);
          break;
        case 'rename':
          await fillAndBlur(row.locator('.table-row input').first(), nextName);
          break;
        case 'reorder': {
          const destination = attrIndex === 0 ? rows.last() : rows.first();
          const box = await destination.boundingBox();
          await row.getByTitle('Click to select or drag to reorder').dragTo(destination, {
            targetPosition: { x: 20, y: attrIndex === 0 ? Math.max(3, box.height - 4) : 3 },
          });
          break;
        }
        case 'delete':
          await row.getByTitle('Remove attribute', { exact: true }).click();
          break;
      }
    }, async () => {
      const read = () => model.read(subject).attributes;
      if (action === 'create') {
        await waitFor(() => read().length).toBe(before.length + 1);
        attributeName = read().at(-1).name;
      } else if (action === 'update') {
        await waitFor(() => read()[attrIndex]?.dataType?.type).toBe(nextType);
      } else if (action === 'rename') {
        await waitFor(() => read()[attrIndex]?.name).toBe(nextName);
        attributeName = nextName;
      } else if (action === 'reorder') {
        await waitFor(() => read()[attrIndex === 0 ? before.length - 1 : 0]?.name).toBe(attributeName);
      } else {
        await waitFor(() => read().map(attr => attr.name)).toEqual(before.filter(attr => attr.name !== attributeName).map(attr => attr.name));
        attributeName = undefined;
      }
    });
  }

  async function property() {
    await selectModel(page, subject.name);
    const current = model.read(subject).properties?.find(entry => entry.property === 'Tier');
    const value = current?.value === 'Gold' ? 'Silver' : 'Gold';
    await report.measure({ ...model.descriptor('assign', subject), entityType: 'Entity property', details: { value } }, async () => {
      if (current) await page.getByLabel('Remove Tier', { exact: true }).click();
      await assignProperty(page, 'Tier', value);
    }, () => waitFor(() => model.read(subject).properties?.find(entry => entry.property === 'Tier')?.value).toBe(value));
  }

  async function linkage(relationship) {
    await selectModel(page, subject.name);
    const singular = relationship ? 'relationship' : 'source';
    await button(page, relationship ? 'Relationships' : 'Sources').click();
    const read = () => model.read(subject)[relationship ? 'relationships' : 'sources'] ?? [];
    const remove = read().length > 0;
    const action = remove ? 'delete-internal' : 'create-internal';
    await report.measure({
      ...model.descriptor(action, subject), entityType: relationship ? 'Relationship' : 'Source',
    }, async () => {
      if (remove) {
        await page.getByTitle(relationship ? 'Remove relationship' : 'Delete source', { exact: true }).click();
      } else {
        await button(page, 'Add ' + singular).click();
        await page.getByRole('menuitem', { name: 'Internal ' + singular, exact: true }).click();
        const dialog = page.getByRole('dialog', { name: relationship ? 'Add Internal Relationship' : 'Add Internal Source' });
        await choose(page, dialog.getByRole('combobox').nth(0), 'Core');
        await choose(page, dialog.getByRole('combobox').nth(1), target.name);
        if (relationship) await button(dialog, 'Add Mapping').click();
        await button(dialog, 'Save').click();
      }
    }, () => waitFor(() => read().map(item => item.targetLocation ?? item.sourceLocation))
      .toEqual(remove ? [] : [target.id]));
  }

  async function transformation(index, random) {
    await selectModel(page, subject.name);
    await button(page, 'Transformations').click();
    const read = () => model.read(subject).transformations ?? [];
    const current = read().at(-1);
    const step = page.locator('.entity-transformations-table .value-row').last();
    const created = 'StressFunction' + index;
    const currentSource = current?.function?.source;
    const action = !current ? 'create-step' : !currentSource ? 'create-function' : ['edit-python', 'delete-function'][random(2)];
    const source = 'Model/' + subject.folder + '/' + (currentSource ?? current?.name + '.py');
    const code = '# Synthetic stress revision ' + index + '\n';
    await report.measure({
      ...model.descriptor(action, subject, [entityFile(subject), ...(current ? [source] : [])]),
      entityType: action === 'create-step' ? 'Transformation' : 'Function',
    }, async () => {
      switch (action) {
        case 'create-step':
          await button(page, 'Add Step').click();
          await fillAndBlur(step.locator('input').first(), created);
          break;
        case 'create-function':
          await choose(page, step.getByRole('combobox'), 'function');
          break;
        case 'edit-python':
          if (!await step.locator('textarea').count()) await step.getByTitle('Toggle code', { exact: true }).click();
          await fillAndBlur(step.locator('textarea'), code);
          break;
        case 'delete-function':
          await step.getByTitle('Remove', { exact: true }).click();
          break;
      }
    }, async () => {
      const file = path.join(fixture.root, source);
      if (action === 'create-step') await waitFor(() => read().at(-1)?.name).toBe(created);
      if (action === 'create-function') {
        await waitFor(() => read().at(-1)?.function?.source).toBe(current.name + '.py');
        expect(fs.existsSync(file)).toBe(true);
      }
      if (action === 'edit-python') await waitFor(() => fs.readFileSync(file, 'utf8')).toBe(code);
      if (action === 'delete-function') {
        await waitFor(() => read()).toEqual([]);
        await waitFor(() => fs.existsSync(file)).toBe(false);
      }
    });
  }

  async function folder(index, random) {
    await modelNavigation(page);
    const core = button(page.locator('.tree--model'), 'Core');
    if (!await core.locator('.chevron--open').count()) await core.locator('.chevron').click();
    const next = 'StressFolder' + index;
    const file = name => 'Model/Core/' + name + '/.properties.json';
    const action = !folderName ? 'create' : ['rename', 'delete'][random(2)];
    const read = name => readJson(path.join(fixture.root, file(name))).folders[0];
    const entity = folderName ?? next;
    const id = folderName ? fixture.folderIds.get('Core/' + folderName) : undefined;
    await report.measure({
      operation: action, entityType: 'Folder', entity, details: { next },
      files: [file(entity), ...(action === 'rename' ? [file(next)] : [])],
    }, async () => {
      if (action === 'create') {
        await folderMenu(page, 'Core', 'New Folder...');
        const dialog = page.getByRole('dialog', { name: 'Create Folder' });
        await dialog.getByLabel('Folder name').fill(next);
        await button(dialog, 'Create').click();
      } else if (action === 'rename') {
        await selectFolder(page, folderName);
        await fillAndBlur(field(page, 'Folder Name'), next);
      } else {
        await folderMenu(page, folderName, 'Delete Folder');
        await button(page.getByRole('dialog', { name: 'Delete folder?' }), 'Delete').click();
      }
    }, async () => {
      if (action !== 'create') {
        await waitFor(() => fs.existsSync(path.join(fixture.root, file(folderName)))).toBe(false);
        fixture.folderIds.delete('Core/' + folderName);
      }
      if (action === 'delete') folderName = undefined;
      else {
        await waitFor(() => read(next)?.name).toBe(next);
        if (id !== undefined) expect(read(next).id).toBe(id);
        fixture.folderIds.set('Core/' + next, read(next).id);
        folderName = next;
      }
    });
  }

  return { base, attributes, property, linkage, transformation, folder };
}
