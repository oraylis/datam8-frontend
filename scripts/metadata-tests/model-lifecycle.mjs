import fs from 'node:fs';
import path from 'node:path';
import { expect } from '@playwright/test';
import { archive, entityFile, fixturePath, primary, readJson } from './fixture.mjs';
import {
  assignProperty, button, choose, field, fillAndBlur, folderMenu,
  attributeRows, dismissBlockingDialogs, findAttributeRow, measureRequired, modelNavigation, selectFolder, selectModel, waitFor,
} from './ui.mjs';

const folderMetadata = name => 'Model/Core/' + name + '/.properties.json';
const childFolderMetadata = name => 'Model/Core/' + name + '/Nested/.properties.json';
const absoluteFolderMetadata = (fixture, name) => fixturePath(fixture, folderMetadata(name));

async function attributes(page, model, report, entity, base) {
  const operation = name => ({ ...model.descriptor(name, entity), entityType: 'Attribute' });
  const measure = async (...args) => {
    const saved = await measureRequired(report, ...args);
    if (!saved) throw new Error('Skipping dependent attribute operations after a failed save.');
  };
  await button(page, 'Attributes').click();
  const rows = attributeRows(page);
  const added = rows.last();
  const addedName = added.locator('.table-row input').first();
  const names = () => model.read(entity).attributes.map(attribute => attribute.name);

  await measure(operation('create'), () => button(page, 'Add Attribute').click(), async () => {
    await expect(addedName).toHaveValue('new_column');
    await waitFor(names).toEqual(['PrimaryKey', 'new_column']);
  });
  await measure(operation('rename'), () => fillAndBlur(addedName, 'CustomerCode'), async () => {
    await expect(addedName).toHaveValue('CustomerCode');
    await waitFor(names).toEqual(['PrimaryKey', 'CustomerCode']);
  });
  await measure(operation('assign-data-type'), () => choose(page, added.getByRole('combobox').first(), base.dataType), async () => {
    await waitFor(() => model.read(entity).attributes[1]?.dataType?.type).toBe(base.dataType);
  });
  await measure(operation('assign-attribute-type'), async () => {
    const details = added.getByTitle('Open details', { exact: true });
    await details.focus();
    await details.press('Enter');
    const dialog = page.getByRole('dialog', { name: 'Attribute Details' });
    const control = dialog.getByText('Attribute Type', { exact: true }).locator('..').getByRole('combobox');
    // Attribute type options display their configured displayName, while the saved
    // attribute reference still uses the underlying name in `base.attributeType`.
    await choose(page, control, 'Lifecycle Attribute Types');
    await button(dialog, 'Save').click();
  }, async () => {
    await waitFor(() => model.read(entity).attributes[1]?.attributeType).toBe(base.attributeType);
  });
  await measure(operation('assign-property'), async () => {
    await assignProperty(page, base.property, base.propertyValue, 'Add column property', added);
  }, () => waitFor(() => model.read(entity).attributes[1]?.properties).toMatchObject([
    { property: base.property, value: base.propertyValue },
  ]));
  await measure(operation('remove-property'), async () => {
    const remove = added.getByLabel('Remove ' + base.property, { exact: true });
    await remove.focus();
    await remove.press('Enter');
  }, async () => {
    await waitFor(() => model.read(entity).attributes[1]?.properties?.length ?? 0).toBe(0);
    await expect(added.getByLabel('Remove ' + base.property, { exact: true })).toHaveCount(0);
  });
  await measure(operation('change-property'), async () => {
    await assignProperty(page, base.property, base.propertyValue, 'Add column property', added);
  }, () => waitFor(() => model.read(entity).attributes[1]?.properties).toMatchObject([
    { property: base.property, value: base.propertyValue },
  ]));
  await measure(operation('edit-detail-fields'), async () => {
    const details = added.getByTitle('Open details', { exact: true });
    await details.focus();
    await details.press('Enter');
    const dialog = page.getByRole('dialog', { name: 'Attribute Details' });
    await field(dialog, 'Display Name').fill('Customer Code');
    await field(dialog, 'Unit').fill('identifier');
    await field(dialog, 'Description').fill('Customer business identifier');
    await choose(page, dialog.getByRole('combobox').nth(1), 'python');
    await field(dialog, 'Expression').fill('normalize_customer_code(CustomerCode)');
    const numericField = label => dialog.getByText(label, { exact: true }).locator('..').getByRole('spinbutton');
    await numericField('Length').fill('64');
    await numericField('Precision').fill('12');
    await numericField('Scale').fill('3');
    await button(dialog, 'Save').click();
  }, async () => {
    await waitFor(() => model.read(entity).attributes.find(attribute => attribute.name === 'CustomerCode')).toMatchObject({
      displayName: 'Customer Code', unit: 'identifier', description: 'Customer business identifier',
      expressionLanguage: 'python', expression: 'normalize_customer_code(CustomerCode)',
      dataType: { charLen: 64, precision: 12, scale: 3 },
    });
  });
  await measure(operation('edit-flags-history'), async () => {
    await (await findAttributeRow(rows, 'CustomerCode')).locator('.boolean-cell').nth(0).getByRole('checkbox').uncheck();
    await (await findAttributeRow(rows, 'CustomerCode')).locator('.boolean-cell').nth(1).getByRole('checkbox').check();
    await choose(page, (await findAttributeRow(rows, 'CustomerCode')).getByRole('combobox').nth(1), 'SCD2');
  }, async () => {
    await waitFor(() => model.read(entity).attributes.find(attribute => attribute.name === 'CustomerCode')).toMatchObject({
      dataType: { nullable: false }, isBusinessKey: true, history: 'SCD2',
    });
  });
  await measure(operation('bulk-edit'), async () => {
    await (await findAttributeRow(rows, 'CustomerCode')).getByTitle('Click to select or drag to reorder').click();
    await (await findAttributeRow(rows, 'PrimaryKey')).getByTitle('Select attribute').click();
    await button(page, 'Bulk Edit').click();
    const dialog = page.getByRole('dialog', { name: 'Bulk Edit Attributes' });
    await choose(page, dialog.getByRole('combobox').nth(0), 'Nullable');
    await choose(page, dialog.getByRole('combobox').nth(1), 'False');
    await button(dialog, 'Apply Changes').click();
  }, async () => {
    await waitFor(() => model.read(entity).attributes.map(attribute => attribute.dataType.nullable)).toEqual([false, false]);
    await button(page, 'Clear selection').click();
  });
  await measure(operation('reorder'), async () => {
    await (await findAttributeRow(rows, 'CustomerCode')).getByTitle('Click to select or drag to reorder')
      .dragTo(await findAttributeRow(rows, 'PrimaryKey'), { targetPosition: { x: 20, y: 3 } });
  }, async () => {
    await waitFor(names).toEqual(['CustomerCode', 'PrimaryKey']);
    expect(model.read(entity).attributes.map(attr => attr.ordinalNumber)).toEqual([1, 2]);
  });
  await measure(operation('delete'), async () => {
    const remove = (await findAttributeRow(rows, 'CustomerCode')).getByTitle('Remove attribute', { exact: true });
    await remove.click();
  }, async () => {
    await waitFor(names).toEqual(['PrimaryKey']);
    await expect(rows).toHaveCount(1);
  });
}

