import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { expect } from '@playwright/test';
import { backendPids, launchDesktopWorkspace, pinnedPython, selectSolutionFile } from './desktop-workspace-test-support.mjs';
import { desktopMenu } from './metadata-tests/solution-lifecycle.mjs';
import { filesIn, readJson } from './metadata-tests/fixture.mjs';
import { preserveFailure } from './metadata-tests/measurements.mjs';
import { createReport } from './metadata-tests/report.mjs';
import {
  button, field, fillAndBlur, selectFolder, selectModel, waitFor, measureRequired,
} from './metadata-tests/ui.mjs';

const SAMPLE_COMMIT = 'a68b91ff975b989e172a8d52fecd5646ca91031a';
const SOLUTION_FILE = 'ORAYLISDatabricksSample.dm8s';
let ENTITY_FILE = 'Model/030-Curated/MasterData/Customer/DimCustomer.json';
let FUNCTION_FILE = 'Model/030-Curated/MasterData/Customer/DimCustomer/DimCustomer.py';
const FOLDER_FILE = 'Model/010-Stage/AdventureWorks/.properties.json';
const ATTRIBUTE_TYPES_FILE = 'Base/AttributeTypes.json';
const DATA_TYPES_FILE = 'Base/DataTypes.json';

if (!fs.existsSync(pinnedPython)) throw new Error('Prepare the pinned Generator with uv sync --frozen --all-extras in submodules/datam8-generator.');

const repo = path.resolve(import.meta.dirname, '..');
const sampleSource = path.resolve(process.env.DATAM8_SAMPLE_SOLUTION_PATH || path.join(repo, 'sample-solution-test-source'));
if (!fs.existsSync(path.join(sampleSource, SOLUTION_FILE))) {
  throw new Error('Set DATAM8_SAMPLE_SOLUTION_PATH to the pinned DataM8 Sample Solution checkout.');
}
const sampleCommit = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: sampleSource, encoding: 'utf8' }).trim();
if (sampleCommit !== SAMPLE_COMMIT) throw new Error('Expected Sample Solution commit ' + SAMPLE_COMMIT + ', got ' + sampleCommit + '.');

const runtime = {
  frontend: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repo, encoding: 'utf8' }).trim(),
  frontendPrHead: process.env.DATAM8_METADATA_PR_HEAD || null,
  generator: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: path.join(repo, 'submodules/datam8-generator'), encoding: 'utf8' }).trim(),
  model: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: path.join(repo, 'submodules/datam8-generator/datam8-model'), encoding: 'utf8' }).trim(),
  platform: process.platform,
  os: os.release(),
  arch: process.arch,
  runner: process.env.RUNNER_OS || 'local',
  runnerImage: process.env.ImageOS || null,
  runnerImageVersion: process.env.ImageVersion || null,
  logicalCpus: os.availableParallelism(),
  totalMemoryBytes: os.totalmem(),
  node: process.version,
  python: execFileSync(pinnedPython, ['--version'], { encoding: 'utf8', windowsHide: true }).trim(),
  electron: createRequire(path.join(repo, 'apps/desktop/package.json'))('electron/package.json').version,
};

const artifacts = path.resolve(import.meta.dirname, '../artifacts/desktop-metadata-results');
fs.mkdirSync(artifacts, { recursive: true });
const directory = fs.mkdtempSync(path.join(artifacts, 'existing-sample-compatibility-'));
const temp = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'datam8-sample-'));
const solutionRoot = path.join(temp, 'solution');
const externalOutput = path.join(temp, 'external-output');
const solution = path.join(solutionRoot, SOLUTION_FILE);
const baseRoot = path.join(solutionRoot, 'base');
const modelRoot = path.join(solutionRoot, 'model');
const defaultOutput = path.join(solutionRoot, 'output', 'databricks');

let app;
let page;
let report;
let failure;
let traceActive = false;

function copyPinnedSolution() {
  fs.cpSync(sampleSource, solutionRoot, {
    recursive: true,
    filter: source => path.basename(source) !== '.git',
  });
  if (!fs.existsSync(solution)) throw new Error('The pinned Sample Solution copy is missing its .dm8s file.');
}

function modelEntities() {
  return new Map(filesIn(modelRoot)
    .filter(file => file.endsWith('.json') && !file.endsWith(path.join('', '.properties.json')))
    .map(file => [file, readJson(path.join(modelRoot, file))]));
}

