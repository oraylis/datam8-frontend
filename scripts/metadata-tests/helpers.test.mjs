import assert from 'node:assert/strict';
import test from 'node:test';
import { endpoint, operationTiming, preserveFailure, stats } from './measurements.mjs';
import { modelActions } from './ui.mjs';

test('model action descriptors distinguish the entity from the new values', () => {
  const { descriptor } = modelActions(null, {}, null);
  const entity = { name: 'Customer', folder: 'Core/Primary' };
  assert.deepEqual(descriptor('rename', entity, ['old.json', 'new.json'], { newName: 'Renamed' }), {
    operation: 'rename', entityType: 'model', entity: 'Customer',
    files: ['old.json', 'new.json'], details: { newName: 'Renamed' },
  });
  assert.deepEqual(descriptor('update', entity).files, ['Model/Core/Primary/Customer.json']);
});

test('statistics discard unmeasured values and report compact sample counts', () => {
  assert.deepEqual(stats([10, 4, NaN, 1, null, 2]), [4, 1, 10, 3]);
  assert.deepEqual(stats([2, 1, 10]), [3, 1, 10, 2]);
  assert.deepEqual(stats([undefined, null]), [0, '—', '—', '—']);
});

test('request names group locators and distinguish entity, save and function endpoints', () => {
  assert.equal(endpoint('/entities/modelEntities/Core/Customer'), '/entities/:locator');
  assert.equal(endpoint('/entities/move'), '/entities/move');
  assert.equal(endpoint('/functions/101'), '/functions/:entity');
  assert.equal(endpoint('/functions/101/1'), '/functions/:entity/:step');
  assert.equal(endpoint('/functions/101/1/move'), '/functions/:entity/:step/move');
});

test('timings distinguish input, delay, model save and Function persistence', () => {
  const row = {
    started: 100, uiEnded: 160, mutationAt: 125, status: 'passed', persistenceConfirmedAt: null,
    requests: [
      { method: 'PATCH', path: '/entities/modelEntities/Core/Customer', started: 145, ended: 151, durationMs: 6 },
      { method: 'POST', path: '/model/save', started: 152, ended: 175, durationMs: 23 },
      { method: 'POST', path: '/functions/101/1', started: 177, ended: 182, durationMs: 5 },
    ],
  };
  const metrics = operationTiming(row);
  assert.equal(metrics.interactionMs, 60);
  assert.equal(metrics.autosaveDelayMs, 20);
  assert.equal(metrics.persistenceMs, 57);
  assert.equal(metrics.saveDurationMs, 23);
  assert.equal(metrics.writeRequestCount, 3);
  assert.equal(metrics.api[2].apiDurationMs, 5);
  assert.equal(operationTiming({ ...row, requests: [row.requests[2]] }).saveDurationMs, null);
  assert.equal(operationTiming({ ...row, status: 'failed' }).persistenceMs, null);
});

test('successful writes retain a persistence sample when the UI event was not observed', () => {
  const metrics = operationTiming({
    started: 100, uiEnded: 160, mutationAt: null, status: 'passed', persistenceConfirmedAt: null,
    requests: [
      { method: 'PATCH', path: '/entities/modelEntities/Core/Customer', started: 145, ended: 151, durationMs: 6 },
      { method: 'POST', path: '/model/save', started: 152, ended: 175, durationMs: 23 },
    ],
  });
  assert.equal(metrics.persistenceMs, 30);
  assert.equal(metrics.persistenceStartSource, 'first-write');
  assert.equal(metrics.autosaveDelayMs, null);
});

test('diagnostic failures leave the original failure available', () => {
  const diagnostics = [];
  const failure = new Error('conflicting data');
  const secondary = new Error('report failed');
  assert.equal(preserveFailure(failure, secondary, diagnostics, 'report'), failure);
  assert.deepEqual(diagnostics, [{ phase: 'report', message: 'report failed' }]);
  assert.equal(preserveFailure(undefined, secondary, diagnostics, 'report'), secondary);
});