async function sources(page, model, report, entity, target, base) {
  const operation = name => ({ ...model.descriptor(name, entity), entityType: 'Source' });
  await button(page, 'Sources').click();
  const source = page.locator('.source-block').filter({ has: page.getByTitle('Delete source', { exact: true }) });
  const read = () => model.read(entity).sources[0];
  await measureRequired(report, operation('create-internal'), async () => {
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
  await measureRequired(report, operation('assign-internal-source-property'), async () => {
    await assignProperty(page, base.property, base.propertyValue, 'Add source property', source);
  }, () => waitFor(() => read()?.properties).toMatchObject([
    { property: base.property, value: base.propertyValue },
  ]));
  await measureRequired(report, operation('add-mapping'), () => button(source, 'Add Mapping').click(), async () => {
    await waitFor(() => read()?.mapping).toMatchObject([{ sourceName: 'CustomerId', targetName: 'PrimaryKey' }]);
  });
  await measureRequired(report, operation('assign-mapping-property'), async () => {
    await assignProperty(page, base.property, base.propertyValue, 'Add mapping property', source.locator('.entity-mapping-table').last());
  }, () => waitFor(() => read()?.mapping[0]?.properties).toMatchObject([
    { property: base.property, value: base.propertyValue },
  ]));
  await measureRequired(report, operation('edit-mapping'), () => choose(page, source.locator('.entity-mapping-table').getByRole('combobox').first(), 'Name'), async () => {
    await waitFor(() => read()?.mapping[0]?.sourceName).toBe('Name');
  });
  await measureRequired(report, operation('remove-mapping'), () => source.getByTitle('Remove mapping', { exact: true }).click(), async () => {
    await waitFor(() => read()?.mapping?.length ?? 0).toBe(0);
    await expect(source.getByTitle('Remove mapping', { exact: true })).toHaveCount(0);
  });
  await measureRequired(report, operation('delete'), async () => {
    page.once('dialog', dialog => dialog.accept());
    await source.getByTitle('Delete source', { exact: true }).click();
  }, async () => {
    await waitFor(() => model.read(entity).sources).toEqual([]);
  });
  await measureRequired(report, operation('create-external'), async () => {
    await button(page, 'Add source').click();
    await page.getByRole('menuitem', { name: 'External source', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Add External Source' });
    await choose(page, dialog.getByRole('combobox'), base.dataSource);
    await dialog.getByPlaceholder('crm_db.dbo.orders, file path, etc.').fill('fixture/customers.csv');
    await button(dialog, 'Save').click();
  }, () => waitFor(read).toMatchObject({ dataSource: base.dataSource, sourceLocation: 'fixture/customers.csv' }));
  await measureRequired(report, operation('edit-external'), async () => {
    await source.getByTitle('Open details', { exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Edit External Source' });
    await dialog.getByPlaceholder('Contract or metadata object').fill('fixture/customers.contract.yaml');
    await dialog.getByPlaceholder('Alias for display').fill('Synthetic customer extract');
    await button(dialog, 'Save').click();
  }, () => waitFor(read).toMatchObject({
    sourceAlias: 'Synthetic customer extract', metadataLocation: 'fixture/customers.contract.yaml',
  }));
  await measureRequired(report, operation('delete-external'), async () => {
    page.once('dialog', dialog => dialog.accept());
    await source.getByTitle('Delete source', { exact: true }).click();
  }, async () => {
    await waitFor(() => model.read(entity).sources).toEqual([]);
  });
}

async function relationships(page, model, report, entity, target) {
  const operation = name => ({ ...model.descriptor(name, entity), entityType: 'Relationship' });
  const relationship = page.locator('.source-block').filter({ has: page.getByTitle('Remove relationship', { exact: true }) });
  const read = () => model.read(entity).relationships[0];
  await button(page, 'Relationships').click();
  await measureRequired(report, operation('create-internal'), async () => {
    await button(page, 'Add relationship').click();
    await page.getByRole('menuitem', { name: 'Internal relationship', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Add Internal Relationship' });
    await choose(page, dialog.getByRole('combobox').nth(0), 'Core');
    await choose(page, dialog.getByRole('combobox').nth(1), target.name);
    await button(dialog, 'Add Mapping').click();
    await button(dialog, 'Save').click();
  }, async () => {
    await expect(relationship).toBeVisible();
    await waitFor(read).toMatchObject({
      targetLocation: target.id,
      attributes: [{ sourceName: 'PrimaryKey', targetName: model.read(target).attributes[0].name }],
    });
  });
  await measureRequired(report, operation('edit-mapping'), async () => {
    await relationship.getByTitle('Open details', { exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Edit Internal Relationship' });
    await choose(page, dialog.locator('.entity-mapping-table').getByRole('combobox').nth(1), 'Name');
    await button(dialog, 'Save').click();
  }, async () => {
    await waitFor(() => read()?.attributes[0]?.targetName).toBe('Name');
  });
  await measureRequired(report, operation('delete'), () => relationship.getByTitle('Remove relationship', { exact: true }).click(), async () => {
    await waitFor(() => model.read(entity).relationships).toEqual([]);
  });
  await measureRequired(report, operation('create-external'), async () => {
    await button(page, 'Add relationship').click();
    await page.getByRole('menuitem', { name: 'External relationship', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Add External Relationship' });
    await choose(page, dialog.getByRole('combobox'), 'LifecycleSource');
    await dialog.getByPlaceholder('dbo.Customer, API path, etc.').fill('fixture/customer_lookup.csv');
    await button(dialog, 'Add Mapping').click();
    await dialog.getByPlaceholder('Target column').fill('CustomerKey');
    await button(dialog, 'Save').click();
  }, () => waitFor(read).toMatchObject({
    targetLocation: 'fixture/customer_lookup.csv', dataSource: 'LifecycleSource',
    attributes: [{ sourceName: 'PrimaryKey', targetName: 'CustomerKey' }],
  }));
  await measureRequired(report, operation('edit-external'), async () => {
    await relationship.getByTitle('Open details', { exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Edit External Relationship' });
    await dialog.getByPlaceholder('Alias for display').fill('Fixture lookup');
    await button(dialog, 'Save').click();
  }, () => waitFor(() => read()?.alias).toBe('Fixture lookup'));
  await measureRequired(report, operation('delete-external'), () => relationship.getByTitle('Remove relationship', { exact: true }).click(),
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

  await measureRequired(report, operation('create'), () => button(page, 'Add Step').click(), async () => {
    await waitFor(names).toEqual(['Step1']);
  });
  await measureRequired(report, operation('update'), () => fillAndBlur(stepName, 'Normalize'), async () => {
    await waitFor(names).toEqual(['Normalize']);
  });
  await measureRequired(report, operation('create', python('Normalize')), () => choose(page, step.getByRole('combobox'), 'function'), async () => {
    await waitFor(() => fs.existsSync(file('Normalize'))).toBe(true);
    await waitFor(() => model.read(entity).transformations[0]?.function?.source).toBe('Normalize.py');
    await expect(step.getByTitle('Toggle code', { exact: true })).toBeVisible();
  });
  await measureRequired(report, operation('update-python', python('Normalize')), async () => {
    await step.getByTitle('Toggle code', { exact: true }).click();
    await fillAndBlur(step.locator('textarea'), code);
  }, async () => {
    await waitFor(() => fs.readFileSync(file('Normalize'), 'utf8')).toBe(code);
    await expect(step.locator('textarea')).toHaveValue(code);
  });
  await measureRequired(report, operation('rename', python('Normalize'), python('NormalizeRenamed')), () => fillAndBlur(stepName, 'NormalizeRenamed'), async () => {
    await waitFor(() => fs.readFileSync(file('NormalizeRenamed'), 'utf8')).toBe(code);
    await waitFor(() => model.read(entity).transformations[0]?.function?.source).toBe('NormalizeRenamed.py');
    await expect(stepName).toHaveValue('NormalizeRenamed');
    expect(fs.existsSync(file('Normalize'))).toBe(false);
  });
  await measureRequired(report, operation('create'), () => button(page, 'Add Step').click(), async () => {
    await waitFor(names).toEqual(['NormalizeRenamed', 'Step2']);
  });
  await measureRequired(report, operation('reorder'), () => steps.nth(1).getByTitle('Drag to reorder')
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

  await measureRequired(report, operation('delete', python('NormalizeRenamed')), () => steps.nth(1).getByTitle('Remove', { exact: true }).click(), async () => {
    await waitFor(names).toEqual(['Step2']);
    await waitFor(() => fs.existsSync(file('NormalizeRenamed'))).toBe(false);
  });
  await measureRequired(report, operation('delete'), () => step.getByTitle('Remove', { exact: true }).click(), async () => {
    await waitFor(names).toEqual([]);
  });
}

async function moveSelectedEntities(page, fixture, report, entities, targetFolder) {
  const destinations = entities.map(entity => ({ ...entity, folder: targetFolder }));
  const files = entities.flatMap((entity, index) => [entityFile(entity), entityFile(destinations[index])]);
  const saved = await measureRequired(report, {
    operation: 'multi-select-move', entityType: 'Model entities',
    entity: entities.map(entity => entity.name).join(', '), files,
    details: { targetFolder, count: entities.length },
  }, async () => {
    await modelNavigation(page, entities[0].name);
    const tree = page.locator('.tree--model');
    await button(tree, entities[0].name).click();
    for (const entity of entities.slice(1)) {
      await page.getByRole('textbox', { name: 'Filter model entities' }).fill(entity.name);
      await button(page.locator('.tree--model'), entity.name).click({ modifiers: ['Control'] });
    }
    await button(tree, entities.at(-1).name).click({ button: 'right' });
    await page.getByRole('menuitem', { name: /^Move to/ }).click();
    const dialog = page.getByRole('dialog', { name: 'Move entities', exact: true });
    await dialog.getByPlaceholder('No folder selected').fill(targetFolder);
    await button(dialog, 'Move').click();
  }, async () => {
    for (let index = 0; index < entities.length; index++) {
      await waitFor(() => readJson(fixturePath(fixture, entityFile(destinations[index]))).id)
        .toBe(entities[index].id);
      await waitFor(() => fs.existsSync(fixturePath(fixture, entityFile(entities[index])))).toBe(false);
    }
  });
  if (!saved) return false;
  for (const entity of entities) entity.folder = targetFolder;
  return true;
}

export async function deleteSelectedLifecycleEntities(page, fixture, report, entities) {
  const files = entities.map(entityFile);
  const retainedEntity = fixture.lifecycleArchiveEntity;
  const retainedEntityFile = retainedEntity && entityFile(retainedEntity);
  const retainedEntityBefore = retainedEntityFile
    ? readJson(fixturePath(fixture, retainedEntityFile))
    : undefined;
  const deletedEntityIds = new Set(entities.map(entity => String(entity.id)));
  const retainedEntityExpected = retainedEntityBefore ? {
    ...retainedEntityBefore,
    relationships: (retainedEntityBefore.relationships || [])
      .filter(relationship => !deletedEntityIds.has(String(relationship.targetLocation))),
  } : undefined;
  await measureRequired(report, {
    operation: 'multi-select-delete', entityType: 'Model entities',
    entity: entities.map(entity => entity.name).join(', '),
    files: retainedEntityFile ? [...files, retainedEntityFile] : files,
    details: { count: entities.length },
  }, async () => {
    await modelNavigation(page, entities[0].name);
    const tree = page.locator('.tree--model');
    await button(tree, entities[0].name).click();
    for (const entity of entities.slice(1)) {
      await page.getByRole('textbox', { name: 'Filter model entities' }).fill(entity.name);
      await button(tree, entity.name).click({ modifiers: ['Control'] });
    }
    await button(tree, entities.at(-1).name).click({ button: 'right' });
    await page.getByRole('menuitem', { name: /^Delete/ }).click();
    const dialog = page.getByRole('dialog', { name: new RegExp('Delete ' + entities.length + ' entities') });
    await button(dialog, 'Delete').click();
  }, async () => {
    for (const entity of entities) {
      await waitFor(() => fs.existsSync(fixturePath(fixture, entityFile(entity)))).toBe(false);
      await expect(button(page.locator('.tree--model'), entity.name)).toHaveCount(0);
      fixture.entities.delete(entity.name);
    }
    if (retainedEntityFile) {
      await waitFor(() => readJson(fixturePath(fixture, retainedEntityFile))).toEqual(retainedEntityExpected);
    }
  });
}

async function importLocalCsv(page, fixture, report) {
  const entity = { name: 'ImportedCustomers', folder: primary, displayName: 'ImportedCustomers' };
  const file = entityFile(entity);
  const imported = await report.measure({
    operation: 'import-local-csv', entityType: 'Model entity import', entity: entity.name,
    files: [file], details: { dataSource: 'LifecycleSource', source: 'customers.csv' },
  }, async () => {
    await modelNavigation(page);
    await page.getByTitle('Add Entity', { exact: true }).click();
    const wizard = page.getByRole('dialog', { name: 'Create Model Entity' });
    await wizard.getByRole('tab', { name: 'Import from Source' }).click();
    await choose(page, wizard.getByRole('combobox'), 'LifecycleSource');
    await button(wizard, 'Load Tables').click();
    await expect(wizard.getByRole('checkbox')).toHaveCount(1);
    await wizard.getByRole('checkbox').first().check();
    await button(wizard, 'Next').click();
    await wizard.getByPlaceholder('No folder selected').fill(primary);
    await button(wizard, 'Next').click();
    await wizard.getByRole('textbox').first().fill(entity.name);
    await button(wizard, 'Import Entities').click();
  }, async () => {
    await expect(page.getByRole('dialog', { name: 'Create Model Entity' })).toBeHidden({ timeout: 30_000 });
    await waitFor(() => readJson(fixturePath(fixture, file))).toMatchObject({
      name: entity.name,
      sources: [{ dataSource: 'LifecycleSource', sourceLocation: 'customers.csv' }],
      attributes: [{ name: 'customer_id' }, { name: 'full_name' }],
    });
    entity.id = readJson(fixturePath(fixture, file)).id;
    entity.description = readJson(fixturePath(fixture, file)).description;
    fixture.entities.set(entity.name, entity);
  });
  if (!imported) {
    const wizard = page.getByRole('dialog', { name: 'Create Model Entity' });
    if (await wizard.isVisible().catch(() => false)) await button(wizard, 'Cancel').click();
    return undefined;
  }
  return entity;
}

async function folderLifecycle(page, fixture, model, report, entity, base) {
  const folder = 'LifecycleFolder';
  const folderPath = 'Core/' + folder;
  const read = name => readJson(absoluteFolderMetadata(fixture, name)).folders[0];
  const operation = (operation, name = folder, files = [folderMetadata(name)]) => ({
    operation, entityType: 'Folder', entity: name, files,
  });
  await measureRequired(report, operation('create'), async () => {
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
  await measureRequired(report, operation('update'), () => fillAndBlur(page.getByPlaceholder('Optional description'), 'Lifecycle folder'), async () => {
    await waitFor(() => read(folder)).toMatchObject({ id, description: 'Lifecycle folder' });
  });
  await measureRequired(report, operation('assign-property'), () => assignProperty(page, base.property, base.propertyValue, 'Add folder property'), async () => {
    await waitFor(() => read(folder)?.properties).toMatchObject([
      { property: base.property, value: base.propertyValue },
    ]);
  });

  const product = page.getByText('Data Product', { exact: true }).locator('..').getByRole('combobox');
  const module = () => page.getByText('Data Module', { exact: true }).locator('..').getByRole('combobox');
  await measureRequired(report, operation('assign-product-and-module'), async () => {
    await choose(page, product, 'LifecycleProduct');
    await waitFor(() => read(folder)?.dataProduct).toBe('LifecycleProduct');
    await choose(page, module(), 'LifecycleProductModule');
  }, () => waitFor(() => read(folder)).toMatchObject({
    dataProduct: 'LifecycleProduct', dataModule: 'LifecycleProductModule',
  }));

  const child = 'Nested';
  const childFile = parent => 'Model/Core/' + parent + '/' + child + '/.properties.json';
  await measureRequired(report, operation('create-nested', child, [childFile(folder)]), async () => {
    await folderMenu(page, folder, 'New Folder...');
    const dialog = page.getByRole('dialog', { name: 'Create Folder' });
    await dialog.getByLabel('Folder name').fill(child);
    await button(dialog, 'Create').click();
  }, async () => {
    await waitFor(() => readJson(fixturePath(fixture, childFile(folder))).folders[0]?.name).toBe(child);
  });
  const childId = readJson(fixturePath(fixture, childFile(folder))).folders[0].id;

  const moved = await model.clone(entity);
  if (!moved) throw new Error('Entity clone failed; dependent folder operations were skipped.');
  await model.rename(moved, moved.name + '_renamed');
  await model.move(moved, folderPath + '/' + child);
  const checkInheritance = () => expect(page.locator('.chip--inherited').filter({ hasText: base.property }))
    .toContainText(base.propertyValue);
  await checkInheritance();
  const entityOperation = name => ({ ...model.descriptor(name, moved), entityType: 'Entity property' });
  await measureRequired(report, entityOperation('override'), () => assignProperty(page, base.property, base.propertyValue), async () => {
    await waitFor(() => model.read(moved).properties).toMatchObject([
      { property: base.property, value: base.propertyValue },
    ]);
    await expect(page.locator('.chip').filter({ hasText: base.property })).toContainText(base.propertyValue);
  });
  await measureRequired(report, entityOperation('remove-override'), async () => {
    const remove = page.getByLabel('Remove ' + base.property, { exact: true });
    await remove.focus();
    await remove.press('Enter');
  }, async () => {
    await waitFor(() => model.read(moved).properties?.length ?? 0).toBe(0);
    await checkInheritance();
  });

  const movedEntityContent = readJson(fixturePath(fixture, entityFile(moved)));
  const renamed = 'LifecycleArchive';
  const renamedEntity = { ...moved, folder: 'Core/' + renamed + '/' + child };
  await modelNavigation(page);
  if (await core.locator('.chevron--open').count() === 0) await core.locator('.chevron').click();
  await selectFolder(page, folder);
  await measureRequired(report, operation('rename', folder, [
    folderMetadata(folder), folderMetadata(renamed), childFile(folder), childFile(renamed), entityFile(moved), entityFile(renamedEntity),
  ]), () => fillAndBlur(field(page, 'Folder Name'), renamed), async () => {
    await waitFor(() => read(renamed)).toMatchObject({
      name: renamed, id, path: 'Core/' + renamed, description: 'Lifecycle folder',
      dataProduct: 'LifecycleProduct', dataModule: 'LifecycleProductModule',
      properties: [{ property: base.property, value: base.propertyValue }],
    });
    await waitFor(() => fs.existsSync(absoluteFolderMetadata(fixture, folder))).toBe(false);
    await waitFor(() => fs.existsSync(fixturePath(fixture, childFile(folder)))).toBe(false);
    await waitFor(() => fs.existsSync(fixturePath(fixture, entityFile(moved)))).toBe(false);
    const nestedMetadata = fixturePath(fixture, childFile(renamed));
    await waitFor(() => fs.existsSync(nestedMetadata)).toBe(true);
    await waitFor(() => readJson(nestedMetadata).folders[0]).toMatchObject({
      id: childId, name: child, path: 'Core/' + renamed + '/' + child,
    });
    const movedEntityFile = fixturePath(fixture, entityFile(renamedEntity));
    await waitFor(() => fs.existsSync(movedEntityFile)).toBe(true);
    await waitFor(() => readJson(movedEntityFile)).toEqual(movedEntityContent);
    await waitFor(() => model.read(renamedEntity).id).toBe(moved.id);
    await selectModel(page, moved.name);
    await checkInheritance();
  });
  moved.folder = renamedEntity.folder;
  fixture.lifecycleArchiveFolder = renamed;
  fixture.lifecycleArchiveEntity = moved;
}

export async function deleteLifecycleFolder(page, fixture, report) {
  const folder = fixture.lifecycleArchiveFolder;
  if (!folder) throw new Error('Lifecycle archive folder was not created; recursive delete cannot run.');
  const entity = fixture.lifecycleArchiveEntity;
  if (!entity) throw new Error('Lifecycle archive entity was not moved; recursive delete cannot run.');
  const core = page.locator('.tree--model').getByRole('button', { name: 'Core', exact: true });
  const folderMetadataFile = folderMetadata(folder);
  const childMetadataFile = childFolderMetadata(folder);
  const movedEntityFile = entityFile(entity);
  await modelNavigation(page);
  if (await core.locator('.chevron--open').count() === 0) await core.locator('.chevron').click();
  await measureRequired(report, {
    operation: 'delete', entityType: 'Folder', entity: folder,
    files: [folderMetadataFile, childMetadataFile, movedEntityFile],
  }, async () => {
    await folderMenu(page, folder, 'Delete Folder');
    await button(page.getByRole('dialog', { name: 'Delete folder?' }), 'Delete').click();
  }, async () => {
    await waitFor(() => fs.existsSync(absoluteFolderMetadata(fixture, folder))).toBe(false);
    await waitFor(() => fs.existsSync(fixturePath(fixture, childMetadataFile))).toBe(false);
    await waitFor(() => fs.existsSync(fixturePath(fixture, movedEntityFile))).toBe(false);
    await expect(button(page.locator('.tree--model'), path.posix.basename(folder))).toHaveCount(0);
  });
  fixture.entities.delete(entity.name);
  fixture.lifecycleArchiveFolder = undefined;
  fixture.lifecycleArchiveEntity = undefined;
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
  await measureRequired(report, descriptor('edit', [entityFile(entity), source]), async () => {
    await steps.first().getByTitle('Toggle code', { exact: true }).click();
    await fillAndBlur(steps.first().locator('textarea'), code);
  }, () => waitFor(() => fs.readFileSync(file, 'utf8')).toBe(code));

  await measureRequired(report, descriptor('remove-one-reference', [entityFile(entity)]), () => steps.first().getByTitle('Remove', { exact: true }).click(), async () => {
    await waitFor(() => model.read(entity).transformations.map(entry => entry.name)).toEqual(['Shared2']);
    expect(fs.readFileSync(file, 'utf8')).toBe(code);
    await steps.first().getByTitle('Toggle code', { exact: true }).click();
    await expect(steps.first().locator('textarea')).toHaveValue(code);
  });
  await measureRequired(report, descriptor('remove-last-local-reference', [entityFile(entity)]), () => steps.first().getByTitle('Remove', { exact: true }).click(), async () => {
    await waitFor(() => model.read(entity).transformations).toEqual([]);
    expect(fs.readFileSync(file, 'utf8')).toBe(code);
  });

  const peer = fixture.entities.get('OrderItem');
  await selectModel(page, peer.name);
  await button(page, 'Transformations').click();
  await steps.first().getByTitle('Toggle code', { exact: true }).click();
  await expect(steps.first().locator('textarea')).toHaveValue(code);
  await measureRequired(report, {
    ...model.descriptor('remove-last-reference', peer, [entityFile(peer), source]), entityType: 'Shared Function',
  }, () => steps.first().getByTitle('Remove', { exact: true }).click(), async () => {
    await waitFor(() => model.read(peer).transformations).toEqual([]);
    await waitFor(() => fs.existsSync(file)).toBe(false);
  });
}

export async function modelLifecycle(page, fixture, model, report) {
  const customer = fixture.entities.get('Customer');
  const base = fixture.lifecycleBase;
  let entity;
  let related;
  try {
    entity = await model.create('LifecycleEntity', primary);
    if (entity) {
      await model.update(entity, 'Lifecycle description', 'Lifecycle display name');
      await model.rename(entity, 'LifecycleRenamed');
      related = await model.create('LifecycleRelatedEntity', primary);
      if (related) {
        await model.update(related, 'Related lifecycle entity', 'Related lifecycle entity');
        await selectModel(page, related.name);
        await button(page, 'Attributes').click();
          const rows = attributeRows(page);
          await measureRequired(report, {
            ...model.descriptor('create-related-attribute', related), entityType: 'Attribute',
          }, async () => {
            await button(page, 'Add Attribute').click();
            const added = rows.last();
            await fillAndBlur(added.locator('input').first(), 'Name');
            await choose(page, added.getByRole('combobox').first(), 'text');
          }, async () => {
            await waitFor(() => model.read(related).attributes.map(attribute => attribute.name))
              .toEqual(['PrimaryKey', 'Name']);
            await waitFor(() => readJson(fixturePath(fixture, entityFile(related))).attributes.map(attribute => attribute.name))
              .toEqual(['PrimaryKey', 'Name']);
          });
      }
    }
  } catch (error) {
    report.recordFailure('Model entity create, update or rename: ' + error.message);
  }
  fixture.lifecycleEntities = [entity, related].filter(Boolean);
  try {
    const imported = await importLocalCsv(page, fixture, report);
    if (imported) fixture.lifecycleEntities.push({ name: 'ImportedCustomers', folder: primary,
      id: readJson(fixturePath(fixture, entityFile({ name: 'ImportedCustomers', folder: primary }))).id });
  } catch (error) {
    report.recordFailure('Local CSV Import Wizard: ' + error.message);
  }
  if (entity && related) {
    const moved = await moveSelectedEntities(page, fixture, report, [entity, related], archive);
    if (moved) await moveSelectedEntities(page, fixture, report, [entity, related], primary);
  }
  if (entity) {
    for (const [label, action] of [
      ['attributes', () => attributes(page, model, report, entity, base)],
      ['sources', () => sources(page, model, report, entity, customer, base)],
      ['relationships', () => relationships(page, model, report, entity, related || customer)],
      ['transformations', () => transformations(page, fixture, model, report, entity)],
      ['folder lifecycle', () => folderLifecycle(page, fixture, model, report, entity, base)],
    ]) {
      try {
        await action();
      } catch (error) {
        report.recordFailure('Model lifecycle ' + label + ': ' + error.message);
        try {
          await dismissBlockingDialogs(page);
        } catch (dismissError) {
          report.recordFailure('Could not close the editor after model lifecycle ' + label + ': ' + dismissError.message);
        }
      }
    }
  }
  try {
    await sharedFunction(page, fixture, model, report, customer);
  } catch (error) {
    report.recordFailure('Shared Function lifecycle: ' + error.message);
  }
}
