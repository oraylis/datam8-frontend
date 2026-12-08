import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { expect } from '@playwright/test';
import { backendPids, launchDesktopWorkspace, pinnedPython, selectSolutionFile } from './desktop-workspace-test-support.mjs';
import { baseLifecycle } from './metadata-tests/base-lifecycle.mjs';
import { assertPersistedModel, createMetadataFixture, entityFile, profiles, readJson, validateOnDisk } from './metadata-tests/fixture.mjs';
import { modelLifecycle } from './metadata-tests/model-lifecycle.mjs';
import { createReport } from './metadata-tests/report.mjs';
import { rapidEdits, stressMetadata } from './metadata-tests/stress.mjs';
import { button, modelActions, modelNavigation, selectModel, waitFor } from './metadata-tests/ui.mjs';

const { values } = parseArgs({
  options: {
    profile: { type: 'string', default: 'small' },
    mode: { type: 'string', default: 'lifecycle' },
    seed: { type: 'string', default: '63829' },
    operations: { type: 'string' },
    editing: { type: 'string', default: 'mixed' },
    'keep-failed-solution': { type: 'boolean', default: false },
  },
});
if (!Object.hasOwn(profiles, values.profile)) throw new Error('Choose profile small, medium or large.');
if (!['lifecycle', 'stress'].includes(values.mode)) throw new Error('Choose mode lifecycle or stress.');
if (!['sequential', 'rapid', 'mixed'].includes(values.editing)) throw new Error('Choose editing sequential, rapid or mixed.');
const size = profiles[values.profile];
const seed = Number(values.seed);
const operations = values.operations === undefined ? size.operations : Number(values.operations);
if (!/^\d+$/.test(values.seed) || !Number.isInteger(seed) || seed < 0 || seed > 0xffff_ffff) {
  throw new Error('Seed must be an unsigned 32-bit integer.');
}
if (values.operations !== undefined && (!/^\d+$/.test(values.operations) || !Number.isSafeInteger(operations) || operations < 1)) {
  throw new Error('Operations must be a positive integer.');
}
if (values.mode === 'lifecycle' && values.operations !== undefined) throw new Error('Use --operations with --mode stress.');
if (!fs.existsSync(pinnedPython)) throw new Error('Prepare the pinned Generator with uv sync --frozen --all-extras in submodules/datam8-generator.');

const configuration = {
  profile: values.profile,
  mode: values.mode,
  editing: values.mode === 'stress' ? values.editing : null,
  operations: values.mode === 'stress' ? operations : null,
  initialModelEntities: size.entities,
  initialAttributesPerEntity: size.attributes,
  seed,
};

const runStarted = performance.now();
const artifacts = path.resolve(import.meta.dirname, '../artifacts/desktop-metadata-results');
fs.mkdirSync(artifacts, { recursive: true });
const directory = fs.mkdtempSync(path.join(artifacts, values.mode + '-' + values.profile + '-'));
const tempRoot = fs.realpathSync.native(os.tmpdir());
const temp = fs.mkdtempSync(path.join(tempRoot, 'datam8-metadata-'));
if (path.dirname(temp) !== tempRoot) throw new Error('Unexpected temporary directory.');

let app, page, fixture, report, failure, tracing;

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
  // Timings include Playwright actions. These timeouts only bound fixture failures.
  page.setDefaultTimeout(15_000);
  const port = await page.evaluate(() => new URL(window.desktop.apiBase).port);
  await report.attach(page, port);
  tracing = true;
}

async function open(operation) {
  await selectSolutionFile(app, fixture.solution);
  await report.measure({ operation, entityType: 'Solution' }, async () => {
    await page.getByTitle('Open', { exact: true }).click();
    await expect.poll(() => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getTitle()),
      { timeout: 70_000 }).toContain(fixture.solution);
    await expect(page.getByRole('heading', { name: /Starting backend|Opening solution/ })).toHaveCount(0, { timeout: 30_000 });
    await selectModel(page, 'Customer');
  }, async () => {
    const customer = fixture.entities.get('Customer');
    await expect(page.getByPlaceholder('Describe this entity', { exact: true })).toHaveValue(customer.description);
  });
}

async function checkpoint(label) {
  await expect(page.locator('.worktab__dot')).toHaveCount(0);
  await assertPersistedModel(page, fixture);
  expect(report.events, 'Unexpected backend failures or renderer exceptions').toEqual([]);
  await report.sampleMemory(app, label);
}