const relativeFile = file => file.replaceAll(path.sep, '/');

function fixtureForReport() {
  const entities = modelEntities();
  return {
    root: solutionRoot,
    baseRoot,
    modelRoot,
    externalOutput,
    solution,
    entities,
    folderIds: new Map(),
    // Sample base/model paths are intentionally kept inside the solution copy.
    reportRootExclusions: [baseRoot, modelRoot, externalOutput],
  };
}

function fileSnapshot() {
  const snapshot = new Map();
  const addTree = (root, prefix) => {
    if (!fs.existsSync(root)) return;
    for (const relative of filesIn(root)) {
      const file = path.join(root, relative);
      const key = prefix + relativeFile(relative);
      snapshot.set(key, createHash('sha256').update(fs.readFileSync(file)).digest('hex'));
    }
  };
  addTree(solutionRoot, 'solution/');
  addTree(externalOutput, 'external-output/');
  return snapshot;
}

function assertGenerationWrites(before, after, outputPrefix, extraFiles = []) {
  const changed = [...new Set([...before.keys(), ...after.keys()])]
    .filter(file => before.get(file) !== after.get(file));
  const allowed = [outputPrefix, ...extraFiles].map(entry => entry.toLowerCase());
  expect(changed.filter(file => !allowed.some(entry => file.toLowerCase() === entry || file.toLowerCase().startsWith(entry.endsWith('/') ? entry : entry + '/')))
    .sort(), 'Generation changed files outside its output and the expected pending edit').toEqual([]);
}

function assertGeneratedOutput(target, outputRoot) {
  const requiredFiles = {
    databricks: ['manifest.json', 'schemas/schema.yml'],
    powerbi: ['database.tmdl', 'model.tmdl'],
    docs: ['index.md', 'diagrams/entity-relationships.drawio'],
  }[target];
  expect(requiredFiles, 'Configured offline target').toBeDefined();
  for (const relative of requiredFiles) {
    expect(fs.statSync(path.join(outputRoot, ...relative.split('/'))).size, target + ' output ' + relative).toBeGreaterThan(0);
  }
}

function comparableAttributes(attributes) {
  return attributes.map(({ refactorNames, ...attribute }) => ({
    ...attribute,
    ...(refactorNames?.length ? { refactorNames } : {}),
  }));
}

async function assertNoPendingChanges(page) {
  const pending = await page.evaluate(async () => {
    const response = await fetch(window.desktop.apiBase + '/model/unsaved');
    if (!response.ok) throw new Error('Pending change check failed: ' + response.status);
    return response.json();
  });
  expect(pending).toEqual({ count: 0, changed: [], deleted: [] });
  await expect(page.locator('.worktab__dot')).toHaveCount(0);
}

function editedFunctionCode(original) {
  return original.functionCode.replace(/\r\n/g, '\n') + '\n# Saved through Existing Sample Solution compatibility UI\n';
}

async function launch() {
  ({ app, page } = await launchDesktopWorkspace(path.join(temp, 'Profile'), {
    backendEnv: {
      DATAM8_BACKEND_MODULE: 'datam8',
      PYTHONPATH: '',
      PYTHONHOME: '',
      PYTHONNOUSERSITE: '1',
      PYTHONDONTWRITEBYTECODE: '1',
    },
    onLaunch: report.captureProcess,
  }));
  expect(fs.realpathSync.native(await app.evaluate(({ app }) => app.getPath('userData'))))
    .toBe(fs.realpathSync.native(path.join(temp, 'Profile')));
  page.setDefaultTimeout(15_000);
  const port = await page.evaluate(() => new URL(window.desktop.apiBase).port);
  await report.attach(page, port);
  traceActive = true;
}

async function openSolutionInUi() {
  await selectSolutionFile(app, solution);
  await page.getByTitle('Open', { exact: true }).click();
  await expect.poll(() => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getTitle()),
    { timeout: 70_000 }).toContain(solution);
  await expect(page.getByRole('heading', { name: /Starting backend|Opening solution/ }))
    .toHaveCount(0, { timeout: 30_000 });
  await selectModel(page, 'DimCustomer');
}

async function openSolution(operation) {
  await measureRequired(report, { operation, entityType: 'Solution', files: [SOLUTION_FILE] }, openSolutionInUi, async () => {
    expect(readJson(solution)).toEqual(loadOriginalState().solution);
    await expect(page.getByPlaceholder('Describe this entity', { exact: true }))
      .toHaveValue('Customer dimension with personal and address information');
  });
}

