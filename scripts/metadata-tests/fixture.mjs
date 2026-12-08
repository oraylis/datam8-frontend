import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { expect } from '@playwright/test';
import { desktopFixture } from '../desktop-fixture.mjs';
import { pinnedPython } from '../desktop-workspace-test-support.mjs';

export const profiles = {
  small: { entities: 20, attributes: 15, operations: 100 },
  medium: { entities: 200, attributes: 30, operations: 500 },
  large: { entities: 1_000, attributes: 50, operations: 2_000 },
};

export const primary = 'Core/Primary';
export const archive = 'Core/Archive';

export function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(value, null, 2) + '\n');
}

export function createMetadataFixture(temp, profile) {
  const solution = desktopFixture(temp, 'Metadata');
  const root = path.dirname(solution);
  const externalOutput = path.join(temp, 'External output');
  const original = readJson(path.join(root, 'Model/Core/Customer.json'));
  fs.unlinkSync(path.join(root, 'Model/Core/Customer.json'));

  for (const [file, type, items] of [
    ['Zones', 'zones', [{ name: 'Core', targetName: 'core', displayName: 'Core', localFolderName: 'Core' }]],
    ['AttributeTypes', 'attributeTypes', [
      { name: 'ID', displayName: 'Identifier', defaultType: 'int' },
      { name: 'Label', displayName: 'Label', defaultType: 'text' },
    ]],
    ['DataTypes', 'dataTypes', [
      { name: 'int', displayName: 'Integer', targets: { test: 'integer' } },
      { name: 'text', displayName: 'Text', targets: { test: 'text' } },
    ]],
    ['DataSourceTypes', 'dataSourceTypes', [{
      name: 'FixtureSourceType',
      dataTypeMapping: [{ sourceType: 'int', targetType: 'int' }],
      connectionProperties: [{ name: 'host', type: 'string', required: true }],
      authModes: [{ name: 'default', required: ['host'], optional: [] }],
    }]],
    ['DataSources', 'dataSources', [{ name: 'FixtureSource', type: 'FixtureSourceType', extendedProperties: {} }]],
    ['DataProducts', 'dataProducts', [{
      name: 'FixtureProduct', dataModules: [{ name: 'FixtureModule' }],
    }]],
    ['Properties', 'properties', [{
      name: 'Tier', displayName: 'Tier', scopes: [{ type: 'folder' }, { type: 'entity' }],
    }]],
    ['PropertyValues', 'propertyValues', [
      { property: 'Tier', name: 'Silver', displayName: 'Silver' },
      { property: 'Tier', name: 'Gold', displayName: 'Gold' },
    ]],
  ]) {
    writeJson(path.join(root, 'Base', file + '.json'), { type, [type]: items });
  }

  const folderIds = new Map();
  for (const [index, folder] of [primary, archive].entries()) {
    const id = profile.entities + index + 1;
    folderIds.set(folder, id);
    writeJson(path.join(root, 'Model', folder, '.properties.json'), {
      type: 'folders',
      folders: [{
        id,
        name: path.posix.basename(folder),
        dataProduct: 'FixtureProduct',
        dataModule: 'FixtureModule',
      }],
    });
  }

  fs.writeFileSync(path.join(root, 'Model', primary, 'shared.py'), '# Synthetic shared transformation' + '\n');
  const entities = new Map();
  for (let index = 0; index < profile.entities; index++) {
    const name = index === 0 ? 'Customer' : 'Fixture' + String(index).padStart(4, '0');
    const folder = index % 2 === 0 ? primary : archive;
    const entity = { id: index + 1, name, folder, description: 'Synthetic ' + name };
    entities.set(name, entity);
    writeJson(path.join(root, entityFile(entity)), {
      ...original,
      id: entity.id,
      name,
      displayName: name,
      description: entity.description,
      ...(index === 0 ? {
        transformations: [1, 2].map(stepNo => ({
          stepNo, name: 'Shared' + stepNo, kind: 'function', function: { source: 'shared.py' },
        })),
      } : {}),
      ...(index === 2 ? { properties: [{ property: 'Tier', value: 'Silver' }] } : {}),
      attributes: Array.from({ length: profile.attributes }, (_, i) => ({
        ...original.attributes[0],
        ordinalNumber: i + 1,
        name: 'Column' + String(i + 1).padStart(3, '0'),
      })),
    });
  }

  const descriptor = readJson(solution);
  descriptor.generatorTargets[0].outputPath = externalOutput;
  descriptor.generatorTargets.push({ name: 'secondary', sourcePath: 'Generate/test', outputPath: 'Output/secondary' });
  writeJson(solution, descriptor);
  return { solution, root, externalOutput, entities, folderIds };
}

export const entityFile = ({ folder, name }) => 'Model/' + folder + '/' + name + '.json';

