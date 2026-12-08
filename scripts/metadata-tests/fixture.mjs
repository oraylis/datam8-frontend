import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { expect } from '@playwright/test';
import { pinnedPython } from '../desktop-workspace-test-support.mjs';

export const primary = 'Core/Primary';
export const archive = 'Core/Archive';

export function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(value, null, 2) + '\n');
}

export function createMetadataFixture(temp) {
  const root = path.join(temp, 'SalesSolution');
  fs.mkdirSync(root, { recursive: true });
  const solution = path.join(root, 'SalesSolution.dm8s');
  const baseRoot = path.resolve(root, '../Sales Base');
  const modelRoot = path.resolve(root, '../Sales Model');
  const externalOutput = path.resolve(root, '../Sales Output');
  return { solution, root, baseRoot, modelRoot, externalOutput, entities: new Map(), folderIds: new Map() };
}

export function seedMetadataFixture(fixture) {
  const { root, baseRoot, modelRoot, entities, folderIds } = fixture;
  const csvRoot = path.join(root, 'csv');
  const original = {
    parameters: [],
    sources: [],
    relationships: [],
    transformations: [],
  };
  const originalAttribute = {
    ordinalNumber: 1,
    attributeType: 'ID',
    dataType: { type: 'int', nullable: false },
    isBusinessKey: true,
    history: 'SCD0',
    dateAdded: '2026-01-01T00:00:00Z',
  };
  fs.mkdirSync(baseRoot, { recursive: true });
  fs.mkdirSync(modelRoot, { recursive: true });
  for (const [file, type, items] of [
    ['Zones', 'zones', [{ name: 'Core', targetName: 'core', displayName: 'Core', localFolderName: 'Core', properties: [] }]],
    ['AttributeTypes', 'attributeTypes', [
      { name: 'ID', displayName: 'Identifier', defaultType: 'int' },
      { name: 'Label', displayName: 'Label', defaultType: 'text' },
      { name: 'Regular', displayName: 'Regular', defaultType: 'text' },
    ]],
    ['DataTypes', 'dataTypes', [
      { name: 'int', displayName: 'Integer', targets: { default: 'integer' } },
      {
        name: 'text', displayName: 'Text', targets: { default: 'text' },
        hasCharLen: true, hasPrecision: true, hasScale: true,
      },
      { name: 'string', displayName: 'String', targets: { default: 'string' } },
      { name: 'decimal', displayName: 'Decimal', targets: { default: 'decimal' }, hasPrecision: true, hasScale: true },
      { name: 'LegacyInteger', displayName: 'Legacy Integer', targets: { default: 'integer' } },
    ]],
    ['DataSourceTypes', 'dataSourceTypes', [{
      name: 'FixtureSourceType', pluginId: 'builtin:CsvFile',
      dataTypeMapping: [{ sourceType: 'string', targetType: 'text' }, { sourceType: 'number', targetType: 'decimal' }],
      connectionProperties: [
        { name: 'path', type: 'string', required: true },
        { name: 'protocol', type: 'string', required: false, default: 'file' },
        { name: 'has_header', type: 'boolean', required: false, default: true },
      ],
      authModes: [{ name: 'no_auth', required: ['path', 'protocol'], optional: ['has_header'] }],
    }]],
    ['DataSources', 'dataSources', [{
      name: 'FixtureSource', type: 'FixtureSourceType',
      extendedProperties: { path: csvRoot, protocol: 'file', has_header: true, authMode: 'no_auth' },
      properties: [],
    }]],
    ['DataProducts', 'dataProducts', [{
      name: 'Sales', properties: [], dataModules: [{ name: 'SalesModule', properties: [] }],
    }]],
    ['Properties', 'properties', [{
      name: 'Tier', displayName: 'Tier', scopes: [
        { type: 'folder' }, { type: 'entity' }, { type: 'propertyValues' }, { type: 'dataSource' },
        { type: 'dataProduct' }, { type: 'dataModule' }, { type: 'zone' },
      ],
    }]],
    ['PropertyValues', 'propertyValues', [
      { property: 'Tier', name: 'Silver', displayName: 'Silver' },
      { property: 'Tier', name: 'Gold', displayName: 'Gold' },
    ]],
  ]) {
    writeJson(path.join(baseRoot, file + '.json'), { type, [type]: items });
  }

  fs.mkdirSync(csvRoot, { recursive: true });
  fs.writeFileSync(path.join(csvRoot, 'customers.csv'), 'customer_id,full_name\n1001,Ada Lovelace\n1002,Grace Hopper\n');

  for (const [index, folder] of [primary, archive].entries()) {
    const id = 101 + index;
    folderIds.set(folder, id);
    writeJson(path.join(modelRoot, folder, '.properties.json'), {
      type: 'folders',
      folders: [{
        id,
        name: path.posix.basename(folder),
        dataProduct: 'Sales',
        dataModule: 'SalesModule',
      }],
    });
  }

  const sharedCode = '# Shared sales transformation' + '\n';
  fs.writeFileSync(path.join(modelRoot, primary, 'shared.py'), sharedCode);
  const definitions = [
    { id: 1, name: 'Customer', folder: primary, attributes: ['CustomerId', 'Name', 'Email'], transformations: [
      { stepNo: 1, name: 'Shared1', kind: 'function', function: { source: 'shared.py' } },
      { stepNo: 2, name: 'Shared2', kind: 'function', function: { source: 'shared.py' } },
    ] },
    { id: 2, name: 'Order', folder: primary, attributes: ['OrderId', 'CustomerId', 'OrderDate'], properties: [{ property: 'Tier', value: 'Silver' }] },
    { id: 3, name: 'Product', folder: archive, attributes: ['ProductId', 'Name', 'Price'], legacyType: true },
    { id: 4, name: 'OrderItem', folder: primary, attributes: ['OrderItemId', 'OrderId', 'ProductId', 'Quantity'], transformations: [
      { stepNo: 1, name: 'SharedPeer', kind: 'function', function: { source: 'shared.py' } },
    ] },
  ];
  for (const definition of definitions) {
    const { id, name, folder } = definition;
    const entity = { id, name, folder, displayName: name, description: 'Sales ' + name };
    entities.set(name, entity);
    writeJson(path.join(modelRoot, folder, name + '.json'), {
      ...original,
      id,
      name,
      displayName: name,
      description: entity.description,
      ...(name === 'Customer' ? { sources: [{ dataSource: 'FixtureSource', sourceLocation: 'customers.csv' }] } : {}),
      ...(definition.transformations ? { transformations: definition.transformations } : {}),
      ...(definition.properties ? { properties: definition.properties } : {}),
      attributes: definition.attributes.map((attributeName, i) => ({
        ...originalAttribute,
        ordinalNumber: i + 1,
        name: attributeName,
        ...(attributeName === 'Email' ? { dataType: { type: 'text', nullable: true } } : {}),
        ...(definition.legacyType && i === 0 ? { dataType: { type: 'LegacyInteger', nullable: false } } : {}),
      })),
    });
  }

  const generatorFixture = path.resolve(import.meta.dirname, '../fixtures/job_solution/Generate/test');
  const generatorRoot = path.join(root, 'generate');
  const moduleRoot = path.join(generatorRoot, '__modules');
  fs.mkdirSync(moduleRoot, { recursive: true });
  fs.copyFileSync(path.join(generatorFixture, '__modules/payloads.py'), path.join(moduleRoot, 'payloads.py'));
  fs.copyFileSync(path.join(generatorFixture, 'hello.jinja2'), path.join(generatorRoot, 'hello.jinja2'));
  fs.writeFileSync(path.join(generatorRoot, 'customer-description.jinja2'), 'Hello {{ data.message }}\n');
  fs.appendFileSync(path.join(moduleRoot, 'payloads.py'), [
    '',
    '@register_payload("customer-description.jinja2", order=2)',
    'def persisted_customer(model, _cache):',
    '    entity = next(wrapper.entity for wrapper in model.modelEntities.values() if wrapper.entity.name == "Customer")',
    '    return [BasePayload(data={"message": entity.description}, output_path=Path("customer-description.txt"))]',
    '',
  ].join('\n'));
  return fixture;
}

export function fixturePath(fixture, file) {
  if (file.startsWith('Base/')) return path.join(fixture.baseRoot, file.slice('Base/'.length));
  if (file.startsWith('Model/')) return path.join(fixture.modelRoot, file.slice('Model/'.length));
  if (file.startsWith('external-output/')) return path.join(fixture.externalOutput, file.slice('external-output/'.length));
  return path.join(fixture.root, file);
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

  const files = filesIn(fixture.modelRoot).map(file => 'Model/' + file.replaceAll(path.sep, '/'));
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
    const file = fixturePath(fixture, entityFile(expected));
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
      expect(attributeTypes.has(attribute.attributeType), file + ': unknown attribute type ' + attribute.attributeType).toBe(true);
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
    const diskPath = fixturePath(fixture, file);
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
  const allFiles = [
    ...filesIn(fixture.root),
    ...filesIn(fixture.baseRoot),
    ...filesIn(fixture.modelRoot),
    ...filesIn(fixture.externalOutput),
  ];
  expect(allFiles.filter(file => /(?:journal|\.tmp$|\.bak$)/i.test(file))).toEqual([]);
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
