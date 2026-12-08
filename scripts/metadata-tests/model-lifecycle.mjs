import fs from 'node:fs';
import path from 'node:path';
import { expect } from '@playwright/test';
import { archive, entityFile, fixturePath, primary, readJson } from './fixture.mjs';
import {
  assignProperty, button, choose, field, fillAndBlur, folderMenu,
  modelNavigation, selectFolder, selectModel, waitFor,
} from './ui.mjs';

async function attributes(page, model, report, entity) {
  const operation = name => ({ ...model.descriptor(name, entity), entityType: 'Attribute' });
  await button(page, 'Attributes').click();
  const rows = page.locator('.entity-attributes-table .value-row');
  const added = rows.nth(1);
  const addedName = added.locator('.table-row input').first();
  const names = () => model.read(entity).attributes.map(attribute => attribute.name);

  await report.measure(operation('create'), () => button(page, 'Add Attribute').click(), async () => {
    await expect(addedName).toHaveValue('new_column');
    await waitFor(names).toEqual(['PrimaryKey', 'new_column']);
  });
  await report.measure(operation('rename'), () => fillAndBlur(addedName, 'CustomerCode'), async () => {
    await expect(addedName).toHaveValue('CustomerCode');
    await waitFor(names).toEqual(['PrimaryKey', 'CustomerCode']);
  });
  await report.measure(operation('assign-data-type'), () => choose(page, added.getByRole('combobox').first(), 'text'), async () => {
    await waitFor(() => model.read(entity).attributes[1]?.dataType?.type).toBe('text');
  });
  await report.measure(operation('assign-attribute-type'), async () => {
    await added.getByTitle('Open details', { exact: true }).click();
    const control = added.getByText('Attribute Type', { exact: true }).locator('..').getByRole('combobox');
    await choose(page, control, 'Label');
    await added.getByTitle('Open details', { exact: true }).click();
  }, async () => {
    await waitFor(() => model.read(entity).attributes[1]?.attributeType).toBe('Label');
  });
  await report.measure(operation('assign-property'), async () => {
    await assignProperty(page, 'Tier', 'Gold', 'Add column property', added);
  }, () => waitFor(() => model.read(entity).attributes[1]?.properties).toMatchObject([{ property: 'Tier', value: 'Gold' }]));
  await report.measure(operation('change-property'), async () => {
    await added.getByLabel('Remove Tier', { exact: true }).click();
    await assignProperty(page, 'Tier', 'Standard', 'Add column property', added);
  }, () => waitFor(() => model.read(entity).attributes[1]?.properties).toMatchObject([{ property: 'Tier', value: 'Standard' }]));
  await report.measure(operation('reorder'), () => added.getByTitle('Click to select or drag to reorder')
    .dragTo(rows.first(), { targetPosition: { x: 20, y: 3 } }), async () => {
    await waitFor(names).toEqual(['CustomerCode', 'PrimaryKey']);
    expect(model.read(entity).attributes.map(attr => attr.ordinalNumber)).toEqual([1, 2]);
  });
  await report.measure(operation('delete'), () => rows.first().getByTitle('Remove attribute', { exact: true }).click(), async () => {
    await waitFor(names).toEqual(['PrimaryKey']);
    await expect(rows).toHaveCount(1);
  });
}

