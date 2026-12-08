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
      { name: 'LegacyInteger', displayName: 'Legacy Integer', targets: { test: 'integer' } },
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
    const entity = { id: index + 1, name, folder, displayName: name, description: 'Synthetic ' + name };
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
      ...(index === 4 ? { transformations: [
        { stepNo: 1, name: 'SharedPeer', kind: 'function', function: { source: 'shared.py' } },
      ] } : {}),
      ...(index === 2 ? { properties: [{ property: 'Tier', value: 'Silver' }] } : {}),
      attributes: Array.from({ length: profile.attributes }, (_, i) => ({
        ...original.attributes[0],
        ordinalNumber: i + 1,
        name: 'Column' + String(i + 1).padStart(3, '0'),
        ...(index === 3 && i === 0 ? { dataType: { type: 'LegacyInteger', nullable: false } } : {}),
      })),
    });
  }

  fs.appendFileSync(path.join(root, 'Generate/test/__modules/payloads.py'), [
    '',
    '@register_payload("hello.jinja2", order=2)',
    'def persisted_customer(model, _cache):',
    '    entity = next(wrapper.entity for wrapper in model.modelEntities.values() if wrapper.entity.name == "Customer")',
    '    return [BasePayload(data={"message": entity.description}, output_path=Path("customer-description.txt"))]',
    '',
  ].join('\n'));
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
  const byId = new Map(result.model.model_entities.map(({ entity }) => [entity.id, entity]));
  const namesOf = type => new Set(result.model.base_entities
    .filter(row => row.locator.entityType === type).map(row => row.entity.name));
  const attributeTypes = namesOf('attributeTypes');
  const dataTypes = namesOf('dataTypes');
  const dataSources = namesOf('dataSources');
  const dataSourceTypes = namesOf('dataSourceTypes');
  const propertyNames = namesOf('properties');
  const propertyValues = new Set(result.model.base_entities.filter(row => row.locator.entityType === 'propertyValues')
    .map(({ entity }) => JSON.stringify([entity.property, entity.name])));
  const propertiesWithValues = new Set([...propertyValues].map(value => JSON.parse(value)[0]));
  const verifyProperties = (rows, label) => {
    for (const { property, value } of rows ?? []) {
      assert.ok(propertyNames.has(property), label + ': unknown property ' + property);
      if (propertiesWithValues.has(property)) {
        assert.ok(propertyValues.has(JSON.stringify([property, value])), label + ': unknown value for ' + property);
      }
    }
  };
  for (const { entity, locator } of result.model.base_entities) {
    if (locator.entityType === 'dataSources') assert.ok(dataSourceTypes.has(entity.type), 'Unknown source type on ' + entity.name);
  }
  const referencedPython = [];
  for (const expected of fixture.entities.values()) {
    const file = path.join(fixture.root, entityFile(expected));
    const disk = readJson(file);
    const backend = byName.get(expected.name);
    expect(disk).toMatchObject({
      name: expected.name, id: expected.id, description: expected.description,
      ...(expected.displayName === undefined ? {} : { displayName: expected.displayName }),
    });
    expect(backend.entity.id).toBe(expected.id);
    expect(backend.locator).toMatchObject({
      entityType: 'modelEntities', folders: expected.folder.split('/'), entityName: expected.name,
    });
    verifyProperties(disk.properties, file);
    const columns = new Set(disk.attributes.map(attribute => attribute.name));
    assert.equal(columns.size, disk.attributes.length, file + ': duplicate attribute names');
    for (const attribute of disk.attributes) {
      verifyProperties(attribute.properties, file + '/' + attribute.name);
      expect(attributeTypes.has(attribute.attributeType), file + ': unknown attribute type').toBe(true);
      expect(dataTypes.has(attribute.dataType?.type), file + ': unknown data type').toBe(true);
    }
    for (const item of [...(disk.sources ?? []), ...(disk.relationships ?? [])]) {
      const target = item.targetLocation ?? item.sourceLocation;
      if (typeof target === 'number') {
        const referenced = byId.get(target);
        assert.ok(referenced, file + ': unknown target ID ' + target);
        const remoteColumns = new Set(referenced.attributes.map(attribute => attribute.name));
        for (const { sourceName, targetName } of item.mapping ?? item.attributes ?? []) {
          const [sourceColumns, targetColumns] = item.sourceLocation === undefined
            ? [columns, remoteColumns] : [remoteColumns, columns];
          assert.ok(sourceColumns.has(sourceName) && targetColumns.has(targetName), file + ': invalid internal column mapping');
        }
      }
      verifyProperties(item.properties, file);
      if (item.dataSource) expect(dataSources.has(item.dataSource), file + ': unknown data source').toBe(true);
    }
    for (const step of (disk.transformations ?? []).filter(step => step.kind === 'function')) {
      const source = path.posix.normalize('Model/' + expected.folder + '/' + step.function.source);
      if (source.startsWith('Model/')) referencedPython.push(source);
    }
  }

  const persistedFolders = new Map();
  const folderFiles = result.model.folder_entities.map(({ locator, entity }) => {
    const folder = [...locator.folders, locator.entityName].filter(Boolean).join('/');
    expect(locator.entityType).toBe('folders');
    persistedFolders.set(folder, entity.id);
    const knownId = fixture.folderIds.get(folder);
    if (knownId !== undefined) expect(entity.id, 'Folder ID for ' + folder).toBe(knownId);
    const file = 'Model/' + folder + '/.properties.json';
    const diskPath = path.join(fixture.root, file);
    if (fs.existsSync(diskPath)) {
      const disk = readJson(diskPath);
      expect(disk.folders).toEqual(expect.arrayContaining([expect.objectContaining({ id: entity.id })]));
      verifyProperties(disk.folders.find(row => row.id === entity.id)?.properties, file);
      return file;
    }
    expect(knownId, 'Missing persisted folder file for ' + folder).toBeUndefined();
    return null;
  }).filter(Boolean);
  for (const [folder, id] of fixture.folderIds) expect(persistedFolders.get(folder), 'Folder ID for ' + folder).toBe(id);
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