async function close() {
  if (!app) return;
  const pids = await backendPids(app);
  if (traceActive && page && !page.isClosed()) {
    await report.stopTrace(page, report.hasFailures || Boolean(failure));
    traceActive = false;
  }
  await app.close();
  app = undefined;
  page = undefined;
  await expect.poll(() => pids.filter(pid => {
    try {
      process.kill(pid, 0);
      return true;
    } catch (error) {
      if (error.code !== 'ESRCH') throw error;
      return false;
    }
  })).toEqual([]);
}

function assertPersistedCompatibilityState(original) {
  const descriptor = readJson(solution);
  const expectedDescriptor = structuredClone(original.solution);
  expectedDescriptor.generatorTargets.find(target => target.name === 'databricks').outputPath = externalOutput;
  expect(descriptor).toEqual(expectedDescriptor);

  const attributeTypes = readJson(path.join(solutionRoot, ...ATTRIBUTE_TYPES_FILE.split('/'))).attributeTypes;
  expect(attributeTypes).toEqual(original.attributeTypes);
  const dataTypes = readJson(path.join(solutionRoot, ...DATA_TYPES_FILE.split('/'))).dataTypes;
  const stringType = dataTypes.find(item => item.name === 'string');
  expect(stringType?.displayName).toBe('Unicode String Compatibility Check');
  expect(stringType?.targets).toEqual(original.stringType.targets);

  const entity = readJson(path.join(solutionRoot, ...ENTITY_FILE.split('/')));
  expect(entity).toMatchObject({
    id: original.entity.id,
    name: 'DimCustomer',
    description: original.expectedDescription ?? 'Existing sample entity saved through the metadata editor',
    attributes: comparableAttributes(original.entity.attributes),
    properties: original.entity.properties,
    sources: original.entity.sources,
    relationships: original.entity.relationships,
    transformations: original.entity.transformations,
  });
  expect(entity.attributes.some(attribute => attribute.attributeType === 'ID')).toBe(true);
  expect(entity.attributes.some(attribute => attribute.dataType.type === 'string')).toBe(true);
  expect(fs.readFileSync(path.join(solutionRoot, ...FUNCTION_FILE.split('/')), 'utf8').replace(/\r\n/g, '\n'))
    .toBe(editedFunctionCode(original));

  const folder = readJson(path.join(solutionRoot, ...FOLDER_FILE.split('/'))).folders[0];
  expect(folder).toMatchObject({
    id: original.folder.id,
    name: 'AdventureWorks',
    path: original.folder.path,
    description: 'Existing sample folder saved through the metadata editor',
    properties: original.folder.properties,
  });
}

async function verifyPersistedState(original) {
  assertPersistedCompatibilityState(original);
  await expect(page.locator('.worktab__dot')).toHaveCount(0);

  await selectModel(page, 'DimCustomer');
  await expect(page.getByPlaceholder('Describe this entity', { exact: true }))
    .toHaveValue(original.expectedDescription ?? 'Existing sample entity saved through the metadata editor');

  await button(page, 'Transformations').click();
  const step = page.locator('.entity-transformations-table .value-row').first();
  await step.getByTitle('Toggle code', { exact: true }).click();
  await expect(step.locator('textarea'))
    .toHaveValue(editedFunctionCode(original));

  await selectFolder(page, 'AdventureWorks');
  await expect(page.getByPlaceholder('Optional description', { exact: true }))
    .toHaveValue('Existing sample folder saved through the metadata editor');

  await page.getByRole('tab', { name: 'Base', exact: true }).click();
  await page.getByRole('textbox', { name: 'Filter base entities' }).fill('');
  await button(page.locator('.sidebar__scrollable'), 'Data Types').click();
  await expect(page.getByRole('table', { name: 'Base items', exact: true }).getByTitle('Unicode String Compatibility Check', { exact: true }))
    .toBeVisible();

  await desktopMenu(app, 'Edit', 'Solution settings…');
  const settings = page.getByRole('dialog', { name: 'Solution settings' });
  const target = settings.getByRole('article', { name: 'databricks', exact: true });
  await expect(target.getByLabel('Output path')).toHaveValue(externalOutput);
  await button(settings, 'Cancel').click();
}