async function reload() {
  await report.measure({ operation: 'reload', entityType: 'Solution' }, async () => {
    const loaded = page.waitForResponse(response => new URL(response.url()).pathname === '/solution/full' &&
      response.request().method() === 'GET' && response.status() === 200, { timeout: 60_000 });
    await Promise.all([loaded, page.getByTitle('Reload', { exact: true }).click()]);
    await selectModel(page, 'Customer');
  }, () => expect(page.getByPlaceholder('Describe this entity', { exact: true })).toHaveValue(fixture.entities.get('Customer').description));
}

async function duplicateNameConflict() {
  const entity = fixture.entities.get('Customer');
  const dialog = page.getByRole('dialog', { name: 'Create Model Entity' });
  await report.measure({ operation: 'reject-duplicate', entityType: 'model', entity: entity.name }, async () => {
    await modelNavigation(page);
    await page.getByTitle('Add Entity', { exact: true }).click();
    await dialog.getByPlaceholder('EntityName', { exact: true }).fill(entity.name);
    await dialog.getByPlaceholder('No folder selected').fill(entity.folder);
    await button(dialog, 'Next').click();
  }, async () => {
    await expect(dialog.getByText('Entity already exists in this location.', { exact: true })).toBeVisible();
    await expect(dialog.getByPlaceholder('EntityName', { exact: true })).toHaveValue(entity.name);
    await button(dialog, 'Cancel').click();
  });
}

async function generate() {
  const file = path.join(fixture.externalOutput, 'hello.txt');
  await page.getByRole('button', { name: 'Toggle generator' }).click();
  const panel = page.locator('.generator-panel');
  await report.measure({ operation: 'generate', entityType: 'Solution', files: ['external-output/hello.txt'] }, async () => {
    await button(panel, 'Generate').click();
    await expect(button(panel, 'Generate')).toBeEnabled({ timeout: 60_000 });
  }, () => waitFor(() => fs.readFileSync(file, 'utf8').trim(), file).toBe('Hello world'));
  await button(panel, 'Close generator panel').click();
}

async function close() {
  const pids = await backendPids(app);
  try {
    await report.stopTrace(page, false);
  } finally {
    tracing = false;
  }
  await app.close();
  page = undefined;
  app = undefined;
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

try {
  fixture = createMetadataFixture(temp, size);
  report = createReport(directory, configuration, fixture, runStarted);
  await launch();
  await open('open');
  await checkpoint('opened');

  const model = modelActions(page, fixture, report);
  if (configuration.mode === 'lifecycle') {
    await baseLifecycle(page, fixture, report);
    await checkpoint('base');
    await duplicateNameConflict();
    await modelLifecycle(page, fixture, model, report);
    const entities = [fixture.entities.get('Customer'), fixture.entities.get('Fixture0001')];
    await rapidEdits(page, model, report, entities, [0, 1, 0, 1].map((index, i) => ({
      entity: entities[index], description: 'Lifecycle tab edit ' + (i + 1),
    })));
  } else {
    await stressMetadata(page, fixture, model, report, configuration, checkpoint);
  }
  await checkpoint('edited');
  await generate();
  await reload();
  await checkpoint('reloaded');
  await close();

  await launch();
  await open('reopen');
  await checkpoint('reopened');
  await validateOnDisk(fixture.solution);
  await close();
} catch (error) {
  failure = error;
  if (page && !page.isClosed()) {
    await page.screenshot({ path: path.join(directory, 'failure.png'), timeout: 5_000 }).catch(() => {});
    if (tracing) await report.stopTrace(page, true).catch(traceError => {
      report.events.push({ type: 'trace-error', message: traceError.message });
    });
  }
  if (fixture && values['keep-failed-solution']) {
    const copy = path.join(directory, 'solution');
    fs.cpSync(fixture.root, copy, { recursive: true });
    const descriptorFile = path.join(copy, path.basename(fixture.solution));
    const descriptor = readJson(descriptorFile);
    descriptor.generatorTargets[0].outputPath = 'Output/reproduced';
    fs.writeFileSync(descriptorFile, JSON.stringify(descriptor, null, 2) + '\n');
  }
  process.exitCode = 1;
} finally {
  await app?.close().catch(error => {
    failure ??= error;
    process.exitCode = 1;
  });
  try {
    report?.write(failure);
    if (failure) console.error(report?.redact(failure.message) ?? failure.message);
    console.log('Metadata artifacts: ' + directory);
  } finally {
    await fs.promises.rm(temp, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
}
