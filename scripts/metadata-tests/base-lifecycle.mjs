import fs from 'node:fs';
import path from 'node:path';
import { expect } from '@playwright/test';
import { archive, entityFile, fixturePath, primary, readJson } from './fixture.mjs';
import {
  assignProperty, attributeRows, button, choose, field, fillAndBlur, findAttributeRow,
  measureRequired, selectModel, waitFor,
} from './ui.mjs';

const collections = [
  ['Data Types', 'dataTypes', 'DataType1'],
  ['Attribute Types', 'attributeTypes', 'AttributeType1'],
  ['Data Source Types', 'dataSourceTypes', 'DataSourceType1'],
  ['Properties', 'properties', 'Property1'],
  ['Property Values', 'propertyValues', 'Value1'],
  ['Data Sources', 'dataSources', 'DataSource1'],
  ['Zones', 'zones', 'Zone1'],
  ['Data Products', 'dataProducts', 'DataProduct1'],
];

const fileFor = label => 'Base/' + label.replaceAll(' ', '') + '.json';

async function openBase(page, label) {
  await page.getByRole('tab', { name: 'Base', exact: true }).click();
  await page.getByRole('textbox', { name: 'Filter base entities' }).fill('');
  await button(page.locator('.sidebar__scrollable'), label).click();
  await expect(page.locator('.base-list:not(.data-modules-list)')).toBeVisible();
}

function row(page, label) {
  return page.getByRole('table', { name: 'Base items', exact: true }).getByTitle(label, { exact: true });
}

async function mappingLifecycle(page, report, editor, descriptor, item, name, key) {
  const targets = key === 'dataTypes';
  const card = editor.locator('.dm8-framed-card').filter({ hasText: targets ? 'Target Mappings' : 'Data Type Mapping' });
  const added = card.locator('.table-row').last();
  const expected = () => targets
    ? Object.values(item(name)?.targets || {})
    : item(name)?.dataTypeMapping?.find(entry => entry.sourceType === 'fixture_text')?.targetType;
  if (targets) {
    await measureRequired(report, descriptor('edit-flags', name), async () => {
      for (const label of ['Has Character Length', 'Has Precision', 'Has Scale']) {
        const checkbox = editor.getByRole('checkbox', { name: label, exact: true });
        if (!(await checkbox.isChecked())) await checkbox.check();
      }
    }, () => waitFor(() => item(name)).toMatchObject({
      hasCharLen: true, hasPrecision: true, hasScale: true,
    }));
  }
  if (targets) {
    await measureRequired(report, descriptor('edit-mapping', name), () => fillAndBlur(added.getByRole('textbox').first(), 'varchar'),
      () => waitFor(expected).toContain('varchar'));
    await measureRequired(report, descriptor('edit-mapping', name), () => fillAndBlur(added.getByRole('textbox').first(), 'nvarchar'),
      () => waitFor(expected).toContain('nvarchar'));
  } else {
    await measureRequired(report, descriptor('add-mapping', name), async () => {
      await button(card, 'Add Mapping').click();
      await added.getByRole('textbox').first().fill('fixture_text');
      await choose(page, added.getByRole('combobox'), 'text');
    }, () => waitFor(expected).toBe('text'));
    await measureRequired(report, descriptor('edit-mapping', name), () => choose(page, added.getByRole('combobox'), 'int'),
      () => waitFor(expected).toBe('int'));
    await measureRequired(report, descriptor('remove-mapping', name), () => added.getByTitle('Remove', { exact: true }).click(),
      () => waitFor(expected).toBeUndefined());
  }
}