async function editBaseItem(report, original) {
  const file = DATA_TYPES_FILE;
  const editor = page.locator('.base-editor');
  await measureRequired(report, { operation: 'update-existing-item', entityType: 'Data Types', entity: 'string', files: [file] }, async () => {
    await page.getByRole('tab', { name: 'Base', exact: true }).click();
    await page.getByRole('textbox', { name: 'Filter base entities' }).fill('');
    await button(page.locator('.sidebar__scrollable'), 'Data Types').click();
    await page.getByRole('table', { name: 'Base items', exact: true }).getByTitle(original.stringType.displayName, { exact: true }).click();
    await fillAndBlur(field(editor, 'Display Name'), 'Unicode String Compatibility Check');
  }, async () => {
    await waitFor(() => readJson(path.join(solutionRoot, ...DATA_TYPES_FILE.split('/'))).dataTypes
      .find(item => item.name === 'string')?.displayName).toBe('Unicode String Compatibility Check');
    await assertNoPendingChanges(page);
  });
}

async function editEntity(report, original) {
  await measureRequired(report, { operation: 'update-existing-entity', entityType: 'Model entity', entity: 'DimCustomer', files: [ENTITY_FILE] }, async () => {
    await selectModel(page, 'DimCustomer');
    await fillAndBlur(page.getByPlaceholder('Describe this entity', { exact: true }),
      'Existing sample entity saved through the metadata editor');
  }, async () => {
    await waitFor(() => readJson(path.join(solutionRoot, ...ENTITY_FILE.split('/'))).description)
      .toBe('Existing sample entity saved through the metadata editor');
    const updated = readJson(path.join(solutionRoot, ...ENTITY_FILE.split('/')));
    expect(updated.description).toBe('Existing sample entity saved through the metadata editor');
    expect(updated.id).toBe(original.entity.id);
    for (const key of ['attributes', 'properties', 'sources', 'relationships', 'transformations']) {
      const actual = key === 'attributes' ? comparableAttributes(updated[key]) : updated[key];
      const expected = key === 'attributes' ? comparableAttributes(original.entity[key]) : original.entity[key];
      expect(actual, 'Existing entity ' + key + ' references').toEqual(expected);
    }
    await assertNoPendingChanges(page);
  });
}

async function editFunction(report, original) {
  const updatedCode = editedFunctionCode(original);
  await measureRequired(report, { operation: 'update-existing-function', entityType: 'Function', entity: 'DimCustomer.py', files: [FUNCTION_FILE, ENTITY_FILE] }, async () => {
    await selectModel(page, 'DimCustomer');
    await button(page, 'Transformations').click();
    const step = page.locator('.entity-transformations-table .value-row').first();
    await expect(step.getByTitle('Toggle code', { exact: true })).toBeVisible();
    await step.getByTitle('Toggle code', { exact: true }).click();
    await fillAndBlur(step.locator('textarea'), updatedCode);
  }, async () => {
    await waitFor(() => fs.readFileSync(path.join(solutionRoot, ...FUNCTION_FILE.split('/')), 'utf8').replace(/\r\n/g, '\n')).toBe(updatedCode);
    const entity = readJson(path.join(solutionRoot, ...ENTITY_FILE.split('/')));
    expect(entity.transformations).toEqual(original.entity.transformations);
    await expect(page.locator('.entity-transformations-table .value-row').first().locator('textarea')).toHaveValue(updatedCode);
    await assertNoPendingChanges(page);
  });
}

async function renameExistingFunction(report, original) {
  const oldFunctionFile = FUNCTION_FILE;
  const oldName = original.entity.transformations[0].name;
  const newName = 'transform_customer_dimension_compatibility';
  const newFunctionFile = oldFunctionFile.replace(/[^/]+\.py$/, newName + '.py');
  await measureRequired(report, {
    operation: 'rename-existing-function', entityType: 'Function', entity: oldName,
    files: [ENTITY_FILE, oldFunctionFile, newFunctionFile],
  }, async () => {
    await selectModel(page, 'DimCustomer');
    await button(page, 'Transformations').click();
    const step = page.locator('.entity-transformations-table .value-row').first();
    await fillAndBlur(step.locator('input').first(), newName);
  }, async () => {
    await waitFor(() => readJson(path.join(solutionRoot, ...ENTITY_FILE.split('/'))).transformations[0])
      .toMatchObject({ name: newName, function: { source: 'DimCustomer/' + newName + '.py' } });
    await waitFor(() => fs.readFileSync(path.join(solutionRoot, ...newFunctionFile.split('/')), 'utf8').replace(/\r\n/g, '\n'))
      .toBe(editedFunctionCode(original));
    await waitFor(() => fs.existsSync(path.join(solutionRoot, ...oldFunctionFile.split('/')))).toBe(false);
    await assertNoPendingChanges(page);
  });
  FUNCTION_FILE = newFunctionFile;
  original.entity.transformations = structuredClone(readJson(path.join(solutionRoot, ...ENTITY_FILE.split('/'))).transformations);
}

