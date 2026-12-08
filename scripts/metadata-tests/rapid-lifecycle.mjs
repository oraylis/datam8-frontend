import fs from 'node:fs';
import path from 'node:path';
import { expect } from '@playwright/test';
import { entityFile } from './fixture.mjs';
import { button, choose, fillAndBlur, modelNavigation, selectModel, waitFor } from './ui.mjs';

export async function interleavedEditorSaves(page, fixture, model, report) {
  const entity = fixture.entities.get('Fixture0001');
  await selectModel(page, entity.name);
  const firstDescription = 'First revision held at the HTTP boundary';
  const finalDescription = 'Latest revision after the held save';
  const displayName = 'Interleaved metadata';
  const description = page.getByPlaceholder('Describe this entity', { exact: true });
  const control = Promise.withResolvers();
  let held = false;
  const route = async request => {
    if (!held && request.request().method() === 'POST') {
      held = true;
      await control.promise;
    }
    await request.continue();
  };
  await page.route('**/model/save', route);
  try {
    await report.measure({
      ...model.descriptor('queued-save-while-in-flight', entity), diagnostic: true,
    }, async () => {
      try {
        await fillAndBlur(description, firstDescription);
        await expect.poll(() => held, { timeout: 15_000 }).toBe(true);
        expect(model.read(entity).description).toBe(entity.description);
        await page.getByPlaceholder('Display name', { exact: true }).fill(displayName);
        await fillAndBlur(description, finalDescription);
        await expect(page.locator('.worktab--active .worktab__dot')).toBeVisible();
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
  const rows = page.locator('.entity-attributes-table .value-row');
  await report.measure(model.descriptor('rapid-attributes', entity), async () => {
    for (const [offset, name] of ['FastFirst', 'FastSecond'].entries()) {
      await button(page, 'Add Attribute').click();
      await fillAndBlur(rows.nth(original.length + offset).locator('.table-row input').first(), name);
    }
    await rows.last().getByTitle('Click to select or drag to reorder').dragTo(rows.first(), { targetPosition: { x: 20, y: 3 } });
  }, async () => {
    await waitFor(() => model.read(entity).attributes.map(attribute => attribute.name))
      .toEqual(['FastSecond', ...original, 'FastFirst']);
  });

  await selectModel(page, entity.name);
  const last = 'Persisted across the Base and Model editors';
  await report.measure(model.descriptor('switch-base-with-draft', entity), async () => {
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
  entity.description = last;

  const customer = fixture.entities.get('Customer');
  const functionFile = 'Model/' + customer.folder + '/MetadataRapid.py';
  const renamedFunction = 'Model/' + customer.folder + '/MetadataRapidRenamed.py';
  const renamedEntity = { ...customer, name: 'MetadataRapidCustomer' };
  const draftCode = '# Updated while renaming the transformation' + '\n';
  const entityCode = '# Updated just before the entity rename' + '\n';
  await selectModel(page, customer.name);
  await button(page, 'Transformations').click();
  const steps = page.locator('.entity-transformations-table .value-row');
  const step = steps.last();
  const stepName = step.locator('input').first();
  const code = step.locator('textarea');
  await report.measure({
    ...model.descriptor('prepare-function', customer, [entityFile(customer), functionFile]),
    entityType: 'Function',
  }, async () => {
    await button(page, 'Add Step').click();
    await fillAndBlur(stepName, 'MetadataRapid');
    await choose(page, step.getByRole('combobox'), 'function');
  }, () => waitFor(() => fs.existsSync(path.join(fixture.root, functionFile))).toBe(true));

  await report.measure({
    ...model.descriptor('edit-code-and-rename-function', customer, [entityFile(customer), functionFile, renamedFunction]),
    entityType: 'Function',
  }, async () => {
    await step.getByTitle('Toggle code', { exact: true }).click();
    await code.fill(draftCode);
    await fillAndBlur(stepName, 'MetadataRapidRenamed');
  }, async () => {
    await waitFor(() => fs.readFileSync(path.join(fixture.root, renamedFunction), 'utf8')).toBe(draftCode);
    expect(fs.existsSync(path.join(fixture.root, functionFile))).toBe(false);
  });

  await report.measure({
    ...model.descriptor('rename-entity-with-function-draft', customer,
      [entityFile(customer), entityFile(renamedEntity), renamedFunction]),
    entityType: 'Function',
  }, async () => {
    await code.fill(entityCode);
    await button(page, 'Overview').click();
    await fillAndBlur(page.getByPlaceholder('Entity name', { exact: true }), renamedEntity.name);
  }, async () => {
    await waitFor(() => model.read(renamedEntity).id).toBe(customer.id);
    await waitFor(() => fs.readFileSync(path.join(fixture.root, renamedFunction), 'utf8')).toBe(entityCode);
    expect(fs.existsSync(path.join(fixture.root, entityFile(customer)))).toBe(false);
  });
  fixture.entities.delete(customer.name);
  customer.name = renamedEntity.name;
  fixture.entities.set(customer.name, customer);
  await model.rename(customer, 'Customer');
}
