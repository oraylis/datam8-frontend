import fs from 'node:fs';
import path from 'node:path';
import { expect } from '@playwright/test';
import { archive, entityFile, primary, readJson } from './fixture.mjs';
import { button, choose, field, fillAndBlur, waitFor } from './ui.mjs';

const collections = [
  ['Data Types', 'dataTypes', 'DataType1'],
  ['Attribute Types', 'attributeTypes', 'AttributeType1'],
  ['Data Source Types', 'dataSourceTypes', 'DataSourceType1'],
  ['Data Sources', 'dataSources', 'DataSource1'],
  ['Properties', 'properties', 'Property1'],
  ['Property Values', 'propertyValues', 'Value1'],
  ['Zones', 'zones', 'Zone1'],
  ['Data Products', 'dataProducts', 'DataProduct1'],
];

const fileFor = label => 'Base/' + label.replaceAll(' ', '') + '.json';

async function openBase(page, label) {
  await page.getByRole('tab', { name: 'Base', exact: true }).click();
  await page.getByRole('textbox', { name: 'Filter base entities' }).fill('');
  await button(page.locator('.sidebar__scrollable'), label).click();
  await expect(page.locator('.base-list')).toBeVisible();
}

function row(page, label) {
  return page.getByRole('table', { name: 'Base items', exact: true }).getByTitle(label, { exact: true });
}

async function mappingLifecycle(page, report, editor, descriptor, item, name, key) {
  const targets = key === 'dataTypes';
  const card = editor.locator('.dm8-framed-card').filter({ hasText: targets ? 'Target Mappings' : 'Data Type Mapping' });
  const added = card.locator('.table-row').last();
  const expected = () => targets
    ? item(name)?.targets?.secondary
    : item(name)?.dataTypeMapping?.find(entry => entry.sourceType === 'fixture_text')?.targetType;
  await report.measure(descriptor('add-mapping', name), async () => {
    await button(card, 'Add Mapping').click();
    await added.getByRole('textbox').first().fill(targets ? 'varchar' : 'fixture_text');
    if (targets) {
      await added.getByRole('textbox').first().press('Tab');
    } else {
      await choose(page, added.getByRole('combobox'), 'text');
    }
  }, () => waitFor(expected).toBe(targets ? 'varchar' : 'text'));
  await report.measure(descriptor('edit-mapping', name), async () => {
    if (targets) {
      await fillAndBlur(added.getByRole('textbox').first(), 'nvarchar');
    } else {
      await choose(page, added.getByRole('combobox'), 'int');
    }
  }, () => waitFor(expected).toBe(targets ? 'nvarchar' : 'int'));
  await report.measure(descriptor('remove-mapping', name), () => added.getByTitle(targets ? 'Remove mapping' : 'Remove', { exact: true }).click(),
    () => waitFor(expected).toBeUndefined());
}

async function scopeLifecycle(page, report, editor, descriptor, item, name) {
  const card = editor.locator('.dm8-framed-card').filter({ hasText: 'Scopes' });
  await report.measure(descriptor('add-scope', name), async () => {
    await button(card, 'Add Scope').click();
    await choose(page, card.getByRole('combobox'), 'entity');
  }, () => waitFor(() => item(name)?.scopes?.[0]?.type).toBe('entity'));
  await report.measure(descriptor('edit-scope', name), () => choose(page, card.getByRole('combobox'), 'folder'),
    () => waitFor(() => item(name)?.scopes?.[0]?.type).toBe('folder'));
  await report.measure(descriptor('remove-scope', name), () => card.getByTitle('Remove', { exact: true }).click(),
    () => waitFor(() => item(name)?.scopes?.length ?? 0).toBe(0));
}