async function moveExistingEntityWithFunction(report, original) {
  const oldEntityFile = ENTITY_FILE;
  const oldFunctionFile = FUNCTION_FILE;
  const folder = '030-Curated/MasterData';
  const newEntityFile = 'Model/' + folder + '/DimCustomer.json';
  const newFunctionFile = 'Model/' + folder + '/DimCustomer/' + path.posix.basename(oldFunctionFile);
  await measureRequired(report, {
    operation: 'move-existing-entity-and-function', entityType: 'Model entity', entity: 'DimCustomer',
    files: [oldEntityFile, newEntityFile, oldFunctionFile, newFunctionFile],
    details: { from: '030-Curated/MasterData/Customer', to: folder },
  }, async () => {
    await selectModel(page, 'DimCustomer');
    await button(page.locator('.tree--model'), 'DimCustomer').click({ button: 'right' });
    await page.getByRole('menuitem', { name: /^Move to/ }).click();
    const dialog = page.getByRole('dialog', { name: 'Move entity', exact: true });
    await dialog.getByPlaceholder('No folder selected').fill(folder);
    await button(dialog, 'Move').click();
  }, async () => {
    const moved = path.join(solutionRoot, ...newEntityFile.split('/'));
    await waitFor(() => readJson(moved)).toMatchObject({ id: original.entity.id, name: 'DimCustomer' });
    await waitFor(() => fs.existsSync(path.join(solutionRoot, ...newFunctionFile.split('/')))).toBe(true);
    await waitFor(() => fs.existsSync(path.join(solutionRoot, ...oldEntityFile.split('/')))).toBe(false);
    await waitFor(() => fs.existsSync(path.join(solutionRoot, ...oldFunctionFile.split('/')))).toBe(false);
    expect(readJson(moved).transformations).toEqual(original.entity.transformations);
    expect(fs.readFileSync(path.join(solutionRoot, ...newFunctionFile.split('/')), 'utf8').replace(/\r\n/g, '\n'))
      .toBe(editedFunctionCode(original));
    await assertNoPendingChanges(page);
  });
  ENTITY_FILE = newEntityFile;
  FUNCTION_FILE = newFunctionFile;
  original.entity = readJson(path.join(solutionRoot, ...ENTITY_FILE.split('/')));
}

