import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { expect } from '@playwright/test';
import { pinnedPython } from '../desktop-workspace-test-support.mjs';
import { entityFile, readJson } from './fixture.mjs';
import { button, choose, field, fillAndBlur, modelNavigation, selectFolder, selectModel, waitFor } from './ui.mjs';

const exec = promisify(execFile);
const conflict = pattern => event => event.status === 409 && pattern.test(event.path);
const saveFailed = page => page.locator('.sidebar__save-pill--failed');
const description = page => page.getByPlaceholder('Describe this entity', { exact: true });

export function configureTransactionFault(temp, solution) {
  const armed = path.join(temp, 'transaction-action.txt');
  const marker = path.join(temp, 'transaction-milestone.json');
  fs.copyFileSync(path.join(import.meta.dirname, 'transaction_fault.py'), path.join(temp, 'transaction_fault.py'));
  return {
    marker,
    journal: '.' + path.basename(solution) + '.save-journal',
    backendEnv: {
      PYTHONPATH: temp,
      DATAM8_BACKEND_MODULE: 'transaction_fault',
      DATAM8_METADATA_FAULT_CONTROL: armed,
      DATAM8_METADATA_FAULT_MARKER: marker,
      DATAM8_METADATA_FAULT_SOLUTION: solution,
    },
    arm(action) {
      fs.rmSync(marker, { force: true });
      fs.writeFileSync(armed, action);
    },
  };
}

async function verifyConflict(page, responsePromise, file, externalBytes) {
  const response = await responsePromise;
  const error = await response.json();
  expect(error.code).toBe('conflict');
  expect(error.details.files.map(file => path.normalize(file))).toContain(path.normalize(file));
  expect(fs.readFileSync(file)).toEqual(externalBytes);
  await expect(saveFailed(page)).toBeVisible();
  await expect(page.locator('.worktab--active .worktab__dot')).toBeVisible();
}

async function modelConflict(harness, entity, source, suffix) {
  const { page, fixture, model, report, restart } = harness;
  const file = path.join(fixture.root, entityFile(entity));
  const external = 'External ' + suffix;
  const draft = 'Retained editor draft from ' + suffix;
  await selectModel(page, entity.name);
  let response, externalBytes;
  await report.measure({
    ...model.descriptor('conflict-' + suffix, entity), diagnostic: true, expectedError: conflict(/^\/model\/save$/),
  }, async () => {
    await source(file, external);
    externalBytes = fs.readFileSync(file);
    response = page.waitForResponse(response => new URL(response.url()).pathname === '/model/save' && response.status() === 409);
    await fillAndBlur(description(page), draft);
  }, async () => {
    await verifyConflict(page, response, file, externalBytes);
    await expect(description(page)).toHaveValue(draft);
  });
  entity.description = external;
  const recovered = await restart('recover-' + suffix);
  await selectModel(recovered, entity.name);
  await expect(description(recovered)).toHaveValue(external);
  await harness.makeModel(recovered).update(entity, 'Reapplied after ' + suffix);
}