async function refactorPopulatedZone(page, fixture, report, editor) {
  await openBase(page, 'Zones');
  await row(page, 'Core').click();
  const baseFile = fileFor('Zones');
  const json = file => readJson(path.join(fixture.root, file));
  const readZone = () => json(baseFile).zones[0];
  await report.measure({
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
      'Model/' + from + '/Primary/shared.py',
    ];
    const toFiles = fromFiles.map(file => file.replace('Model/' + from + '/', 'Model/' + to + '/'));
    await report.measure({
      operation: 'move-populated-zone', entityType: 'Zones', entity: 'LifecycleZone',
      details: { from, to }, files: [baseFile, ...fromFiles, ...toFiles],
    }, () => fillAndBlur(field(editor, 'Local Folder Name'), to), async () => {
      await waitFor(() => readZone().localFolderName).toBe(to);
      await waitFor(() => toFiles.every(file => fs.existsSync(path.join(fixture.root, file)))).toBe(true);
      await waitFor(() => fromFiles.every(file => !fs.existsSync(path.join(fixture.root, file)))).toBe(true);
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
  for (const [label, key, initial] of collections) {
    await openBase(page, label);
    const file = fileFor(label);
    const item = name => readJson(path.join(fixture.root, file))[key].find(entry => entry.name === name);
    const descriptor = (operation, name, extraFiles = []) => ({ operation, entityType: label, entity: name, files: [file, ...extraFiles] });
    const display = 'Lifecycle ' + label;
    const renamed = 'Lifecycle' + label.replaceAll(' ', '');

    await report.measure(descriptor('create', initial), () => button(page.locator('.base-list__header'), 'Add').click(), async () => {
      await waitFor(() => item(initial)?.name, file).toBe(initial);
      await expect(row(page, initial)).toBeVisible();
    });
    const nameField = field(editor, key === 'propertyValues' ? 'Value Name *' : 'Name *');
    const displayField = field(editor, ['attributeTypes', 'zones', 'properties'].includes(key) ? 'Display Name *' : 'Display Name');

    await report.measure(descriptor('update', initial), async () => {
      await row(page, initial).click();
      await fillAndBlur(displayField, display);
    }, async () => {
      await waitFor(() => item(initial)?.displayName, file).toBe(display);
      await expect(row(page, display)).toBeVisible();
    });
    await report.measure(descriptor('rename', initial), () => fillAndBlur(nameField, renamed), async () => {
      await waitFor(() => item(renamed)?.name, file).toBe(renamed);
      await waitFor(() => item(initial)?.name, file).toBeUndefined();
      await expect(nameField).toHaveValue(renamed);
    });

    if (['dataTypes', 'dataSourceTypes', 'dataSources'].includes(key)) {
      await mappingLifecycle(page, report, editor, descriptor, item, renamed, key);
    }
    if (key === 'properties') await scopeLifecycle(page, report, editor, descriptor, item, renamed);

    if (key === 'dataProducts') {
      const modules = page.getByRole('table', { name: 'Data modules', exact: true });
      const moduleEditor = editor.locator('.data-modules-grid').locator('.form-grid');
      const module = name => item(renamed)?.dataModules.find(entry => entry.name === name);
      const change = (operation, name) => ({ operation, entityType: 'Data Modules', entity: name, files: [file] });
      await report.measure(change('create', 'Module2'), () => button(editor, 'Add Module').click(), async () => {
        await waitFor(() => module('Module2')?.name, file).toBe('Module2');
        await expect(modules.getByTitle('Module2', { exact: true })).toBeVisible();
      });
      await report.measure(change('update', 'Module2'), () => fillAndBlur(field(moduleEditor, 'Display Name'), 'Lifecycle module'), async () => {
        await waitFor(() => module('Module2')?.displayName, file).toBe('Lifecycle module');
      });
      await report.measure(change('rename', 'Module2'), () => fillAndBlur(field(moduleEditor, 'Name *'), 'LifecycleModule'), async () => {
        await waitFor(() => module('LifecycleModule')?.name, file).toBe('LifecycleModule');
        await expect(modules.getByTitle('LifecycleModule', { exact: true })).toBeVisible();
      });
      await report.measure(change('delete', 'LifecycleModule'), () => modules.getByLabel('Delete LifecycleModule', { exact: true }).click(), async () => {
        await waitFor(() => item(renamed)?.dataModules.map(entry => entry.name), file).toEqual(['Module1']);
      });
    }

    if (key === 'propertyValues') {
      const attributes = editor.locator('.dm8-framed-card').filter({ hasText: 'Attributes' });
      await report.measure(descriptor('add-value-attribute', renamed), () => button(attributes, 'Add Attribute').click(), async () => {
        await waitFor(() => item(renamed)?.attr_1, file).toBe('');
      });
      await report.measure(descriptor('edit-value-attribute', renamed), () => fillAndBlur(attributes.getByRole('textbox').nth(1), 'fixture'), async () => {
        await waitFor(() => item(renamed)?.attr_1, file).toBe('fixture');
      });
      await report.measure(descriptor('remove-value-attribute', renamed), () => attributes.getByTitle('Remove', { exact: true }).click(), async () => {
        await waitFor(() => item(renamed)?.attr_1, file).toBeUndefined();
        await expect(attributes.getByRole('textbox')).toHaveCount(0);
      });
    }

    await report.measure(descriptor('delete', renamed), async () => {
      await row(page, display).hover();
      await page.getByLabel('Delete ' + display, { exact: true }).click();
    }, async () => {
      await waitFor(() => item(renamed)?.name, file).toBeUndefined();
      await expect(row(page, display)).toHaveCount(0);
    });
  }

  await openBase(page, 'Attribute Types');
  await row(page, 'Identifier').click();
  const affected = [...fixture.entities.values()].map(entityFile);
  await report.measure({
    operation: 'rename-referenced', entityType: 'Attribute Types', entity: 'ID',
    files: [fileFor('Attribute Types'), ...affected],
  }, () => fillAndBlur(field(editor, 'Name *'), 'LifecycleIdentifier'), async () => {
    await waitFor(() => affected.every(file => readJson(path.join(fixture.root, file)).attributes
      .every(attr => attr.attributeType === 'LifecycleIdentifier')), 'Refactor all referencing attributes').toBe(true);
    await expect(field(editor, 'Name *')).toHaveValue('LifecycleIdentifier');
  });

  await openBase(page, 'Data Source Types');
  await row(page, 'FixtureSourceType').click();
  await report.measure({
    operation: 'rename-referenced', entityType: 'Data Source Types', entity: 'FixtureSourceType',
    files: [fileFor('Data Source Types'), fileFor('Data Sources')],
  }, () => fillAndBlur(field(editor, 'Name *'), 'LifecycleSourceType'), async () => {
    await waitFor(() => readJson(path.join(fixture.root, fileFor('Data Sources'))).dataSources[0]?.type).toBe('LifecycleSourceType');
    await expect(field(editor, 'Name *')).toHaveValue('LifecycleSourceType');
  });

  await openBase(page, 'Data Types');
  await row(page, 'Legacy Integer').click();
  const typed = entityFile(fixture.entities.get('Fixture0003'));
  await report.measure({
    operation: 'rename-referenced', entityType: 'Data Types', entity: 'LegacyInteger',
    files: [fileFor('Data Types'), typed],
  }, () => fillAndBlur(field(editor, 'Name *'), 'LifecycleInteger'), async () => {
    await waitFor(() => readJson(path.join(fixture.root, typed)).attributes[0]?.dataType)
      .toMatchObject({ type: 'LifecycleInteger', nullable: false });
    await expect(field(editor, 'Name *')).toHaveValue('LifecycleInteger');
  });

  const referenceFile = entityFile(fixture.entities.get('Fixture0002'));
  await openBase(page, 'Properties');
  await row(page, 'Tier').click();
  for (const [oldName, newName] of [['Tier', 'Classification'], ['Classification', 'Tier']]) {
    await report.measure({
      operation: 'rename-referenced', entityType: 'Properties', entity: oldName,
      files: [fileFor('Properties'), fileFor('Property Values'), referenceFile],
    }, () => fillAndBlur(field(editor, 'Name *'), newName), async () => {
      await waitFor(() => readJson(path.join(fixture.root, referenceFile)).properties)
        .toMatchObject([{ property: newName, value: 'Silver' }]);
      expect(readJson(path.join(fixture.root, fileFor('Property Values'))).propertyValues.map(value => value.property))
        .toEqual([newName, newName]);
    });
  }

  await openBase(page, 'Property Values');
  await row(page, 'Silver').click();
  await report.measure({
    operation: 'rename-referenced', entityType: 'Property Values', entity: 'Silver',
    files: [fileFor('Property Values'), referenceFile],
  }, () => fillAndBlur(field(editor, 'Value Name *'), 'Standard'), async () => {
    await waitFor(() => readJson(path.join(fixture.root, referenceFile)).properties)
      .toMatchObject([{ property: 'Tier', value: 'Standard' }]);
    await expect(field(editor, 'Value Name *')).toHaveValue('Standard');
  });

  await openBase(page, 'Data Products');
  await row(page, 'FixtureProduct').click();
  const folders = [primary, archive].map(folder => 'Model/' + folder + '/.properties.json');
  for (const [label, entityType, previous, next, reference] of [
    ['Name *', 'Data Products', 'FixtureProduct', 'LifecycleProduct', 'dataProduct'],
    ['Name *', 'Data Modules', 'FixtureModule', 'LifecycleProductModule', 'dataModule'],
  ]) {
    const module = entityType === 'Data Modules';
    if (module) await page.getByRole('table', { name: 'Data modules' }).getByTitle(previous, { exact: true }).click();
    const scope = module ? editor.locator('.data-modules-grid .form-grid') : editor;
    await report.measure({
      operation: 'rename-referenced', entityType, entity: previous,
      files: [fileFor('Data Products'), ...folders],
    }, () => fillAndBlur(field(scope, label), next), async () => {
      await waitFor(() => folders.map(file => readJson(path.join(fixture.root, file)).folders[0]?.[reference]))
        .toEqual([next, next]);
      await expect(field(scope, label)).toHaveValue(next);
    });
  }

  await openBase(page, 'Attribute Types');
  await row(page, 'Identifier').click();
  await report.measure({
    operation: 'change-reference', entityType: 'Attribute Types', entity: 'LifecycleIdentifier',
    files: [fileFor('Attribute Types')],
  }, () => choose(page, editor.getByRole('combobox').first(), 'text'), async () => {
    await waitFor(() => readJson(path.join(fixture.root, fileFor('Attribute Types'))).attributeTypes[0]?.defaultType).toBe('text');
  });
  await refactorPopulatedZone(page, fixture, report, editor);
}