async function sources(page, model, report, entity, target) {
  const operation = name => ({ ...model.descriptor(name, entity), entityType: 'Source' });
  await button(page, 'Sources').click();
  const source = page.locator('.source-block').filter({ has: page.getByTitle('Delete source', { exact: true }) });
  const read = () => model.read(entity).sources[0];
  await report.measure(operation('create-internal'), async () => {
    await button(page, 'Add source').click();
    await page.getByRole('menuitem', { name: 'Internal source', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Add Internal Source' });
    await choose(page, dialog.getByRole('combobox').nth(0), 'Core');
    await choose(page, dialog.getByRole('combobox').nth(1), target.name);
    await button(dialog, 'Save').click();
  }, async () => {
    await expect(source).toBeVisible();
    await waitFor(() => read()?.sourceLocation).toBe(target.id);
  });
  await report.measure(operation('add-mapping'), () => button(source, 'Add Mapping').click(), async () => {
    await waitFor(() => read()?.mapping).toMatchObject([{ sourceName: 'CustomerId', targetName: 'PrimaryKey' }]);
  });
  await report.measure(operation('edit-mapping'), () => choose(page, source.locator('.entity-mapping-table').getByRole('combobox').first(), 'Name'), async () => {
    await waitFor(() => read()?.mapping[0]?.sourceName).toBe('Name');
  });
  await report.measure(operation('remove-mapping'), () => source.getByTitle('Remove mapping', { exact: true }).click(), async () => {
    await waitFor(() => read()?.mapping?.length ?? 0).toBe(0);
    await expect(source.getByTitle('Remove mapping', { exact: true })).toHaveCount(0);
  });
  await report.measure(operation('delete'), () => source.getByTitle('Delete source', { exact: true }).click(), async () => {
    await waitFor(() => model.read(entity).sources).toEqual([]);
  });
  await report.measure(operation('create-external'), async () => {
    await button(page, 'Add source').click();
    await page.getByRole('menuitem', { name: 'External source', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Add External Source' });
    await choose(page, dialog.getByRole('combobox'), 'FixtureSource');
    await dialog.getByPlaceholder('crm_db.dbo.orders, file path, etc.').fill('fixture/customers.csv');
    await button(dialog, 'Save').click();
  }, () => waitFor(read).toMatchObject({ dataSource: 'FixtureSource', sourceLocation: 'fixture/customers.csv' }));
  await report.measure(operation('edit-external'), async () => {
    await source.getByTitle('Open details', { exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Edit External Source' });
    await dialog.getByPlaceholder('Contract or metadata object').fill('fixture/customers.contract.yaml');
    await dialog.getByPlaceholder('Alias for display').fill('Synthetic customer extract');
    await button(dialog, 'Save').click();
  }, () => waitFor(read).toMatchObject({
    sourceAlias: 'Synthetic customer extract', metadataLocation: 'fixture/customers.contract.yaml',
  }));
  await report.measure(operation('delete-external'), () => source.getByTitle('Delete source', { exact: true }).click(), async () => {
    await waitFor(() => model.read(entity).sources).toEqual([]);
  });
}

async function relationships(page, model, report, entity, target) {
  const operation = name => ({ ...model.descriptor(name, entity), entityType: 'Relationship' });
  const relationship = page.locator('.source-block').filter({ has: page.getByTitle('Remove relationship', { exact: true }) });
  const read = () => model.read(entity).relationships[0];
  await button(page, 'Relationships').click();
  await report.measure(operation('create-internal'), async () => {
    await button(page, 'Add relationship').click();
    await page.getByRole('menuitem', { name: 'Internal relationship', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Add Internal Relationship' });
    await choose(page, dialog.getByRole('combobox').nth(0), 'Core');
    await choose(page, dialog.getByRole('combobox').nth(1), target.name);
    await button(dialog, 'Add Mapping').click();
    await button(dialog, 'Save').click();
  }, async () => {
    await expect(relationship).toBeVisible();
    await waitFor(read).toMatchObject({ targetLocation: target.id, attributes: [{ sourceName: 'PrimaryKey', targetName: target.attributes[0].name }] });
  });
  await report.measure(operation('edit-mapping'), async () => {
    await relationship.getByTitle('Open details', { exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Edit Internal Relationship' });
    await choose(page, dialog.locator('.entity-mapping-table').getByRole('combobox').nth(1), 'Name');
    await button(dialog, 'Save').click();
  }, async () => {
    await waitFor(() => read()?.attributes[0]?.targetName).toBe('Name');
  });
  await report.measure(operation('delete'), () => relationship.getByTitle('Remove relationship', { exact: true }).click(), async () => {
    await waitFor(() => model.read(entity).relationships).toEqual([]);
  });
  await report.measure(operation('create-external'), async () => {
    await button(page, 'Add relationship').click();
    await page.getByRole('menuitem', { name: 'External relationship', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Add External Relationship' });
    await choose(page, dialog.getByRole('combobox'), 'FixtureSource');
    await dialog.getByPlaceholder('dbo.Customer, API path, etc.').fill('fixture/customer_lookup.csv');
    await button(dialog, 'Add Mapping').click();
    await dialog.getByPlaceholder('Target column').fill('CustomerKey');
    await button(dialog, 'Save').click();
  }, () => waitFor(read).toMatchObject({
    targetLocation: 'fixture/customer_lookup.csv', dataSource: 'FixtureSource',
    attributes: [{ sourceName: 'PrimaryKey', targetName: 'CustomerKey' }],
  }));
  await report.measure(operation('edit-external'), async () => {
    await relationship.getByTitle('Open details', { exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Edit External Relationship' });
    await dialog.getByPlaceholder('Alias for display').fill('Fixture lookup');
    await button(dialog, 'Save').click();
  }, () => waitFor(() => read()?.alias).toBe('Fixture lookup'));
  await report.measure(operation('delete-external'), () => relationship.getByTitle('Remove relationship', { exact: true }).click(),
    () => waitFor(() => model.read(entity).relationships).toEqual([]));
}

async function transformations(page, fixture, model, report, entity) {
  const steps = page.locator('.entity-transformations-table .value-row');
  const step = steps.first();
  const stepName = step.locator('.table-row input');
  const names = () => model.read(entity).transformations.map(entry => entry.name);
  const python = name => 'Model/' + entity.folder + '/' + name + '.py';
  const file = name => fixturePath(fixture, python(name));
  const operation = (name, ...paths) => ({
    ...model.descriptor(name, entity, [entityFile(entity), ...paths]),
    entityType: paths.length ? 'Function' : 'Transformation',
  });
  const code = 'def transform(frame):\n    return frame\n';
  await button(page, 'Transformations').click();

  await report.measure(operation('create'), () => button(page, 'Add Step').click(), async () => {
    await waitFor(names).toEqual(['Step1']);
  });
  await report.measure(operation('update'), () => fillAndBlur(stepName, 'Normalize'), async () => {
    await waitFor(names).toEqual(['Normalize']);
  });
  await report.measure(operation('create', python('Normalize')), () => choose(page, step.getByRole('combobox'), 'function'), async () => {
    await waitFor(() => fs.existsSync(file('Normalize'))).toBe(true);
    await waitFor(() => model.read(entity).transformations[0]?.function?.source).toBe('Normalize.py');
    await expect(step.getByTitle('Toggle code', { exact: true })).toBeVisible();
  });
  await report.measure(operation('update-python', python('Normalize')), async () => {
    await step.getByTitle('Toggle code', { exact: true }).click();
    await fillAndBlur(step.locator('textarea'), code);
  }, async () => {
    await waitFor(() => fs.readFileSync(file('Normalize'), 'utf8')).toBe(code);
    await expect(step.locator('textarea')).toHaveValue(code);
  });
  await report.measure(operation('rename', python('Normalize'), python('NormalizeRenamed')), () => fillAndBlur(stepName, 'NormalizeRenamed'), async () => {
    await waitFor(() => fs.readFileSync(file('NormalizeRenamed'), 'utf8')).toBe(code);
    await waitFor(() => model.read(entity).transformations[0]?.function?.source).toBe('NormalizeRenamed.py');
    await expect(stepName).toHaveValue('NormalizeRenamed');
    expect(fs.existsSync(file('Normalize'))).toBe(false);
  });
  await report.measure(operation('create'), () => button(page, 'Add Step').click(), async () => {
    await waitFor(names).toEqual(['NormalizeRenamed', 'Step2']);
  });
  await report.measure(operation('reorder'), () => steps.nth(1).getByTitle('Drag to reorder')
    .dragTo(step, { targetPosition: { x: 20, y: 3 } }), async () => {
    await waitFor(names).toEqual(['Step2', 'NormalizeRenamed']);
    expect(model.read(entity).transformations.map(entry => entry.stepNo)).toEqual([1, 2]);
  });
  const sourceBeforeMove = python('NormalizeRenamed');
  const sourceAfterMove = 'Model/' + archive + '/NormalizeRenamed.py';
  const originalFolder = entity.folder;
  await model.move(entity, archive, [sourceBeforeMove, sourceAfterMove]);
  expect(fs.readFileSync(fixturePath(fixture, sourceAfterMove), 'utf8')).toBe(code);
  expect(fs.existsSync(fixturePath(fixture, sourceBeforeMove))).toBe(false);
  await model.move(entity, originalFolder, [sourceBeforeMove, sourceAfterMove]);
  expect(fs.readFileSync(fixturePath(fixture, sourceBeforeMove), 'utf8')).toBe(code);
  await button(page, 'Transformations').click();

  await report.measure(operation('delete', python('NormalizeRenamed')), () => steps.nth(1).getByTitle('Remove', { exact: true }).click(), async () => {
    await waitFor(names).toEqual(['Step2']);
    await waitFor(() => fs.existsSync(file('NormalizeRenamed'))).toBe(false);
  });
  await report.measure(operation('delete'), () => step.getByTitle('Remove', { exact: true }).click(), async () => {
    await waitFor(names).toEqual([]);
  });
}

async function folderLifecycle(page, fixture, model, report, entity) {
  const folder = 'LifecycleFolder';
  const folderPath = 'Core/' + folder;
  const folderMetadata = name => 'Model/Core/' + name + '/.properties.json';
  const absolute = name => fixturePath(fixture, folderMetadata(name));
  const read = name => readJson(absolute(name)).folders[0];
  const operation = (operation, name = folder, files = [folderMetadata(name)]) => ({
    operation, entityType: 'Folder', entity: name, files,
  });
  await report.measure(operation('create'), async () => {
    await folderMenu(page, 'Core', 'New Folder...');
    const dialog = page.getByRole('dialog', { name: 'Create Folder' });
    await dialog.getByLabel('Folder name').fill(folder);
    await button(dialog, 'Create').click();
  }, async () => {
    await waitFor(() => read(folder)?.name).toBe(folder);
  });

  await modelNavigation(page);
  const core = button(page.locator('.tree--model'), 'Core');
  if (await core.locator('.chevron--open').count() === 0) await core.locator('.chevron').click();
  await selectFolder(page, folder);
  const id = read(folder).id;
  await report.measure(operation('update'), () => fillAndBlur(page.getByPlaceholder('Optional description'), 'Lifecycle folder'), async () => {
    await waitFor(() => read(folder)).toMatchObject({ id, description: 'Lifecycle folder' });
  });
  await report.measure(operation('assign-property'), () => assignProperty(page, 'Tier', 'Standard', 'Add folder property'), async () => {
    await waitFor(() => read(folder)?.properties).toMatchObject([{ property: 'Tier', value: 'Standard' }]);
  });

  const product = page.getByText('Data Product', { exact: true }).locator('..').getByRole('combobox');
  const module = page.getByText('Data Module', { exact: true }).locator('..').getByRole('combobox');
  await report.measure(operation('assign-product-and-module'), async () => {
    await choose(page, product, 'LifecycleProduct');
    await choose(page, module, 'LifecycleProductModule');
  }, () => waitFor(() => read(folder)).toMatchObject({ dataProduct: 'LifecycleProduct', dataModule: 'LifecycleProductModule' }));

  const child = 'Nested';
  const childFile = parent => 'Model/Core/' + parent + '/' + child + '/.properties.json';
  await report.measure(operation('create-nested', child, [childFile(folder)]), async () => {
    await folderMenu(page, folder, 'New Folder...');
    const dialog = page.getByRole('dialog', { name: 'Create Folder' });
    await dialog.getByLabel('Folder name').fill(child);
    await button(dialog, 'Create').click();
  }, async () => {
    await waitFor(() => readJson(fixturePath(fixture, childFile(folder))).folders[0]?.name).toBe(child);
  });
  const childId = readJson(fixturePath(fixture, childFile(folder))).folders[0].id;

  const moved = await model.clone(entity);
  await model.move(moved, folderPath + '/' + child);
  const checkInheritance = () => expect(page.locator('.chip--inherited').filter({ hasText: 'Tier' })).toContainText('Standard');
  await checkInheritance();
  const entityOperation = name => ({ ...model.descriptor(name, moved), entityType: 'Entity property' });
  await report.measure(entityOperation('override'), () => assignProperty(page, 'Tier', 'Gold'), async () => {
    await waitFor(() => model.read(moved).properties).toMatchObject([{ property: 'Tier', value: 'Gold' }]);
    await expect(page.locator('.chip').filter({ hasText: 'Tier' })).toContainText('Gold');
  });
  await report.measure(entityOperation('remove-override'), () => page.getByLabel('Remove Tier', { exact: true }).click(), async () => {
    await waitFor(() => model.read(moved).properties?.length ?? 0).toBe(0);
    await checkInheritance();
  });

  const renamed = 'LifecycleArchive';
  const renamedEntity = { ...moved, folder: 'Core/' + renamed + '/' + child };
  await modelNavigation(page);
  if (await core.locator('.chevron--open').count() === 0) await core.locator('.chevron').click();
  await selectFolder(page, folder);
  await report.measure(operation('rename', folder, [
    folderMetadata(folder), folderMetadata(renamed), childFile(folder), childFile(renamed), entityFile(moved), entityFile(renamedEntity),
  ]), () => fillAndBlur(field(page, 'Folder Name'), renamed), async () => {
    await waitFor(() => read(renamed)).toMatchObject({ name: renamed, id });
    await waitFor(() => fs.existsSync(absolute(folder))).toBe(false);
    await waitFor(() => model.read(renamedEntity).id).toBe(moved.id);
    expect(readJson(fixturePath(fixture, childFile(renamed))).folders[0].id).toBe(childId);
    await selectModel(page, moved.name);
    await checkInheritance();
  });
  moved.folder = renamedEntity.folder;
  await model.move(moved, archive);
  await model.remove(moved);
  await modelNavigation(page);
  if (await core.locator('.chevron--open').count() === 0) await core.locator('.chevron').click();
  await report.measure(operation('delete', renamed, [folderMetadata(renamed), childFile(renamed)]), async () => {
    await folderMenu(page, renamed, 'Delete Folder');
    await button(page.getByRole('dialog', { name: 'Delete folder?' }), 'Delete').click();
  }, async () => {
    await waitFor(() => fs.existsSync(absolute(renamed))).toBe(false);
    await waitFor(() => fs.existsSync(fixturePath(fixture, childFile(renamed)))).toBe(false);
    await expect(button(page.locator('.tree--model'), renamed)).toHaveCount(0);
  });
}

async function sharedFunction(page, fixture, model, report, entity) {
  await selectModel(page, entity.name);
  await button(page, 'Transformations').click();
  const steps = page.locator('.entity-transformations-table .value-row');
  const source = 'Model/' + entity.folder + '/shared.py';
  const file = fixturePath(fixture, source);
  const code = '# Updated through the shared transformation editor' + '\n';
  const descriptor = (operation, files) => ({
    ...model.descriptor(operation, entity, files), entityType: 'Shared Function',
  });
  await report.measure(descriptor('edit', [entityFile(entity), source]), async () => {
    await steps.first().getByTitle('Toggle code', { exact: true }).click();
    await fillAndBlur(steps.first().locator('textarea'), code);
  }, () => waitFor(() => fs.readFileSync(file, 'utf8')).toBe(code));

  await report.measure(descriptor('remove-one-reference', [entityFile(entity)]), () => steps.first().getByTitle('Remove', { exact: true }).click(), async () => {
    await waitFor(() => model.read(entity).transformations.map(entry => entry.name)).toEqual(['Shared2']);
    expect(fs.readFileSync(file, 'utf8')).toBe(code);
    await steps.first().getByTitle('Toggle code', { exact: true }).click();
    await expect(steps.first().locator('textarea')).toHaveValue(code);
  });
  await report.measure(descriptor('remove-last-local-reference', [entityFile(entity)]), () => steps.first().getByTitle('Remove', { exact: true }).click(), async () => {
    await waitFor(() => model.read(entity).transformations).toEqual([]);
    expect(fs.readFileSync(file, 'utf8')).toBe(code);
  });

  const peer = fixture.entities.get('OrderItem');
  await selectModel(page, peer.name);
  await button(page, 'Transformations').click();
  await steps.first().getByTitle('Toggle code', { exact: true }).click();
  await expect(steps.first().locator('textarea')).toHaveValue(code);
  await report.measure({
    ...model.descriptor('remove-last-reference', peer, [entityFile(peer), source]), entityType: 'Shared Function',
  }, () => steps.first().getByTitle('Remove', { exact: true }).click(), async () => {
    await waitFor(() => model.read(peer).transformations).toEqual([]);
    await waitFor(() => fs.existsSync(file)).toBe(false);
  });
}

export async function modelLifecycle(page, fixture, model, report) {
  const customer = fixture.entities.get('Customer');
  let entity;
  try {
    entity = await model.create('LifecycleEntity', primary);
    if (entity) {
      await model.update(entity, 'Lifecycle description', 'Lifecycle display name');
      await model.rename(entity, 'LifecycleRenamed');
    }
  } catch (error) {
    report.recordFailure('Model entity create, update or rename: ' + error.message);
  }
  if (entity) {
    for (const [label, action] of [
      ['attributes', () => attributes(page, model, report, entity)],
      ['sources', () => sources(page, model, report, entity, customer)],
      ['relationships', () => relationships(page, model, report, entity, customer)],
      ['transformations', () => transformations(page, fixture, model, report, entity)],
      ['folder lifecycle', () => folderLifecycle(page, fixture, model, report, entity)],
      ['entity delete', () => model.remove(entity)],
    ]) {
      try {
        await action();
      } catch (error) {
        report.recordFailure('Model lifecycle ' + label + ': ' + error.message);
      }
    }
  }
  try {
    await sharedFunction(page, fixture, model, report, customer);
  } catch (error) {
    report.recordFailure('Shared Function lifecycle: ' + error.message);
  }
}
