import { expect } from '@playwright/test';
import { archive, entityFile, primary } from './fixture.mjs';
import { stressEditors } from './stress-editors.mjs';
import { selectModel, switchModelTab, waitFor } from './ui.mjs';

export function randomFromSeed(seed) {
  let state = seed;
  return limit => {
    // A 32-bit LCG also produces a deterministic sequence for seed zero.
    state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0;
    return Math.floor(state / 0x1_0000_0000 * limit);
  };
}

export async function rapidEdits(page, model, report, entities, edits, startIndex = 0) {
  for (const entity of entities) await selectModel(page, entity.name);
  const files = entities.map(entityFile);
  await report.measure({
    operation: 'rapid-edit-batch',
    entityType: 'model',
    entity: entities.map(entity => entity.name).join(', '),
    files,
    steps: edits.map(({ entity, description }, index) => ({
      index: startIndex + index + 1, entity: entity.name, action: 'edit description and switch tab', description,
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

export async function stressMetadata(page, fixture, model, report, config, checkpoint, reload) {
  const random = randomFromSeed(config.seed);
  const choose = list => list[random(list.length)];
  const editable = [];
  const anchors = [fixture.entities.get('Customer'), fixture.entities.get('Fixture0001')];
  const editors = stressEditors(page, fixture, model, report);
  let completed = 0;

  async function sequential() {
    const index = completed + 1;
    try {
      const actions = ['update', 'base', 'attributes', 'property', 'source', 'relationship', 'transformation', 'folder', 'reload'];
      if (editable.length < 24) actions.push('create', ...(editable.length ? ['clone'] : []));
      if (editable.length) actions.push('rename', 'move', 'delete');
      const action = choose(actions);
      const target = action === 'update' ? choose([...anchors, ...editable]) : choose(editable);
      switch (action) {
        case 'base':
          await editors.base(index, random);
          break;
        case 'attributes':
          await editors.attributes(index, random);
          break;
        case 'property':
          await editors.property();
          break;
        case 'source':
          await editors.linkage(false);
          break;
        case 'relationship':
          await editors.linkage(true);
          break;
        case 'transformation':
          await editors.transformation(index, random);
          break;
        case 'folder':
          await editors.folder(index, random);
          break;
        case 'reload':
          await reload();
          break;
        case 'create':
          editable.push(await model.create('Stress_' + index, choose([primary, archive])));
          break;
        case 'update':
          await model.update(target, 'Seed ' + config.seed + ', edit ' + index);
          break;
        case 'rename':
          await model.rename(target, 'StressRenamed_' + index);
          break;
        case 'clone':
          editable.push(await model.clone(target));
          break;
        case 'move':
          await model.move(target, target.folder === primary ? archive : primary);
          break;
        case 'delete':
          await model.remove(target);
          editable.splice(editable.indexOf(target), 1);
          break;
      }
    } catch (error) {
      report.recordFailure('Seed ' + config.seed + ', stress operation ' + index + ': ' + error.message);
    } finally {
      completed++;
    }
  }

  while (completed < config.operations) {
    const blockSize = Math.min(config.operations - completed, 20 - completed % 20);
    const rapid = config.editing === 'rapid' || (config.editing === 'mixed' && Math.floor(completed / 20) % 2 === 1);
    if (rapid) {
      const first = random(2);
      const edits = Array.from({ length: blockSize }, (_, index) => ({
        entity: anchors[(first + index) % 2],
        description: 'Seed ' + config.seed + ', rapid edit ' + (completed + index + 1),
      }));
      await rapidEdits(page, model, report, anchors, edits, completed);
      completed += edits.length;
    } else {
      for (let index = 0; index < blockSize; index++) await sequential();
    }
    if (completed % 100 === 0) {
      try {
        await checkpoint('stress-' + completed);
      } catch (error) {
        report.recordFailure('Seed ' + config.seed + ', checkpoint stress-' + completed + ': ' + error.message);
        report.rebaseline();
      }
    }
  }
}