async function scopeLifecycle(page, report, editor, descriptor, item, name) {
  const card = editor.locator('.dm8-framed-card').filter({ hasText: 'Scopes' });
  await measureRequired(report, descriptor('add-scope', name), async () => {
    await button(card, 'Add Scope').click();
    await choose(page, card.getByRole('combobox'), 'entity');
  }, () => waitFor(() => item(name)?.scopes?.[0]?.type).toBe('entity'));
  await measureRequired(report, descriptor('edit-scope', name), () => choose(page, card.getByRole('combobox'), 'folder'),
    () => waitFor(() => item(name)?.scopes?.[0]?.type).toBe('folder'));
  await measureRequired(report, descriptor('remove-scope', name), () => card.getByTitle('Remove', { exact: true }).click(),
    () => waitFor(() => item(name)?.scopes?.length ?? 0).toBe(0));
  await measureRequired(report, descriptor('configure-supported-scopes', name), async () => {
    const scopes = ['entity', 'folder', 'propertyValues', 'dataSource', 'dataProduct', 'dataModule', 'zone'];
    for (const [index, scope] of scopes.entries()) {
      await button(card, 'Add Scope').click();
      await choose(page, card.getByRole('combobox').nth(index), scope);
    }
  }, () => waitFor(() => item(name)?.scopes?.map(scope => scope.type))
    .toEqual(['entity', 'folder', 'propertyValues', 'dataSource', 'dataProduct', 'dataModule', 'zone']));
}

async function refactorPopulatedZone(page, fixture, report, editor) {
  await openBase(page, 'Zones');
  await row(page, 'Core').click();
  const baseFile = fileFor('Zones');
  const json = file => readJson(fixturePath(fixture, file));
  const readZone = () => json(baseFile).zones[0];
  await measureRequired(report, {
    operation: 'assign-and-remove-property', entityType: 'Zones', entity: 'Core', files: [baseFile],
  }, async () => {
    await assignProperty(page, 'Tier', 'Standard', 'Add property', editor);
    await waitFor(() => readZone().properties).toMatchObject([{ property: 'Tier', value: 'Standard' }]);
    await editor.getByLabel('Remove Tier', { exact: true }).click();
  }, () => waitFor(() => readZone().properties?.length ?? 0).toBe(0));
  await measureRequired(report, {
    operation: 'rename-referenced', entityType: 'Zones', entity: 'Core', files: [baseFile],
  }, () => fillAndBlur(field(editor, 'Name *'), 'LifecycleZone'), async () => {
    await waitFor(readZone).toMatchObject({ name: 'LifecycleZone', localFolderName: 'Core' });
    await expect(field(editor, 'Name *')).toHaveValue('LifecycleZone');
  });

  for (const [from, to] of [['Core', 'LifecycleCore'], ['LifecycleCore', 'Core']]) {
    const rebase = folder => to + folder.slice(from.length);
    const entities = [...fixture.entities.values()];
    const folders = [...fixture.folderIds.entries()];
    const fromFiles = [
      ...entities.map(entityFile),
      ...folders.map(([folder]) => 'Model/' + folder + '/.properties.json'),
      'Model/' + from + '/.properties.json',
      'Model/' + from + '/Primary/shared.py',
    ];
    const toFiles = fromFiles.map(file => file.replace('Model/' + from + '/', 'Model/' + to + '/'));
    await measureRequired(report, {
      operation: 'move-populated-zone', entityType: 'Zones', entity: 'LifecycleZone',
      details: { from, to }, files: [baseFile, ...fromFiles, ...toFiles],
    }, () => fillAndBlur(field(editor, 'Local Folder Name'), to), async () => {
      await waitFor(() => readZone().localFolderName).toBe(to);
      await waitFor(() => toFiles.every(file => fs.existsSync(fixturePath(fixture, file)))).toBe(true);
      await waitFor(() => fromFiles.every(file => !fs.existsSync(fixturePath(fixture, file)))).toBe(true);
      for (const entity of entities) {
        expect(json(entityFile({ ...entity, folder: rebase(entity.folder) })).id).toBe(entity.id);
        entity.folder = rebase(entity.folder);
      }
      fixture.folderIds.clear();
      for (const [folder, id] of folders) {
        const updated = rebase(folder);
        expect(json('Model/' + updated + '/.properties.json').folders[0]?.id).toBe(id);
        fixture.folderIds.set(updated, id);
      }
    });
  }
}

