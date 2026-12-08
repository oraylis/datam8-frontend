import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { createRequire } from 'node:module';
import { expect } from '@playwright/test';
import { backendPids, launchDesktopWorkspace, pinnedPython, selectSolutionFile } from './desktop-workspace-test-support.mjs';
import { baseLifecycle } from './metadata-tests/base-lifecycle.mjs';
import { assertPersistedModel, createMetadataFixture, entityFile, profiles, readJson, validateOnDisk } from './metadata-tests/fixture.mjs';
import { modelLifecycle } from './metadata-tests/model-lifecycle.mjs';
import { preserveFailure } from './metadata-tests/measurements.mjs';
import { interleavedEditorSaves } from './metadata-tests/rapid-lifecycle.mjs';
import { configureTransactionFault, persistenceRecovery } from './metadata-tests/recovery.mjs';
import { solutionLifecycle } from './metadata-tests/solution-lifecycle.mjs';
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
if (!['lifecycle', 'stress', 'recovery'].includes(values.mode)) throw new Error('Choose mode lifecycle, stress or recovery.');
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
if (values.mode !== 'stress' && values.operations !== undefined) throw new Error('Use --operations with --mode stress.');
if (!fs.existsSync(pinnedPython)) throw new Error('Prepare the pinned Generator with uv sync --frozen --all-extras in submodules/datam8-generator.');