async function functionConflict(page, fixture, model, report, restart) {
  const entity = fixture.entities.get('Customer');
  const codeFile = 'Model/' + entity.folder + '/shared.py';
  const file = path.join(fixture.root, codeFile);
  await selectModel(page, entity.name);
  await button(page, 'Transformations').click();
  const first = page.locator('.entity-transformations-table .value-row').first();
  await first.getByTitle('Toggle code', { exact: true }).click();
  const draft = '# Unsaved Function editor draft\n';
  const external = Buffer.from('# Independently edited Python file\n');
  let response;
  await report.measure({
    ...model.descriptor('conflict-external-python', entity, [codeFile]), diagnostic: true, expectedError: conflict(/^\/functions\//),
  }, async () => {
    fs.writeFileSync(file, external);
    response = page.waitForResponse(response => new URL(response.url()).pathname.startsWith('/functions/') && response.status() === 409);
    await fillAndBlur(first.locator('textarea'), draft);
  }, async () => {
    await verifyConflict(page, response, file, external);
    await expect(first.locator('textarea')).toHaveValue(draft);
  });

  page = await restart('recover-python');
  await selectModel(page, entity.name);
  await button(page, 'Transformations').click();
  const recovered = page.locator('.entity-transformations-table .value-row').first();
  await recovered.getByTitle('Toggle code', { exact: true }).click();
  await expect(recovered.locator('textarea')).toHaveValue(external.toString('utf8'));
  const corrected = '# Reapplied after loading external Function\n';
  await report.measure({
    ...model.descriptor('reapply-python', entity, [entityFile(entity), codeFile]), diagnostic: true,
  }, () => fillAndBlur(recovered.locator('textarea'), corrected),
  () => waitFor(() => fs.readFileSync(file, 'utf8')).toBe(corrected));
  return page;
}

async function functionCreateCollision(page, fixture, model, report) {
  const entity = fixture.entities.get('Customer');
  const file = path.join(fixture.root, 'Model', entity.folder, 'shared.py');
  await selectModel(page, entity.name);
  await button(page, 'Transformations').click();
  const step = page.locator('.entity-transformations-table .value-row').last();
  await report.measure({ ...model.descriptor('prepare-collision', entity), diagnostic: true }, async () => {
    await button(page, 'Add Step').click();
    await fillAndBlur(step.locator('input').first(), 'shared');
  }, () => waitFor(() => model.read(entity).transformations.at(-1)?.name).toBe('shared'));
  const before = fs.readFileSync(file);
  await report.measure({
    ...model.descriptor('function-create-collision', entity, []), diagnostic: true,
    expectedError: event => event.status === 409 && event.path === '/functions/' + entity.id,
  }, () => choose(page, step.getByRole('combobox'), 'function'), async () => {
    await expect(page.getByText('Function creation failed', { exact: true })).toBeVisible();
    expect(fs.readFileSync(file)).toEqual(before);
    expect(model.read(entity).transformations.at(-1).kind).toBe('builtin');
  });
  await report.measure({ ...model.descriptor('discard-collision-step', entity), diagnostic: true },
    () => step.getByTitle('Remove', { exact: true }).click(),
    () => waitFor(() => model.read(entity).transformations.length).toBe(2));
}

async function moveCollisions(page, fixture, report, makeModel, restart) {
  let model = makeModel(page);
  const original = fixture.entities.get('Customer');
  const occupied = path.join(fixture.root, entityFile(original));
  const sibling = await model.create('CollisionEntity', original.folder);
  const source = path.join(fixture.root, entityFile(sibling));
  const before = [source, occupied].map(file => fs.readFileSync(file));
  await report.measure({
    ...model.descriptor('entity-move-collision', sibling, []), diagnostic: true,
    expectedError: conflict(/^\/entities\/rename$/),
  }, () => fillAndBlur(page.getByPlaceholder('Entity name', { exact: true }), original.name), async () => {
    await expect(saveFailed(page)).toBeVisible();
    await expect(page.getByPlaceholder('Entity name', { exact: true })).toHaveValue(original.name);
    expect([source, occupied].map(file => fs.readFileSync(file))).toEqual(before);
  });

  page = await restart('recover-entity-collision');
  model = makeModel(page);
  await model.remove(sibling);

  await modelNavigation(page);
  const core = button(page.locator('.tree--model'), 'Core');
  if (!await core.locator('.chevron--open').count()) await core.locator('.chevron').click();
  await selectFolder(page, 'Primary');
  const folder = field(page, 'Folder Name');
  await report.measure({ operation: 'folder-move-collision', entityType: 'Folder', entity: 'Primary', diagnostic: true },
    () => fillAndBlur(folder, 'Archive'), async () => {
      await expect(saveFailed(page)).toBeVisible();
      await expect(folder).toHaveValue('Archive');
      for (const [location, id] of fixture.folderIds) {
        expect(readJson(path.join(fixture.root, 'Model', location, '.properties.json')).folders[0]?.id).toBe(id);
      }
    });
  page = await restart('recover-folder-collision');
  model = makeModel(page);
  await selectModel(page, original.name);
  await button(page, 'Transformations').click();
  const step = page.locator('.entity-transformations-table .value-row').last();
  const candidate = 'Model/' + original.folder + '/CollisionFunction.py';
  const shared = path.join(fixture.root, 'Model', original.folder, 'shared.py');
  await report.measure({
    ...model.descriptor('prepare-function-move', original, [entityFile(original), candidate]), diagnostic: true,
  }, async () => {
    await button(page, 'Add Step').click();
    await fillAndBlur(step.locator('input').first(), 'CollisionFunction');
    await choose(page, step.getByRole('combobox'), 'function');
  }, () => waitFor(() => model.read(original).transformations.at(-1)?.function?.source).toBe('CollisionFunction.py'));
  const protectedFiles = [shared, path.join(fixture.root, candidate)];
  const protectedBytes = protectedFiles.map(file => fs.readFileSync(file));
  await report.measure({
    ...model.descriptor('function-move-collision', original, []), diagnostic: true,
    expectedError: conflict(/^\/functions\/.*\/move$/),
  }, () => fillAndBlur(step.locator('input').first(), 'shared'), async () => {
    await expect(saveFailed(page)).toBeVisible();
    expect(protectedFiles.map(file => fs.readFileSync(file))).toEqual(protectedBytes);
    expect(model.read(original).transformations.at(-1).name).toBe('CollisionFunction');
  });
  return restart('recover-function-move');
}

async function renamePropertyValue(page, value) {
  await page.getByRole('tab', { name: 'Base', exact: true }).click();
  await page.getByRole('textbox', { name: 'Filter base entities' }).fill('');
  await button(page.locator('.sidebar__scrollable'), 'Property Values').click();
  await page.getByRole('table', { name: 'Base items' }).getByTitle('Silver', { exact: true }).click();
  await fillAndBlur(field(page.locator('.base-editor'), 'Value Name *'), value);
}

async function referenceConflict(page, fixture, report, restart) {
  const referenced = fixture.entities.get('Fixture0002');
  const relative = entityFile(referenced);
  const target = path.join(fixture.root, relative);
  const values = path.join(fixture.root, 'Base/PropertyValues.json');
  const originalValues = fs.readFileSync(values);
  const external = 'Concurrent update during property refactor';
  let response, externalBytes;
  await report.measure({
    operation: 'conflict-reference-refactor', entityType: 'Property Value', entity: 'Tier/Silver',
    diagnostic: true, files: [relative], expectedError: conflict(/^\/(?:entities\/(?:move|rename)|model\/save)$/),
  }, async () => {
    fs.writeFileSync(target, JSON.stringify({ ...readJson(target), description: external }, null, 2) + '\n');
    externalBytes = fs.readFileSync(target);
    response = page.waitForResponse(response => response.status() === 409);
    await renamePropertyValue(page, 'RejectedValue');
  }, async () => {
    const error = await (await response).json();
    expect(error.code).toBe('conflict');
    await expect(saveFailed(page)).toBeVisible();
    expect(fs.readFileSync(target)).toEqual(externalBytes);
    expect(fs.readFileSync(values)).toEqual(originalValues);
    await expect(field(page.locator('.base-editor'), 'Value Name *')).toHaveValue('RejectedValue');
  });
  referenced.description = external;
  return restart('recover-reference-conflict');
}

async function transaction(page, fixture, report, fault, restart, action) {
  const valueFile = 'Base/PropertyValues.json';
  const referenceFile = entityFile(fixture.entities.get('Fixture0002'));
  const journal = path.join(fixture.root, fault.journal);
  const originals = new Map([valueFile, referenceFile].map(file => [
    path.join(fixture.root, file), fs.readFileSync(path.join(fixture.root, file)),
  ]));
  const interrupt = action === 'interrupt';
  await report.measure({
    operation: action + '-multi-file-save', entityType: 'Property Value', entity: 'Tier/Silver',
    diagnostic: true, files: [valueFile, referenceFile, ...(interrupt ? [fault.journal] : [])],
    expectedError: event => event.path === '/model/save' && (interrupt ? !!event.failure : event.status === 500),
  }, async () => {
    fault.arm(action);
    await renamePropertyValue(page, 'UncommittedValue');
  }, async () => {
    await waitFor(() => readJson(fault.marker)?.files?.map(file => path.normalize(file)))
      .toEqual(expect.arrayContaining([...originals.keys()].map(file => path.normalize(file))));
    await expect(saveFailed(page)).toBeVisible();
    expect(fs.existsSync(journal)).toBe(interrupt);
    if (interrupt) {
      const first = path.normalize(readJson(fault.marker).file);
      expect(originals.has(first)).toBe(true);
      expect(fs.readFileSync(first)).not.toEqual(originals.get(first));
    } else {
      for (const [file, content] of originals) expect(fs.readFileSync(file)).toEqual(content);
    }
  });

  const reopened = await restart('recover-' + action, interrupt ? [valueFile, referenceFile, fault.journal] : []);
  expect(fs.existsSync(journal)).toBe(false);
  for (const [file, content] of originals) expect(fs.readFileSync(file)).toEqual(content);
  return reopened;
}

export async function persistenceRecovery({ page, fixture, report, fault, restart, makeModel }) {
  const customer = fixture.entities.get('Customer');
  const cliInput = path.join(path.dirname(fixture.root), 'cli-patch.json');
  const cliUpdate = async (_file, external) => {
    fs.writeFileSync(cliInput, JSON.stringify({ description: external }));
    const { stdout } = await exec(pinnedPython, [
      '-m', 'datam8', 'update', 'modelEntities/' + customer.folder + '/' + customer.name,
      '-s', fixture.solution, '--file', cliInput, '--json',
    ], { windowsHide: true, timeout: 30_000 });
    expect(JSON.parse(stdout).ok).toBe(true);
  };
  const recover = async (...args) => {
    page = await restart(...args);
    return page;
  };
  const harness = () => ({ page, fixture, report, restart: recover, makeModel, model: makeModel(page) });
  await modelConflict(harness(), customer, cliUpdate, 'concurrent-cli');
  await modelConflict(harness(), fixture.entities.get('Fixture0001'), async (file, external) => {
    fs.writeFileSync(file, JSON.stringify({ ...readJson(file), description: external }, null, 2) + '\n');
  }, 'external-json');
  await functionConflict(page, fixture, makeModel(page), report, recover);
  await functionCreateCollision(page, fixture, makeModel(page), report);
  await moveCollisions(page, fixture, report, makeModel, recover);
  await referenceConflict(page, fixture, report, recover);
  await transaction(page, fixture, report, fault, recover, 'rollback');
  await transaction(page, fixture, report, fault, recover, 'interrupt');

  await modelNavigation(page);
  await report.measure({
    operation: 'resume-after-recovery', entityType: 'Property Value', entity: 'Tier/Silver', diagnostic: true,
    files: ['Base/PropertyValues.json', entityFile(fixture.entities.get('Fixture0002'))],
  }, () => renamePropertyValue(page, 'RecoveredValue'), () => waitFor(() =>
    makeModel(page).read(fixture.entities.get('Fixture0002')).properties[0]?.value).toBe('RecoveredValue'));
}