export async function baseLifecycle(page, fixture, report) {
  const editor = page.locator('.base-editor');
  fixture.lifecycleBase = {};
  fixture.lifecycleBase.dataModule = 'Module1';
  const retainedBaseEntities = new Map([
    ['dataTypes', ['dataType', 'LifecycleDataTypes']],
    ['attributeTypes', ['attributeType', 'LifecycleAttributeTypes']],
    ['dataSources', ['dataSource', 'LifecycleDataSources']],
    ['properties', ['property', 'LifecycleProperties']],
    ['propertyValues', ['propertyValue', 'LifecyclePropertyValues']],
    ['dataProducts', ['dataProduct', 'LifecycleDataProducts']],
  ]);
  fixture.lifecycleBaseItems = [];
  for (const [label, key, initial] of collections) {
    await openBase(page, label);
    const file = fileFor(label);
    const item = name => readJson(fixturePath(fixture, file))[key].find(entry => entry.name === name);
    const descriptor = (operation, name, extraFiles = []) => ({ operation, entityType: label, entity: name, files: [file, ...extraFiles] });
    const display = 'Lifecycle ' + label;
    const renamed = 'Lifecycle' + label.replaceAll(' ', '');

    await measureRequired(report, descriptor('create', initial), () => button(page.locator('.base-list__header'), 'Add').click(), async () => {
      await waitFor(() => item(initial)?.name, file).toBe(initial);
      await expect(row(page, initial)).toBeVisible();
    });
    const nameField = field(editor, key === 'propertyValues' ? 'Value Name *' : 'Name *');
    const displayField = field(editor, ['attributeTypes', 'zones', 'properties'].includes(key) ? 'Display Name *' : 'Display Name');

    await measureRequired(report, descriptor('update', initial), async () => {
      await row(page, initial).click();
      await fillAndBlur(displayField, display);
    }, async () => {
      await waitFor(() => item(initial)?.displayName, file).toBe(display);
      await expect(row(page, display)).toBeVisible();
    });
    await measureRequired(report, descriptor('rename', initial), () => fillAndBlur(nameField, renamed), async () => {
      await waitFor(() => item(renamed)?.name, file).toBe(renamed);
      await waitFor(() => item(initial)?.name, file).toBeUndefined();
      await expect(nameField).toHaveValue(renamed);
    });

    if (['dataTypes', 'dataSourceTypes'].includes(key)) {
      await mappingLifecycle(page, report, editor, descriptor, item, renamed, key);
    }
    if (key === 'dataSourceTypes') {
      await measureRequired(report, descriptor('link-local-csv-connector', renamed), async () => {
        await row(page, display).click();
        await button(editor, 'Link Connector').click();
        const dialog = page.getByRole('dialog', { name: 'Link Connector' });
        const connector = dialog.locator('.codex-popup-section').filter({ hasText: 'builtin:CsvFile' });
        await button(connector, 'Link').click();
      }, async () => {
        await waitFor(() => item(renamed)?.pluginId, file).toBe('builtin:CsvFile');
        await expect(editor.getByText('Local CSV File (builtin)', { exact: true })).toBeVisible();
      });
    }
    if (key === 'dataSources') {
      await measureRequired(report, descriptor('assign-property', renamed), async () => {
        await row(page, display).click();
        await assignProperty(page, 'LifecycleProperties', 'LifecyclePropertyValues', 'Add property', editor);
      }, () => waitFor(() => item(renamed)?.properties, file).toMatchObject([
        { property: 'LifecycleProperties', value: 'LifecyclePropertyValues' },
      ]));
    }
    if (key === 'attributeTypes') {
      await measureRequired(report, descriptor('edit-configuration', renamed), async () => {
        await row(page, display).click();
        await choose(page, editor.getByRole('combobox').nth(0), 'text');
        await choose(page, editor.getByRole('combobox').nth(1), 'Physical');
        await editor.getByText('Default Length', { exact: true }).locator('..').locator('input[type="number"]').fill('64');
        await editor.getByText('Default Precision', { exact: true }).locator('..').locator('input[type="number"]').fill('12');
        await editor.getByText('Default Scale', { exact: true }).locator('..').locator('input[type="number"]').fill('3');
        await editor.getByRole('checkbox', { name: 'Can Be in Relation' }).check();
        await editor.getByRole('checkbox', { name: 'Is Default Property' }).check();
      }, () => waitFor(() => item(renamed)).toMatchObject({
        defaultType: 'text', hasUnit: 'Physical', defaultLength: 64,
        defaultPrecision: 12, defaultScale: 3, canBeInRelation: true, isDefaultProperty: true,
      }));
    }
    if (key === 'properties') await scopeLifecycle(page, report, editor, descriptor, item, renamed);

    if (key === 'dataProducts') {
      const modules = page.getByRole('table', { name: 'Data modules', exact: true });
      const moduleEditor = editor.locator('.data-modules-grid').locator('.form-grid');
      const module = name => item(renamed)?.dataModules.find(entry => entry.name === name);
      const change = (operation, name) => ({ operation, entityType: 'Data Modules', entity: name, files: [file] });
      await measureRequired(report, change('create', 'Module2'), () => button(editor, 'Add Module').click(), async () => {
        await waitFor(() => module('Module2')?.name, file).toBe('Module2');
        await expect(modules.getByTitle('Module2', { exact: true })).toBeVisible();
      });
      await measureRequired(report, change('update', 'Module2'), () => fillAndBlur(field(moduleEditor, 'Display Name'), 'Lifecycle module'), async () => {
        await waitFor(() => module('Module2')?.displayName, file).toBe('Lifecycle module');
      });
      await measureRequired(report, change('rename', 'Module2'), () => fillAndBlur(field(moduleEditor, 'Name *'), 'LifecycleModule'), async () => {
        await waitFor(() => module('LifecycleModule')?.name, file).toBe('LifecycleModule');
        await expect(modules.getByTitle('LifecycleModule', { exact: true })).toBeVisible();
      });
      await measureRequired(report, change('assign-property', 'LifecycleModule'), async () => {
        await assignProperty(page, 'LifecycleProperties', 'LifecyclePropertyValues', 'Add property', editor.locator('.data-modules-detail .item-header'));
      }, () => waitFor(() => module('LifecycleModule')?.properties, file).toMatchObject([
        { property: 'LifecycleProperties', value: 'LifecyclePropertyValues' },
      ]));
      await measureRequired(report, change('delete', 'LifecycleModule'), () => modules.getByLabel('Delete LifecycleModule', { exact: true }).click({ force: true }), async () => {
        await waitFor(() => item(renamed)?.dataModules.map(entry => entry.name), file).toEqual(['Module1']);
      });
      await measureRequired(report, change('assign-property', renamed), async () => {
        await row(page, display).click();
        await assignProperty(page, 'LifecycleProperties', 'LifecyclePropertyValues', 'Add property', editor.locator('.item-header').first());
      }, () => waitFor(() => item(renamed)?.properties, file).toMatchObject([
        { property: 'LifecycleProperties', value: 'LifecyclePropertyValues' },
      ]));
    }

    if (key === 'propertyValues') {
      await measureRequired(report, descriptor('assign-property', renamed), async () => {
        await row(page, display).click();
        await choose(page, editor.getByRole('combobox'), 'LifecycleProperties');
      }, () => waitFor(() => item(renamed)?.property, file).toBe('LifecycleProperties'));
      await measureRequired(report, descriptor('assign-sub-property', renamed), async () => {
        await assignProperty(page, 'Tier', 'Silver', 'Add sub property', editor);
      }, () => waitFor(() => item(renamed)?.properties, file).toMatchObject([
        { property: 'Tier', value: 'Silver' },
      ]));
      const attributes = editor.locator('.dm8-framed-card').filter({ hasText: 'Attributes' });
      await measureRequired(report, descriptor('add-value-attribute', renamed), () => button(attributes, 'Add Attribute').click(), async () => {
        await waitFor(() => item(renamed)?.attr_1, file).toBe('');
      });
      await measureRequired(report, descriptor('edit-value-attribute', renamed), () => fillAndBlur(attributes.getByRole('textbox').nth(1), 'fixture'), async () => {
        await waitFor(() => item(renamed)?.attr_1, file).toBe('fixture');
      });
      await measureRequired(report, descriptor('remove-value-attribute', renamed), () => attributes.getByTitle('Remove', { exact: true }).click({ force: true }), async () => {
        await waitFor(() => item(renamed)?.attr_1, file).toBeUndefined();
        await expect(attributes.getByRole('textbox')).toHaveCount(0);
      });
    }

    const retained = retainedBaseEntities.get(key);
    if (retained) {
      fixture.lifecycleBase[retained[0]] = renamed;
      fixture.lifecycleBaseItems.push({ label, name: renamed, display });
    } else {
      await measureRequired(report, descriptor('delete', renamed), async () => {
        await row(page, display).hover();
        await page.getByLabel('Delete ' + display, { exact: true }).click({ force: true });
      }, async () => {
        await waitFor(() => item(renamed)?.name, file).toBeUndefined();
        await expect(row(page, display)).toHaveCount(0);
      });
    }
  }

  await openBase(page, 'Attribute Types');
  await row(page, 'Identifier').click();
  const affected = [...fixture.entities.values()].map(entityFile);
  await measureRequired(report, {
    operation: 'rename-referenced', entityType: 'Attribute Types', entity: 'ID',
    files: [fileFor('Attribute Types'), ...affected],
  }, () => fillAndBlur(field(editor, 'Name *'), 'LifecycleIdentifier'), async () => {
    await waitFor(() => affected.every(file => readJson(fixturePath(fixture, file)).attributes
      .every(attr => attr.attributeType === 'LifecycleIdentifier')), 'Refactor all referencing attributes').toBe(true);
    await expect(field(editor, 'Name *')).toHaveValue('LifecycleIdentifier');
  });

  await openBase(page, 'Data Source Types');
  await row(page, 'FixtureSourceType').click();
  await measureRequired(report, {
    operation: 'rename-referenced', entityType: 'Data Source Types', entity: 'FixtureSourceType',
    files: [fileFor('Data Source Types'), fileFor('Data Sources')],
  }, () => fillAndBlur(field(editor, 'Name *'), 'LifecycleSourceType'), async () => {
    await waitFor(() => readJson(fixturePath(fixture, fileFor('Data Sources'))).dataSources[0]?.type).toBe('LifecycleSourceType');
    await expect(field(editor, 'Name *')).toHaveValue('LifecycleSourceType');
  });

  await openBase(page, 'Data Types');
  await row(page, 'Legacy Integer').click();
  const typed = entityFile(fixture.entities.get('Product'));
  await measureRequired(report, {
    operation: 'rename-referenced', entityType: 'Data Types', entity: 'LegacyInteger',
    files: [fileFor('Data Types'), typed],
  }, () => fillAndBlur(field(editor, 'Name *'), 'LifecycleInteger'), async () => {
    await waitFor(() => readJson(fixturePath(fixture, typed)).attributes[0]?.dataType)
      .toMatchObject({ type: 'LifecycleInteger', nullable: false });
    await expect(field(editor, 'Name *')).toHaveValue('LifecycleInteger');
  });

  const referenceFile = entityFile(fixture.entities.get('Order'));
  await openBase(page, 'Properties');
  await row(page, 'Tier').click();
  for (const [oldName, newName] of [['Tier', 'Classification'], ['Classification', 'Tier']]) {
    await measureRequired(report, {
      operation: 'rename-referenced', entityType: 'Properties', entity: oldName,
      files: [fileFor('Properties'), fileFor('Property Values'), referenceFile],
    }, () => fillAndBlur(field(editor, 'Name *'), newName), async () => {
      await waitFor(() => readJson(fixturePath(fixture, referenceFile)).properties)
        .toMatchObject([{ property: newName, value: 'Silver' }]);
      const values = readJson(fixturePath(fixture, fileFor('Property Values'))).propertyValues;
      expect(values.filter(value => value.property === newName).map(value => value.name)).toEqual(['Silver', 'Gold']);
      expect(values.filter(value => value.property === 'LifecycleProperties').map(value => value.name))
        .toEqual(['LifecyclePropertyValues']);
      expect(values.some(value => value.property === oldName)).toBe(false);
    });
  }

  await openBase(page, 'Property Values');
  await row(page, 'Silver').click();
  await measureRequired(report, {
    operation: 'rename-referenced', entityType: 'Property Values', entity: 'Silver',
    files: [fileFor('Property Values'), referenceFile],
  }, () => fillAndBlur(field(editor, 'Value Name *'), 'Standard'), async () => {
    await waitFor(() => readJson(fixturePath(fixture, referenceFile)).properties)
      .toMatchObject([{ property: 'Tier', value: 'Standard' }]);
    await expect(field(editor, 'Value Name *')).toHaveValue('Standard');
  });

  await openBase(page, 'Data Products');
  await row(page, 'Sales').click();
  const folders = [primary, archive].map(folder => 'Model/' + folder + '/.properties.json');
  for (const [label, entityType, previous, next, reference] of [
    ['Name *', 'Data Products', 'Sales', 'LifecycleProduct', 'dataProduct'],
    ['Name *', 'Data Modules', 'SalesModule', 'LifecycleProductModule', 'dataModule'],
  ]) {
    const module = entityType === 'Data Modules';
    if (module) await page.getByRole('table', { name: 'Data modules' }).getByTitle(previous, { exact: true }).click();
    const scope = module ? editor.locator('.data-modules-grid .form-grid') : editor;
    await measureRequired(report, {
      operation: 'rename-referenced', entityType, entity: previous,
      files: [fileFor('Data Products'), ...folders],
    }, () => fillAndBlur(field(scope, label), next), async () => {
      await waitFor(() => folders.map(file => readJson(fixturePath(fixture, file)).folders[0]?.[reference]))
        .toEqual([next, next]);
      await expect(field(scope, label)).toHaveValue(next);
    });
  }

  await openBase(page, 'Attribute Types');
  await row(page, 'Identifier').click();
  await measureRequired(report, {
    operation: 'change-reference', entityType: 'Attribute Types', entity: 'LifecycleIdentifier',
    files: [fileFor('Attribute Types')],
  }, () => choose(page, editor.getByRole('combobox').first(), 'text'), async () => {
    await waitFor(() => readJson(fixturePath(fixture, fileFor('Attribute Types'))).attributeTypes[0]?.defaultType).toBe('text');
  });

  const customer = fixture.entities.get('Customer');
  const customerFile = entityFile(customer);
  const renamedDataSource = 'LifecycleSource';
  await openBase(page, 'Data Sources');
  await row(page, 'FixtureSource').click();
  await measureRequired(report, {
    operation: 'rename-referenced', entityType: 'Data Sources', entity: 'FixtureSource',
    files: [fileFor('Data Sources'), customerFile],
  }, () => fillAndBlur(field(editor, 'Name *'), renamedDataSource), async () => {
    await waitFor(() => readJson(fixturePath(fixture, fileFor('Data Sources'))).dataSources
      .find(source => source.name === renamedDataSource)?.name).toBe(renamedDataSource);
    await waitFor(() => readJson(fixturePath(fixture, customerFile)).sources[0]?.dataSource).toBe(renamedDataSource);
  });

  await selectModel(page, customer.name);
  await button(page, 'Attributes').click();
  const customerAttributes = attributeRows(page);
  const customerId = await findAttributeRow(customerAttributes, 'CustomerId');
  await customerId.getByTitle('Open details', { exact: true }).click();
  const details = page.getByRole('dialog', { name: 'Attribute Details' });
  const attributeType = details.getByText('Attribute Type', { exact: true }).locator('..').getByRole('combobox');
  await expect(attributeType).toHaveText('Identifier');
  await button(details, 'Cancel').click();
  await button(page, 'Overview').click();
  const description = page.getByPlaceholder('Describe this entity', { exact: true });
  const updatedDescription = 'Edited after base reference renames';
  await measureRequired(report, {
    operation: 'edit-after-base-rename', entityType: 'Model entity', entity: customer.name,
    files: [customerFile],
  }, () => fillAndBlur(description, updatedDescription), async () => {
    await waitFor(() => readJson(fixturePath(fixture, customerFile))).toMatchObject({
      description: updatedDescription,
      sources: [{ dataSource: renamedDataSource, sourceLocation: 'customers.csv' }],
      attributes: expect.arrayContaining([expect.objectContaining({ attributeType: 'LifecycleIdentifier' })]),
    });
    customer.description = updatedDescription;
  });

  await refactorPopulatedZone(page, fixture, report, editor);
}

