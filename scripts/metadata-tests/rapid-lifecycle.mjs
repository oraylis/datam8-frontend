import fs from 'node:fs';
import path from 'node:path';
import { expect } from '@playwright/test';
import { entityFile, fixturePath } from './fixture.mjs';
import {
  attributeRows, button, choose, fillAndBlur, findAttributeRow, measureRequired,
  modelNavigation, selectModel, switchModelTab, waitFor,
} from './ui.mjs';

export async function rapidEdits(page, model, report, entities, edits) {
  for (const entity of entities) await selectModel(page, entity.name);
  await measureRequired(report, {
    operation: 'rapid-edit-batch',
    entityType: 'Model',
    entity: entities.map(entity => entity.name).join(', '),
    files: entities.map(entityFile),
    steps: edits.map(({ entity, description }, index) => ({
      index: index + 1, entity: entity.name, action: 'edit description and switch tab', description,
    })),
  }, async () => {
    for (const { entity, description } of edits) {
      await switchModelTab(page, entity.name);
      await page.getByPlaceholder('Describe this entity', { exact: true }).fill(description);
    }
    await switchModelTab(page, entities.find(entity => entity !== edits.at(-1).entity).name);
  }, async () => {
    const expected = new Map(edits.map(({ entity, description }) => [entity, description]));
    for (const [entity, description] of expected) {
      await waitFor(() => model.read(entity), entity.name).toMatchObject({ description });
      await switchModelTab(page, entity.name);
      await expect(page.getByPlaceholder('Describe this entity', { exact: true })).toHaveValue(description);
      entity.description = description;
    }
  });
}

