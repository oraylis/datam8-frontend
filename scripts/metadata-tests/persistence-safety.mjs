import fs from 'node:fs';
import path from 'node:path';
import { expect } from '@playwright/test';
import { entityFile, fixturePath } from './fixture.mjs';
import { fillAndBlur, selectModel } from './ui.mjs';

export async function externalFileConflict({ page, fixture, model, report, restart }) {
  const entity = fixture.entities.get('Order');
  const file = fixturePath(fixture, entityFile(entity));
  const description = page.getByPlaceholder('Describe this entity', { exact: true });
  const external = 'Updated outside the editor';
  const draft = 'Retained editor draft after file conflict';
  await selectModel(page, entity.name);
  let response;
  let externalBytes;
  await report.measure({
    ...model.descriptor('external-file-conflict', entity, [entityFile(entity)]),
    diagnostic: true,
    expectedError: event => event.status === 409 && event.path === '/model/save',
  }, async () => {
    const disk = JSON.parse(fs.readFileSync(file, 'utf8'));
    disk.description = external;
    fs.writeFileSync(file, JSON.stringify(disk, null, 2) + '\n');
    externalBytes = fs.readFileSync(file);
    response = page.waitForResponse(result => new URL(result.url()).pathname === '/model/save' && result.status() === 409);
    await fillAndBlur(description, draft);
  }, async () => {
    const result = await response;
    const error = await result.json();
    expect(error.code).toBe('conflict');
    expect(error.details.files.map(value => path.normalize(value))).toContain(path.normalize(file));
    expect(fs.readFileSync(file)).toEqual(externalBytes);
    await expect(page.getByRole('alert')).toContainText('Files changed on disk');
    await expect(page.locator('.worktab--active .worktab__dot')).toBeVisible();
    await expect(description).toHaveValue(draft);
  });

  entity.description = external;
  const restartedPage = await restart('external-file-conflict-recovery');
  await selectModel(restartedPage, entity.name);
  await expect(restartedPage.getByPlaceholder('Describe this entity', { exact: true })).toHaveValue(external);
  return restartedPage;
}