export async function deleteLifecycleBaseItems(page, fixture, report) {
  const editor = page.locator('.base-editor');
  const deleteOrder = ['Data Products', 'Data Sources', 'Property Values', 'Properties', 'Attribute Types', 'Data Types'];
  const retained = new Map(fixture.lifecycleBaseItems.map(item => [item.label, item]));
  for (const label of deleteOrder) {
    const expected = retained.get(label);
    if (!expected) continue;
    const { name, display } = expected;
    if (!name) continue;
    await openBase(page, label);
    const file = fileFor(label);
    if (label === 'Property Values' && (!fixture.lifecycleArchiveFolder || !fixture.lifecycleArchiveEntity)) {
      throw new Error('Property Value deletion requires the completed nested folder lifecycle.');
    }
    const propertyReferenceFiles = label === 'Property Values' ? [
      'Model/Core/' + fixture.lifecycleArchiveFolder + '/.properties.json',
      entityFile(fixture.lifecycleArchiveEntity),
    ] : [];
    if (label === 'Property Values') {
      for (const referenceFile of propertyReferenceFiles) {
        expect(fs.existsSync(fixturePath(fixture, referenceFile)), 'Expected live property reference file: ' + referenceFile).toBe(true);
      }
    }
    const key = label.replaceAll(' ', '').replace(/^./, char => char.toLowerCase());
    const item = () => readJson(fixturePath(fixture, file))[key]?.find(entry => entry.name === name);
    const saved = await measureRequired(report, {
      operation: 'delete-after-generation-and-reload', entityType: label, entity: name,
      files: [file, ...propertyReferenceFiles, ...(label === 'Properties' ? [fileFor('Property Values')] : [])],
    }, async () => {
      await row(page, display).hover();
      await page.getByLabel('Delete ' + display, { exact: true }).click();
    }, async () => {
      await waitFor(() => item()?.name, file).toBeUndefined();
      if (label === 'Properties') {
        const values = readJson(fixturePath(fixture, fileFor('Property Values'))).propertyValues;
        expect(values.filter(value => value.property === name)).toEqual([]);
        expect(values.map(value => [value.property, value.name])).toEqual([['Tier', 'Standard'], ['Tier', 'Gold']]);
      }
      if (label === 'Property Values') {
        const folderPath = fixturePath(fixture, propertyReferenceFiles[0]);
        const entityPath = fixturePath(fixture, propertyReferenceFiles[1]);
        expect(fs.existsSync(folderPath), 'Renamed folder metadata must still exist').toBe(true);
        expect(fs.existsSync(entityPath), 'Renamed model entity must still exist').toBe(true);
        const folderProperties = readJson(folderPath).folders[0].properties ?? [];
        const entityProperties = readJson(entityPath).properties ?? [];
        expect([...folderProperties, ...entityProperties].filter(reference =>
          reference.property === 'LifecycleProperties' && reference.value === name,
        )).toEqual([]);
      }
      await expect(row(page, display)).toHaveCount(0);
    });
    if (!saved) return false;
  }
  await openBase(page, 'Data Products');
  return true;
}