const repo = path.resolve(import.meta.dirname, '..');
const revision = cwd => execFileSync('git', ['rev-parse', 'HEAD'], { cwd, encoding: 'utf8' }).trim();
const runtime = {
  frontend: revision(repo),
  frontendPrHead: process.env.DATAM8_METADATA_PR_HEAD || null,
  generator: revision(path.join(repo, 'submodules/datam8-generator')),
  model: revision(path.join(repo, 'submodules/datam8-generator/datam8-model')),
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

const configuration = {
  runtime,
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

let app, page, fixture, report, failure, tracing, fault, model;
const diagnostics = [];

async function launch() {
  ({ app, page } = await launchDesktopWorkspace(path.join(temp, 'Profile'), {
    backendEnv: {
      DATAM8_BACKEND_MODULE: 'datam8',
      PYTHONPATH: '',
      PYTHONHOME: '',
      PYTHONNOUSERSITE: '1',
      PYTHONDONTWRITEBYTECODE: '1',
      ...fault?.backendEnv,
    },
    onLaunch: report.captureProcess,
  }));
  expect(fs.realpathSync.native(await app.evaluate(({ app }) => app.getPath('userData'))))
    .toBe(fs.realpathSync.native(path.join(temp, 'Profile')));
  // Timings include Playwright actions. These timeouts only bound fixture failures.
  page.setDefaultTimeout(15_000);
  const port = await page.evaluate(() => new URL(window.desktop.apiBase).port);
  await report.attach(page, port);
  model = modelActions(page, fixture, report);
  tracing = true;
}

async function open(operation, files = []) {
  await selectSolutionFile(app, fixture.solution);
  await report.measure({ operation, entityType: 'Solution', files, diagnostic: configuration.mode === 'recovery' }, async () => {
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
  report.assertUnchangedFiles();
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

async function generate({ withDraft = false } = {}) {
  const file = path.join(fixture.externalOutput, 'hello.txt');
  await page.getByRole('button', { name: 'Toggle generator' }).click();
  const panel = page.locator('.generator-panel');
  const customer = fixture.entities.get('Customer');
  const draft = 'Saved through the generator barrier';
  const persisted = [];
  const onResponse = response => {
    const route = new URL(response.url()).pathname;
    if (response.ok() && response.request().method() === 'POST' && route === '/model/save') persisted.push(route);
  };
  page.on('response', onResponse);
  try {
    await report.measure({
      operation: withDraft ? 'generate-with-pending-edit' : 'generate', entityType: 'Solution',
      files: ['external-output/hello.txt', 'external-output/customer-description.txt', ...(withDraft ? [entityFile(customer)] : [])],
    }, async () => {
      if (withDraft) {
        await selectModel(page, 'Customer');
        await page.getByPlaceholder('Describe this entity', { exact: true }).fill(draft);
      }
      await button(panel, 'Generate').click();
    }, async () => {
      await waitFor(() => fs.readFileSync(file, 'utf8').trim(), file).toBe('Hello world');
      await expect(button(panel, 'Generate')).toBeEnabled({ timeout: 60_000 });
      await waitFor(() => fs.readFileSync(path.join(fixture.externalOutput, 'customer-description.txt'), 'utf8').trim())
        .toBe('Hello ' + (withDraft ? draft : customer.description));
      report.confirmPersistence();
      if (withDraft) {
        expect(persisted).toEqual(['/model/save']);
        expect(readJson(path.join(fixture.root, entityFile(customer))).description).toBe(draft);
        customer.description = draft;
      }
    });
  } finally {
    page.off('response', onResponse);
  }
  await button(panel, 'Close generator panel').click();
}

async function close() {
  const pids = await backendPids(app);
  try {
    await report.stopTrace(page, report.hasFailures || Boolean(failure));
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

async function restart(operation, files) {
  await close();
  await launch();
  await open(operation, files);
  try {
    await checkpoint(operation);
  } catch (error) {
    report.recordFailure('Checkpoint after ' + operation + ': ' + error.message);
    report.rebaseline();
  }
  return page;
}

async function restoreAfterFailure(label) {
  if (app && page && !page.isClosed()) await close();
  else {
    await app?.close();
    app = undefined;
    page = undefined;
    tracing = false;
  }
  await launch();
  await selectSolutionFile(app, fixture.solution);
  await page.getByTitle('Open', { exact: true }).click();
  await expect.poll(() => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getTitle()),
    { timeout: 70_000 }).toContain(fixture.solution);
  await selectModel(page, 'Customer');
  report.rebaseline();
  diagnostics.push({ phase: 'restore-after-' + label, result: 'reopened the fixture solution' });
}

async function runPhase(label, action) {
  try {
    await action();
  } catch (error) {
    const message = 'Phase ' + label + ': ' + error.message;
    report.recordFailure(message);
    failure = preserveFailure(failure, new Error(message), diagnostics, label);
    try {
      await restoreAfterFailure(label);
    } catch (restoreError) {
      const restoreMessage = 'Restore after ' + label + ' failed: ' + restoreError.message;
      report.recordFailure(restoreMessage);
      failure = preserveFailure(failure, new Error(restoreMessage), diagnostics, 'restore-' + label);
    }
  }
}

try {
  fixture = createMetadataFixture(temp, size);
  if (configuration.mode === 'recovery') fault = configureTransactionFault(temp, fixture.solution);
  report = createReport(directory, configuration, fixture, runStarted);
  await launch();
  await runPhase('initial-open', async () => {
    await open('open');
    await checkpoint('opened');
  });

  if (configuration.mode === 'lifecycle') {
    await runPhase('solution-lifecycle', () => solutionLifecycle(app, page, fixture, report));
    await runPhase('base-lifecycle', () => baseLifecycle(page, fixture, report));
    await runPhase('base-checkpoint', () => checkpoint('base'));
    await runPhase('duplicate-name-conflict', duplicateNameConflict);
    await runPhase('model-lifecycle', () => modelLifecycle(page, fixture, model, report));
    const entities = [fixture.entities.get('Customer'), fixture.entities.get('Fixture0001')];
    await runPhase('lifecycle-rapid-edits', () => rapidEdits(page, model, report, entities, [0, 1, 0, 1].map((index, i) => ({
      entity: entities[index], description: 'Lifecycle tab edit ' + (i + 1),
    }))));
  } else if (configuration.mode === 'recovery') {
    await runPhase('persistence-recovery', () => persistenceRecovery({
      page, fixture, report, fault, restart,
      makeModel: currentPage => modelActions(currentPage, fixture, report),
    }));
  } else {
    if (configuration.editing === 'rapid') {
      await runPhase('interleaved-editor-saves', () => interleavedEditorSaves(page, fixture, model, report));
    }
    await runPhase('stress-metadata', () => stressMetadata(page, fixture, model, report, configuration, checkpoint, reload));
  }
  await runPhase('edited-checkpoint', () => checkpoint('edited'));
  await runPhase('generator', () => generate({ withDraft: configuration.mode === 'lifecycle' || configuration.editing === 'rapid' }));
  await runPhase('reload', reload);
  await runPhase('reloaded-checkpoint', () => checkpoint('reloaded'));
  if (app) await close();

  await runPhase('cold-reopen', async () => {
    await launch();
    await open('reopen');
    await checkpoint('reopened');
    await validateOnDisk(fixture.solution);
  });
  if (app) await close();
} catch (error) {
  failure = error;
  if (page && !page.isClosed()) {
    await page.screenshot({ path: path.join(directory, 'failure.png'), timeout: 5_000 })
      .catch(error => { failure = preserveFailure(failure, error, diagnostics, 'screenshot'); });
    if (tracing) await report.stopTrace(page, true)
      .catch(error => { failure = preserveFailure(failure, error, diagnostics, 'trace'); });
  }
  if (fixture && values['keep-failed-solution']) {
    try {
      const copy = path.join(directory, 'solution');
      fs.cpSync(fixture.root, copy, { recursive: true });
      const descriptorFile = path.join(copy, path.basename(fixture.solution));
      const descriptor = readJson(descriptorFile);
      descriptor.generatorTargets[0].outputPath = 'Output/reproduced';
      fs.writeFileSync(descriptorFile, JSON.stringify(descriptor, null, 2) + '\n');
    } catch (error) {
      failure = preserveFailure(failure, error, diagnostics, 'copy-fixture');
    }
  }
} finally {
  await app?.close().catch(error => { failure = preserveFailure(failure, error, diagnostics, 'close'); });
  await fs.promises.rm(temp, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
    .catch(error => { failure = preserveFailure(failure, error, diagnostics, 'cleanup'); });
  if (report?.hasFailures && !failure) failure = new Error(report.failureSummary);
  const cleanMessage = message => report?.redact(message) ?? message;
  if (failure) console.error(cleanMessage(failure.message));
  try {
    report?.write(failure, diagnostics);
  } catch (error) {
    failure = preserveFailure(failure, error, diagnostics, 'report');
    console.error('Report creation failed: ' + cleanMessage(error.message));
  }
  if (failure) process.exitCode = 1;
  console.log('Metadata artifacts: ' + directory);
}