async function emptyBaseCollectionReloadCreate(report) {
  const file = 'Base/DataSources.json';
  const absolute = path.join(solutionRoot, ...file.split('/'));
  const dataSources = () => readJson(absolute).dataSources;
  await measureRequired(report, {
    operation: 'delete-last-base-item', entityType: 'Data Sources', entity: 'AdventureWorks', files: [file],
    details: 'The pinned sample references a placeholder secret that is intentionally unavailable offline.',
    expectedError: event => event.path === '/secrets/check' && event.status === 404,
  }, async () => {
    await page.getByRole('tab', { name: 'Base', exact: true }).click();
    await page.getByRole('textbox', { name: 'Filter base entities' }).fill('');
    await button(page.locator('.sidebar__scrollable'), 'Data Sources').click();
    const sourceRow = page.getByRole('table', { name: 'Base items', exact: true }).getByTitle('Adventure Works Demo Database', { exact: true });
    await sourceRow.hover();
    await page.getByLabel('Delete Adventure Works Demo Database', { exact: true }).click();
  }, async () => {
    await waitFor(() => readJson(absolute)).toEqual({ type: 'dataSources', dataSources: [] });
    await assertNoPendingChanges(page);
  });

  await measureRequired(report, {
    operation: 'reload-empty-base-collection', entityType: 'Data Sources', entity: 'DataSources.json', files: [file],
  }, async () => {
    const loaded = page.waitForResponse(response => new URL(response.url()).pathname === '/solution/full' &&
      response.request().method() === 'GET' && response.status() === 200, { timeout: 60_000 });
    await Promise.all([loaded, page.getByTitle('Reload', { exact: true }).click()]);
    await page.getByRole('tab', { name: 'Base', exact: true }).click();
    await page.getByRole('textbox', { name: 'Filter base entities' }).fill('');
    await button(page.locator('.sidebar__scrollable'), 'Data Sources').click();
  }, async () => {
    await expect(page.getByRole('table', { name: 'Base items', exact: true }).locator('.base-list-table__row')).toHaveCount(0);
    await expect(button(page.locator('.base-grid'), 'Add')).toBeVisible();
    const full = await page.evaluate(async () => {
      const response = await fetch(window.desktop.apiBase + '/solution/full');
      if (!response.ok) throw new Error('Full solution request failed: ' + response.status);
      return response.json();
    });
    expect(full.emptyBaseCollections ?? full.empty_base_collections).toEqual(expect.arrayContaining([
      expect.objectContaining({ entityType: 'dataSources' }),
    ]));
    expect((full.emptyBaseCollections ?? full.empty_base_collections)
      .find(collection => collection.entityType === 'dataSources')?.sourceFile.toLowerCase())
      .toBe('base/datasources.json');
    await assertNoPendingChanges(page);
  });

  await measureRequired(report, {
    operation: 'create-in-empty-base-collection', entityType: 'Data Sources', entity: 'DataSource1', files: [file],
  }, async () => {
    await button(page.locator('.base-grid'), 'Add').click();
  }, async () => {
    await waitFor(dataSources).toMatchObject([{ name: 'DataSource1', type: 'SQLServer' }]);
    expect(dataSources()).toHaveLength(1);
    await assertNoPendingChanges(page);
  });

  await measureRequired(report, {
    operation: 'rename-recreated-base-item', entityType: 'Data Sources', entity: 'DataSource1', files: [file],
  }, async () => {
    await fillAndBlur(field(page.locator('.base-editor'), 'Name *'), 'AdventureWorks');
  }, async () => {
    await waitFor(dataSources).toMatchObject([{ name: 'AdventureWorks', type: 'SQLServer' }]);
    expect(dataSources()).toHaveLength(1);
    await assertNoPendingChanges(page);
  });
}

async function correctAttributeTypeNameCollision(report, original) {
  const file = ATTRIBUTE_TYPES_FILE;
  const absolute = path.join(solutionRoot, ...file.split('/'));
  await measureRequired(report, {
    operation: 'rename-existing-colliding-attribute-type', entityType: 'Attribute Types', entity: 'EMail', files: [file],
    details: 'Rename the case-insensitive duplicate through the editor so the existing collection becomes valid.',
  }, async () => {
    await page.getByRole('tab', { name: 'Base', exact: true }).click();
    await page.getByRole('textbox', { name: 'Filter base entities' }).fill('');
    await button(page.locator('.sidebar__scrollable'), 'Attribute Types').click();
    const editor = page.locator('.base-editor');
    await page.getByRole('table', { name: 'Base items', exact: true }).getByTitle('EMail', { exact: true }).click();
    await fillAndBlur(field(editor, 'Name *'), 'email');
    const collisionError = page.getByRole('alert').filter({ hasText: 'Base autosave blocked' });
    await expect(collisionError).toContainText('Attribute Type names must be unique. Duplicates: email.');
    await fillAndBlur(field(editor, 'Name *'), 'ElectronicMail');
  }, async () => {
    await waitFor(() => readJson(absolute).attributeTypes.find(item => item.name === 'ElectronicMail'))
      .toMatchObject({ displayName: 'EMail', defaultType: 'string' });
    expect(readJson(absolute).attributeTypes.map(item => item.name)).toContain('email');
    expect(readJson(absolute).attributeTypes.map(item => item.name)).toContain('ElectronicMail');
    expect(readJson(absolute).attributeTypes.map(item => item.name)).not.toContain('EMail');
    await expect(page.getByRole('alert').filter({ hasText: 'Base autosave blocked' })).toHaveCount(0);
    await waitFor(() => readJson(absolute).attributeTypes.find(item => item.name === 'ElectronicMail'))
      .toMatchObject({ displayName: 'EMail', defaultType: 'string' });
    await assertNoPendingChanges(page);
  });
  original.attributeTypes = structuredClone(readJson(absolute).attributeTypes);
}