export function filesIn(root, relative = '') {
  return fs.readdirSync(path.join(root, relative), { withFileTypes: true })
    .flatMap(entry => {
      const file = path.posix.join(relative, entry.name);
      if (entry.name === '__pycache__') return [];
      return entry.isDirectory() ? filesIn(root, file) : [file];
    });
}

export async function assertPersistedModel(page, fixture) {
  const result = await page.evaluate(async () => {
    const base = window.desktop.apiBase;
    const [unsaved, full] = await Promise.all([
      fetch(base + '/model/unsaved'),
      fetch(base + '/solution/full'),
    ]);
    if (!unsaved.ok || !full.ok) throw new Error('Verification API failed: ' + unsaved.status + ', ' + full.status);
    return { unsaved: await unsaved.json(), model: await full.json() };
  });
  expect(result.unsaved).toEqual({ count: 0, changed: [], deleted: [] });

  const files = filesIn(fixture.root, 'Model');
  const expected = [...fixture.entities.values()].map(entityFile);
  expect(files.filter(file => file.endsWith('.json') && !file.endsWith('/.properties.json')).sort()).toEqual(expected.sort());
  expect(result.model.model_entities).toHaveLength(expected.length);
  const ids = new Set();
  for (const { entity, locator } of [...result.model.model_entities, ...result.model.folder_entities]) {
    assert.ok(Number.isSafeInteger(entity.id) && entity.id > 0, 'Invalid ID at ' + JSON.stringify(locator));
    assert.ok(!ids.has(entity.id), 'Duplicate ID ' + entity.id);
    ids.add(entity.id);
  }

  const byName = new Map(result.model.model_entities.map(row => [row.entity.name, row]));
  const modelIds = new Set(result.model.model_entities.map(row => row.entity.id));
  const namesOf = type => new Set(result.model.base_entities
    .filter(row => row.locator.entityType === type).map(row => row.entity.name));
  const attributeTypes = namesOf('attributeTypes');
  const dataTypes = namesOf('dataTypes');
  const dataSources = namesOf('dataSources');
  const referencedPython = [];
  for (const expected of fixture.entities.values()) {
    const file = path.join(fixture.root, entityFile(expected));
    const disk = readJson(file);
    const backend = byName.get(expected.name);
    expect(disk).toMatchObject({ name: expected.name, id: expected.id, description: expected.description });
    expect(backend.entity.id).toBe(expected.id);
    expect(backend.locator).toMatchObject({
      entityType: 'modelEntities', folders: expected.folder.split('/'), entityName: expected.name,
    });
    for (const attribute of disk.attributes) {
      expect(attributeTypes.has(attribute.attributeType), file + ': unknown attribute type').toBe(true);
      expect(dataTypes.has(attribute.dataType?.type), file + ': unknown data type').toBe(true);
    }
    for (const item of [...(disk.sources ?? []), ...(disk.relationships ?? [])]) {
      const target = item.targetLocation ?? item.sourceLocation;
      if (typeof target === 'number') expect(modelIds.has(target), file + ': unknown target ID').toBe(true);
      if (item.dataSource) expect(dataSources.has(item.dataSource), file + ': unknown data source').toBe(true);
    }
    for (const step of (disk.transformations ?? []).filter(step => step.kind === 'function')) {
      const source = path.posix.normalize('Model/' + expected.folder + '/' + step.function.source);
      if (source.startsWith('Model/')) referencedPython.push(source);
    }
  }

  expect(result.model.folder_entities).toHaveLength(fixture.folderIds.size);
  const folderFiles = result.model.folder_entities.map(({ locator, entity }) => {
    const folder = [...locator.folders, locator.entityName].filter(Boolean).join('/');
    expect(locator.entityType).toBe('folders');
    expect(entity.id, 'Folder ID for ' + folder).toBe(fixture.folderIds.get(folder));
    const file = 'Model/' + folder + '/.properties.json';
    const disk = readJson(path.join(fixture.root, file));
    expect(disk.folders).toEqual(expect.arrayContaining([expect.objectContaining({ id: entity.id })]));
    return file;
  });
  expect(files.filter(file => file.endsWith('/.properties.json')).sort()).toEqual(folderFiles.sort());
  expect(files.filter(file => file.endsWith('.py')).sort()).toEqual([...new Set(referencedPython)].sort());
  expect(filesIn(fixture.root).filter(file => /(?:journal|\.tmp$|\.bak$)/i.test(file))).toEqual([]);
}

export async function validateOnDisk(solution) {
  const env = { ...process.env, PYTHONNOUSERSITE: '1' };
  delete env.PYTHONPATH;
  delete env.PYTHONHOME;
  const { stdout } = await promisify(execFile)(pinnedPython, ['-m', 'datam8', 'validate', '-s', solution, '--json'], {
    env, timeout: 120_000, windowsHide: true,
  });
  expect(JSON.parse(stdout)).toMatchObject({ ok: true, item: { valid: true } });
}