export async function interleavedEditorSaves(page, fixture, model, report) {
  const entity = fixture.entities.get('Order');
  await selectModel(page, entity.name);
  const firstDescription = 'First revision held at the HTTP boundary';
  const finalDescription = 'Latest revision after the held save';
  const displayName = 'Interleaved metadata';
  const description = page.getByPlaceholder('Describe this entity', { exact: true });
  const control = Promise.withResolvers();
  const savesInFlight = new Set();
  let held = false;
  const trackSave = request => {
    if (request.method() === 'POST' && new URL(request.url()).pathname === '/model/save') {
      savesInFlight.add(request);
    }
  };
  const settleSave = request => savesInFlight.delete(request);
  page.on('request', trackSave);
  page.on('requestfinished', settleSave);
  page.on('requestfailed', settleSave);
  const route = async request => {
    if (!held && request.request().method() === 'POST') {
      held = true;
      await control.promise;
    }
    await request.continue();
  };
  await page.route('**/model/save', route);
  try {
    await measureRequired(report, {
      ...model.descriptor('queued-save-while-in-flight', entity), diagnostic: true,
    }, async () => {
      try {
        await fillAndBlur(description, firstDescription);
        await expect.poll(() => held, { timeout: 15_000 }).toBe(true);
        expect(model.read(entity).description).toBe(entity.description);
        await page.getByPlaceholder('Display name', { exact: true }).fill(displayName);
        await fillAndBlur(description, finalDescription);
        await expect(page.getByPlaceholder('Display name', { exact: true })).toHaveValue(displayName);
        await expect(description).toHaveValue(finalDescription);
      } finally {
        control.resolve();
      }
    }, async () => {
      await waitFor(() => model.read(entity)).toMatchObject({ description: finalDescription, displayName });
      await expect(description).toHaveValue(finalDescription);
      await expect(page.locator('.worktab--active .worktab__dot')).toHaveCount(0);
    });
  } finally {
    control.resolve();
    await page.unroute('**/model/save', route);
  }
  entity.description = finalDescription;
  entity.displayName = displayName;

  const original = model.read(entity).attributes.map(attribute => attribute.name);
  await button(page, 'Attributes').click();
  const rows = attributeRows(page);
  await measureRequired(report, model.descriptor('rapid-attributes', entity), async () => {
    for (const name of ['FastFirst', 'FastSecond']) {
      await button(page, 'Add Attribute').click();
      const added = rows.last();
      await expect(added.locator('.table-row input').first()).toHaveValue('new_column');
      await fillAndBlur(added.locator('.table-row input').first(), name);
    }
    await (await findAttributeRow(rows, 'FastSecond')).getByTitle('Click to select or drag to reorder')
      .dragTo(await findAttributeRow(rows, original[0]), { targetPosition: { x: 20, y: 3 } });
  }, async () => {
    await waitFor(() => model.read(entity).attributes.map(attribute => attribute.name))
      .toEqual(['FastSecond', ...original, 'FastFirst']);
  });

  await selectModel(page, entity.name);
  const last = 'Persisted across the Base and Model editors';
  const saved = await measureRequired(report, model.descriptor('switch-base-with-draft', entity), async () => {
    await description.fill(last);
    await page.getByRole('tab', { name: 'Base', exact: true }).click();
    await page.getByRole('textbox', { name: 'Filter base entities' }).fill('');
    await button(page.locator('.sidebar__scrollable'), 'Attribute Types').click();
    await expect(page.locator('.base-editor')).toBeVisible();
    await modelNavigation(page, entity.name);
    await selectModel(page, entity.name);
  }, async () => {
    await waitFor(() => model.read(entity).description).toBe(last);
    await expect(description).toHaveValue(last);
  });
  if (saved) entity.description = last;

  const modelFile = fixturePath(fixture, entityFile(entity));
  const customer = fixture.entities.get('Customer');
  let previousSnapshot = '';
  const waitForStableSaves = async () => {
    let stableSnapshots = 0;
    previousSnapshot = '';
    await expect.poll(async () => {
      const unsaved = await page.evaluate(async () => {
        const response = await fetch(window.desktop.apiBase + '/model/unsaved');
        if (!response.ok) throw new Error('Unable to check pending model saves: ' + response.status);
        return response.json();
      });
      const snapshot = fs.readFileSync(modelFile, 'utf8');
      stableSnapshots = snapshot === previousSnapshot ? stableSnapshots + 1 : 0;
      previousSnapshot = snapshot;
      return savesInFlight.size === 0 && unsaved.count === 0 && stableSnapshots >= 2;
    }, { timeout: 15_000, intervals: [100, 200, 300, 500] }).toBe(true);
    await expect(page.locator('.worktab__dot')).toHaveCount(0);
  };
  try {
    await waitForStableSaves();
  } finally {
    page.off('request', trackSave);
    page.off('requestfinished', settleSave);
    page.off('requestfailed', settleSave);
  }

  const functionFile = 'Model/' + customer.folder + '/MetadataRapid.py';
  const renamedFunction = 'Model/' + customer.folder + '/MetadataRapidRenamed.py';
  const renamedEntity = { ...customer, name: 'MetadataRapidCustomer' };
  const order = fixture.entities.get('Order');
  const orderFile = entityFile(order);
  const draftCode = '# Updated while renaming the transformation' + '\n';
  const entityCode = '# Updated just before the entity rename' + '\n';
  const steps = page.locator('.entity-transformations-table .value-row');
  const step = steps.last();
  const stepName = step.locator('input').first();
  const code = step.locator('textarea');
  await measureRequired(report, {
    ...model.descriptor('prepare-function', customer, [entityFile(customer), functionFile, orderFile]),
    entityType: 'Function',
  }, async () => {
    await selectModel(page, customer.name);
    await button(page, 'Transformations').click();
    await button(page, 'Add Step').click();
    await fillAndBlur(stepName, 'MetadataRapid');
    await choose(page, step.getByRole('combobox'), 'function');
  }, async () => {
    await waitFor(() => fs.existsSync(fixturePath(fixture, functionFile))).toBe(true);
    await waitFor(() => model.read(order).description).toBe('Persisted across the Base and Model editors');
    await waitFor(() => model.read(order).attributes.map(attribute => attribute.name))
      .toEqual(['FastSecond', 'OrderId', 'CustomerId', 'OrderDate', 'FastFirst']);
  });

  await measureRequired(report, {
    ...model.descriptor('edit-code-and-rename-function', customer, [entityFile(customer), functionFile, renamedFunction]),
    entityType: 'Function',
  }, async () => {
    await step.getByTitle('Toggle code', { exact: true }).click();
    await code.fill(draftCode);
    await fillAndBlur(stepName, 'MetadataRapidRenamed');
  }, async () => {
    await waitFor(() => fs.readFileSync(fixturePath(fixture, renamedFunction), 'utf8')).toBe(draftCode);
    await waitFor(() => fs.existsSync(fixturePath(fixture, functionFile))).toBe(false);
  });

  await measureRequired(report, {
    ...model.descriptor('rename-entity-with-function-draft', customer,
      [entityFile(customer), entityFile(renamedEntity), renamedFunction]),
    entityType: 'Function',
  }, async () => {
    await fillAndBlur(code, entityCode);
    await button(page, 'Overview').click();
    await expect(page.getByPlaceholder('Entity name', { exact: true })).toBeVisible();
    await fillAndBlur(page.getByPlaceholder('Entity name', { exact: true }), renamedEntity.name);
  }, async () => {
    await waitFor(() => model.read(renamedEntity).id).toBe(customer.id);
    await waitFor(() => fs.readFileSync(fixturePath(fixture, renamedFunction), 'utf8')).toBe(entityCode);
    expect(fs.existsSync(fixturePath(fixture, entityFile(customer)))).toBe(false);
  });
  if (fs.existsSync(fixturePath(fixture, entityFile(renamedEntity)))) {
    fixture.entities.delete(customer.name);
    customer.name = renamedEntity.name;
    fixture.entities.set(customer.name, customer);
    await model.rename(customer, 'Customer');
  }
}