async function editFolder(report, original) {
  await measureRequired(report, { operation: 'update-existing-folder', entityType: 'Folder', entity: 'AdventureWorks', files: [FOLDER_FILE] }, async () => {
    await selectFolder(page, 'AdventureWorks');
    await fillAndBlur(page.getByPlaceholder('Optional description', { exact: true }),
      'Existing sample folder saved through the metadata editor');
  }, async () => {
    await waitFor(() => readJson(path.join(solutionRoot, ...FOLDER_FILE.split('/'))).folders[0]?.description)
      .toBe('Existing sample folder saved through the metadata editor');
    const folder = readJson(path.join(solutionRoot, ...FOLDER_FILE.split('/'))).folders[0];
    expect(folder).toMatchObject({
      id: original.folder.id,
      name: 'AdventureWorks',
      path: original.folder.path,
      description: 'Existing sample folder saved through the metadata editor',
      properties: original.folder.properties,
    });
    await assertNoPendingChanges(page);
  });
}

async function editSettings(report, original) {
  await measureRequired(report, { operation: 'update-solution-settings', entityType: 'Solution', entity: 'Databricks output path', files: [SOLUTION_FILE] }, async () => {
    await desktopMenu(app, 'Edit', 'Solution settings…');
    const dialog = page.getByRole('dialog', { name: 'Solution settings' });
    const target = dialog.getByRole('article', { name: 'databricks', exact: true });
    await target.getByLabel('Output path').fill(externalOutput);
    await button(dialog, 'Save settings').click();
    await expect(dialog).toBeHidden({ timeout: 30_000 });
  }, async () => {
    const expected = structuredClone(original.solution);
    expected.generatorTargets.find(target => target.name === 'databricks').outputPath = externalOutput;
    await waitFor(() => readJson(solution)).toEqual(expected);
    await assertNoPendingChanges(page);
  });
}

async function generate(report, targetName, outputRoot, operation, pendingEntityFile = null) {
  const panel = page.locator('.generator-panel');
  const outputPrefix = outputRoot === externalOutput
    ? 'external-output/'
    : 'solution/' + relativeFile(path.relative(solutionRoot, outputRoot)) + '/';
  const before = fileSnapshot();
  await button(page, 'Toggle generator').click();
  await measureRequired(report, { operation, entityType: 'Solution', entity: targetName, diagnostic: true }, async () => {
    const targetSelect = panel.getByRole('combobox').nth(0);
    await targetSelect.click();
    await page.getByRole('option', { name: targetName, exact: true }).click();
    if (pendingEntityFile) {
      await selectModel(page, 'DimCustomer');
      const description = page.getByPlaceholder('Describe this entity', { exact: true });
      await description.fill('Pending sample edit saved by generation');
      await expect(description).toHaveValue('Pending sample edit saved by generation');
    }
    await button(panel, 'Generate').click();
  }, async () => {
    await expect(button(panel, 'Generate')).toBeEnabled({ timeout: 180_000 });
    const log = panel.getByTestId('generator-log-output');
    await expect(log).not.toContainText('Error:');
    await expect(log).not.toContainText('Generation failed');
    await waitFor(() => fs.existsSync(outputRoot)).toBe(true);
    assertGeneratedOutput(targetName, outputRoot);
    const after = fileSnapshot();
    assertGenerationWrites(before, after, outputPrefix, pendingEntityFile ? [
      'solution/' + relativeFile(pendingEntityFile),
    ] : []);
    if (pendingEntityFile) {
      await waitFor(() => readJson(path.join(solutionRoot, ...pendingEntityFile.split('/'))).description)
        .toBe('Pending sample edit saved by generation');
    }
    await assertNoPendingChanges(page);
  });
  await button(panel, 'Close generator panel').click();
}

async function reload(report, original) {
  await measureRequired(report, { operation: 'reload', entityType: 'Solution', files: [] }, async () => {
    const loaded = page.waitForResponse(response => new URL(response.url()).pathname === '/solution/full' &&
      response.request().method() === 'GET' && response.status() === 200, { timeout: 60_000 });
    await Promise.all([loaded, page.getByTitle('Reload', { exact: true }).click()]);
    await verifyPersistedState(original);
  });
}

async function checkRestart(report, original) {
  await measureRequired(report, { operation: 'cold-reopen', entityType: 'Solution', files: [SOLUTION_FILE] }, async () => {
    await launch();
    await openSolutionInUi();
    await verifyPersistedState(original);
  });
}


function loadOriginalState() {
  const entity = readJson(path.join(solutionRoot, ...ENTITY_FILE.split('/')));
  const folder = readJson(path.join(solutionRoot, ...FOLDER_FILE.split('/'))).folders[0];
  return {
    solution: readJson(solution),
    entity: structuredClone(entity),
    functionCode: fs.readFileSync(path.join(solutionRoot, ...FUNCTION_FILE.split('/')), 'utf8'),
    folder: structuredClone(folder),
    attributeTypes: structuredClone(readJson(path.join(baseRoot, 'AttributeTypes.json')).attributeTypes),
    stringType: structuredClone(readJson(path.join(baseRoot, 'DataTypes.json')).dataTypes.find(item => item.name === 'string')),
  };
}

try {
  copyPinnedSolution();
  const fixture = fixtureForReport();
  const configuration = {
    runtime,
    suite: 'existing sample solution compatibility',
    initialModelEntities: fixture.entities.size,
    subjectLabel: 'sample solution entities',
    sampleSolutionCommit: SAMPLE_COMMIT,
    sampleSolution: SOLUTION_FILE,
  };
  report = createReport(directory, configuration, fixture, performance.now());
  const original = loadOriginalState();
  await launch();
  await openSolution('open-existing-sample-solution');
  await assertPersistedSample();

  await generate(report, 'databricks', defaultOutput, 'generate-unmodified-sample');
  const initialTargets = original.solution.generatorTargets;
  const outputForTarget = name => path.resolve(solutionRoot, initialTargets.find(target => target.name === name).outputPath);
  await generate(report, 'powerbi', outputForTarget('powerbi'), 'generate-powerbi-sample');
  await generate(report, 'docs', outputForTarget('docs'), 'generate-docs-sample');
  await editBaseItem(report, original);
  await editEntity(report, original);
  await editFunction(report, original);
  await renameExistingFunction(report, original);
  await moveExistingEntityWithFunction(report, original);
  await editFolder(report, original);
  await editSettings(report, original);
  await correctAttributeTypeNameCollision(report, original);
  assertPersistedCompatibilityState(original);
  await generate(report, 'databricks', externalOutput, 'generate-with-pending-changes', ENTITY_FILE);
  const pendingState = { ...original, expectedDescription: 'Pending sample edit saved by generation' };
  await reload(report, pendingState);
  await close();
  await checkRestart(report, pendingState);
  await generate(report, 'databricks', externalOutput, 'regenerate-after-restart');
  assertPersistedCompatibilityState(pendingState);
  await emptyBaseCollectionReloadCreate(report);
  await close();
} catch (error) {
  failure = error;
} finally {
  await close().catch(error => { failure = preserveFailure(failure, error, [], 'close'); });
  await fs.promises.rm(temp, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
    .catch(error => { failure = preserveFailure(failure, error, [], 'cleanup'); });
  if (report?.hasFailures && !failure) failure = new Error(report.failureSummary);
  if (failure) console.error(report?.redact(failure.message) ?? failure.message);
  try {
    report?.write(failure);
  } catch (error) {
    failure = preserveFailure(failure, error, [], 'report');
    console.error('Report creation failed: ' + (report?.redact(error.message) ?? error.message));
  }
  if (failure) process.exitCode = 1;
  console.log('Metadata artifacts: ' + directory);
}

async function assertPersistedSample() {
  await expect(page.locator('.worktab__dot')).toHaveCount(0);
  await expect(page.getByPlaceholder('Entity name', { exact: true })).toHaveValue('DimCustomer');
  await expect(page.getByPlaceholder('Describe this entity', { exact: true }))
    .toHaveValue('Customer dimension with personal and address information');
  const descriptor = readJson(solution);
  expect(descriptor.basePath).toBe('base');
  expect(descriptor.modelPath).toBe('model');
  expect(descriptor.generatorTargets.map(target => target.name)).toEqual(['databricks', 'powerbi', 'docs']);
  const entity = readJson(path.join(solutionRoot, ...ENTITY_FILE.split('/')));
  expect(entity.sources.length).toBeGreaterThan(0);
  expect(entity.transformations).toHaveLength(1);
  expect(entity.attributes.some(attribute => attribute.attributeType === 'ID')).toBe(true);
}
