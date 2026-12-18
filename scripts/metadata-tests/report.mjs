import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import AdmZip from 'adm-zip';
import { expect } from '@playwright/test';
import { backendPids } from '../desktop-workspace-test-support.mjs';
import { filesIn } from './fixture.mjs';

import { isPersistenceRequest, isWrite, operationTiming, round, stats } from './measurements.mjs';

const exec = promisify(execFile);

function fileStamps(roots, exclusions = []) {
  const snapshot = new Map();
  for (const [prefix, root] of Object.entries(roots)) {
    if (!fs.existsSync(root)) continue;
    for (const relative of filesIn(root)) {
      const absolute = path.join(root, relative);
      if (prefix === '' && exclusions.some(exclusion => {
        const fromExcludedRoot = path.relative(exclusion, absolute);
        return fromExcludedRoot === '' || (!fromExcludedRoot.startsWith('..') && !path.isAbsolute(fromExcludedRoot));
      })) continue;
      const file = fs.statSync(absolute, { bigint: true, throwIfNoEntry: false });
      if (file) snapshot.set(prefix + relative, file.size + ':' + file.mtimeNs + ':' + file.ctimeNs);
    }
  }
  return snapshot;
}

function changedFiles(before, after) {
  return [...new Set([...before.keys(), ...after.keys()])]
    .filter(file => before.get(file) !== after.get(file)).sort();
}

async function backendMemoryKiB(pids) {
  if (!pids.length) return 0;
  let processes;
  if (process.platform === 'win32') {
    const { stdout } = await exec('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
      'Get-CimInstance Win32_Process | ForEach-Object { "{0} {1} {2}" -f $_.ProcessId,$_.ParentProcessId,[math]::Floor($_.WorkingSetSize / 1024) }',
    ], { windowsHide: true, timeout: 15_000 });
    processes = stdout.trim().split(/\r?\n/);
  } else {
    const { stdout } = await exec('ps', ['-axo', 'pid=,ppid=,rss='], { timeout: 10_000 });
    processes = stdout.trim().split(/\r?\n/);
  }
  const rows = processes.map(row => row.trim().split(/\s+/).map(Number));
  const descendants = new Set(pids);
  for (const pid of descendants) {
    for (const [child, parent] of rows) if (parent === pid && child > 0) descendants.add(child);
  }
  return rows.reduce((total, [pid, , rss]) => total + (descendants.has(pid) ? rss : 0), 0);
}

export function createReport(directory, configuration, fixture, started) {
  const roots = {
    '': fixture.root,
    'Base/': fixture.baseRoot,
    'Model/': fixture.modelRoot,
    'external-output/': fixture.externalOutput,
  };
  const rootExclusions = fixture.reportRootExclusions ?? [];
  const operations = [];
  const runErrors = [];
  const memory = [];
  const requests = new Map();
  const events = [];
  const expectedEvents = [];
  const frontend = [];
  const desktop = [];
  const tokens = new Set();
  let active;
  let traceNumber = 0;
  let previousFiles = fileStamps(roots, rootExclusions);
  const hashes = new Map([...previousFiles.keys()].map(file => [file, hash(file)]));

  function hash(file) {
    const [prefix, root] = Object.entries(roots).findLast(([prefix]) => file.startsWith(prefix));
    return createHash('sha256').update(fs.readFileSync(path.join(root, file.slice(prefix.length)))).digest('hex');
  }

  function assertUnchangedFiles() {
    const current = fileStamps(roots, rootExclusions);
    expect([...current.keys()].sort(), 'Persisted file inventory').toEqual([...hashes.keys()].sort());
    expect([...current.keys()].filter(file => hash(file) !== hashes.get(file)),
      'File contents changed outside an observed operation').toEqual([]);
  }

  function confirmPersistence() {
    if (active) active.persistenceConfirmedAt = performance.now();
  }

  function rebaseline() {
    previousFiles = fileStamps(roots, rootExclusions);
    hashes.clear();
    for (const file of previousFiles.keys()) hashes.set(file, hash(file));
  }


  const redact = text => {
    let output = String(text).replace(/(Bearer\s+|--(?:datam8-)?token[=\s]+)[^\s"'\\]+/gi, '$1[redacted]');
    for (const token of tokens) output = output.replaceAll(token, '[redacted]');
    return output;
  };

  function captureProcess(app) {
    for (const [channel, stream] of [['stdout', app.process().stdout], ['stderr', app.process().stderr]]) {
      stream?.on('data', data => desktop.push({ channel, text: String(data) }));
    }
  }

  async function attach(page, port) {
    const token = await page.evaluate(() => window.desktop.token);
    if (token) tokens.add(token);
    await page.exposeBinding('recordMetadataMutation', (source, stamp) => {
      if (source.page !== page || !active) return;
      const timestamp = stamp - performance.timeOrigin;
      if (timestamp >= active.started && (active.uiEnded === null || timestamp <= active.uiEnded)) {
        active.mutationAt = Math.max(active.mutationAt ?? active.started, timestamp);
      }
    });
    await page.evaluate(() => {
      const notify = event => {
        if (!event.isTrusted) return;
        const target = event.target instanceof Element ? event.target : null;
        if (!target) return;
        const control = target.closest('button, [role=option], [role=menuitem]');
        const label = control?.getAttribute('aria-label') || control?.textContent?.trim() || '';
        const mutationButton = control?.getAttribute('role') === 'option' ||
          /^(add|apply|create|delete|duplicate|generate|move|remove|save)/i.test(label);
        if (event.type === 'click' ? !mutationButton : target.matches('.sidebar__filter-input')) return;
        void window.recordMetadataMutation(performance.timeOrigin + performance.now()).catch(() => {});
      };
      for (const type of ['input', 'change', 'click', 'drop']) document.addEventListener(type, notify, true);
    });
    const origin = 'http://127.0.0.1:' + port;
    const finish = (request, failed) => {
      const entry = requests.get(request);
      if (!entry) return;
      entry.ended = performance.now();
      const timing = request.timing();
      entry.durationMs = round(timing.responseEnd >= 0 ? timing.responseEnd : performance.now() - entry.started);
      if (failed) entry.failure = request.failure()?.errorText || 'Request failed';
      if (failed || entry.status >= 400) {
        const event = { type: 'api', method: entry.method, path: entry.path, status: entry.status, failure: entry.failure };
        const permission = entry.operation?.expectedError;
        if (permission && !entry.operation.expectedFailure && permission(event)) {
          entry.operation.expectedFailure = event;
          expectedEvents.push(event);
        } else {
          events.push(event);
        }
      }
      requests.delete(request);
    };
    page.on('request', request => {
      const url = new URL(request.url());
      if (url.origin !== origin || request.method() === 'OPTIONS') return;
      const entry = {
        operation: active,
        method: request.method(),
        path: url.pathname,
        started: performance.now(),
        durationMs: null,
      };
      requests.set(request, entry);
      active?.requests.push(entry);
    });
    page.on('response', response => {
      const entry = requests.get(response.request());
      if (entry) entry.status = response.status();
    });
    page.on('requestfinished', request => finish(request, false));
    page.on('requestfailed', request => finish(request, true));
    page.on('console', message => {
      frontend.push({ type: message.type(), message: message.text() });
      if (message.type() === 'error' && /^\[DataM8\] (Unhandled rejection|Runtime error):/.test(message.text())) {
        events.push({ type: 'renderer-error', message: message.text() });
      }
    });
    page.on('pageerror', error => events.push({ type: 'pageerror', message: error.message }));
    await page.context().tracing.start({ screenshots: true, snapshots: true, sources: false });
  }

  async function stopTrace(page, failed) {
    const raw = path.join(path.dirname(fixture.root), 'trace-raw.zip');
    const suffix = ++traceNumber;
    await page.context().tracing.stop({ path: raw });
    // Authorization headers are present in Playwright's network trace.
    const zip = new AdmZip(raw);
    for (const item of zip.getEntries()) {
      if (item.isDirectory) continue;
      const data = item.getData();
      for (const token of tokens) {
        if (data.includes(Buffer.from(token))) {
          zip.updateFile(item.entryName, Buffer.from(redact(data.toString('utf8'))));
          break;
        }
      }
    }
    zip.writeZip(path.join(directory, (failed ? 'failure-trace-' : 'trace-') + suffix + '.zip'));
    fs.unlinkSync(raw);
  }

  async function measure({ operation, entityType, entity = '', files = [], steps, details, expectedError, diagnostic = false }, action, verify = async () => {}) {
    const row = {
      index: operations.length + 1,
      operation,
      entityType,
      entity,
      steps,
      details,
      modelEntities: fixture.entities.size,
      requests: [],
      started: performance.now(),
      uiEnded: null,
      mutationAt: null,
      persistenceConfirmedAt: null,
      expectedError,
      diagnostic,
      status: 'failed',
    };
    operations.push(row);
    const eventIndex = events.length;
    active = row;
    try {
      await action();
      row.uiEnded = performance.now();
      await verify();
      await expect.poll(() => [...requests.values()].some(entry => entry.operation === row), { timeout: 30_000 }).toBe(false);
      const persistenceEnd = row.persistenceConfirmedAt ??
        row.requests.filter(isPersistenceRequest).at(-1)?.ended ?? row.uiEnded;
      row.verificationMs = round(performance.now() - Math.max(row.uiEnded, persistenceEnd));
      if (expectedError) expect(row.expectedFailure, 'Expected one backend error').toBeDefined();
      expect(events.slice(eventIndex), 'Unexpected backend failures or renderer exceptions').toEqual([]);
      const after = fileStamps(roots, rootExclusions);
      row.changedFiles = changedFiles(previousFiles, after);
      if (row.changedFiles.length && row.requests.some(isWrite)) {
        row.persistenceObservedAt = performance.now();
      }
      previousFiles = after;
      if (!diagnostic) {
        expect(row.changedFiles.filter(file => !files.includes(file)), 'Unexpected files changed').toEqual([]);
      }
      for (const file of row.changedFiles) {
        if (after.has(file)) hashes.set(file, hash(file));
        else hashes.delete(file);
      }
      row.status = 'passed';
      return true;
    } catch (error) {
      try {
        await expect.poll(() => [...requests.values()].some(entry => entry.operation === row), { timeout: 30_000 }).toBe(false);
      } catch (settleError) {
        events.push({ type: 'settle-error', message: redact(settleError.message) });
      }
      try {
        const after = fileStamps(roots, rootExclusions);
        row.changedFiles ??= changedFiles(previousFiles, after);
        previousFiles = after;
        for (const file of [...hashes.keys()]) if (!after.has(file)) hashes.delete(file);
        for (const file of after.keys()) hashes.set(file, hash(file));
      } catch (snapshotError) {
        events.push({ type: 'snapshot-error', message: redact(snapshotError.message) });
      }
      row.error = redact(error.message);
      row.status = 'failed';
      runErrors.push('Operation ' + row.index + ' (' + operation + ' ' + entityType + ' ' + entity + '): ' + row.error);
      return false;
    } finally {
      active = undefined;
      row.uiEnded ??= performance.now();
      delete row.expectedError;
      row.elapsedMs = round(performance.now() - row.started);
    }
  }

  async function sampleMemory(app, label) {
    const electron = await app.evaluate(({ app }) => app.getAppMetrics().map(({ type, memory }) => ({
      type, workingSetKiB: memory.workingSetSize,
    })));
    memory.push({ label, operationIndex: operations.length, electron, backendWorkingSetKiB: await backendMemoryKiB(await backendPids(app)) });
  }

  function write(runError, diagnostics = []) {
    const measurements = operations.map(operationTiming);
    const failedOperations = measurements.filter(operation => operation.status === 'failed');
    const error = runError ? redact(runError.message) : failedOperations.length
      ? failedOperations.length + ' of ' + measurements.length + ' measured operations failed.' : null;
    const durationMs = round(performance.now() - started);
    const json = (file, value) => fs.writeFileSync(path.join(directory, file), redact(JSON.stringify(value, null, 2)) + '\n');
    json('measurements.json', {
      ...configuration, durationMs, error, runErrors: runErrors.map(redact), memory,
      operations: measurements, events, expectedEvents, diagnostics,
    });
    fs.writeFileSync(path.join(directory, 'operations.jsonl'), measurements.map(row => redact(JSON.stringify({
      index: row.index, operation: row.operation, entityType: row.entityType,
      entity: row.entity, details: row.details, steps: row.steps, status: row.status, error: row.error,
    }))).join('\n') + '\n');
    json('renderer.log.json', frontend);
    // Join chunks before redacting to catch a token split between writes.
    fs.writeFileSync(path.join(directory, 'desktop-backend.log'), redact(desktop.map(row => row.text).join('')));
    const baseline = measurements.filter(row => !row.diagnostic && row.status === 'passed' && !row.expectedFailure);
    const coverage = Map.groupBy(measurements, row => row.entityType + ' / ' + row.operation);
    const grouped = Map.groupBy(baseline, row =>
      row.entityType + ' / ' + row.operation + ' / ' + row.modelEntities);
    const byRequest = Map.groupBy(baseline.flatMap(row => row.api.map(request => ({
      ...request, modelEntities: row.modelEntities,
    }))), request => request.method + ' ' + request.endpoint + ' / ' + request.modelEntities);
    const summary = [
      '# Desktop metadata ' + configuration.suite,
      '',
      '**' + (error ? 'Failed' : 'Passed') + '** · ' + configuration.initialModelEntities + ' ' +
        (configuration.subjectLabel ?? 'sales entities') + ' · ' + measurements.filter(row => row.status === 'passed').length + '/' + measurements.length +
        ' operations passed · ' + durationMs + ' ms',
      '',
      '**Frontend:** ' + configuration.runtime.frontend + ' · **Generator:** ' + configuration.runtime.generator +
        ' · **Model schema:** ' + configuration.runtime.model,
      '',
      '**Runtime:** ' + configuration.runtime.platform + ' ' + configuration.runtime.arch + ' · Node ' +
        configuration.runtime.node + ' · Python ' + configuration.runtime.python + ' · Electron ' + configuration.runtime.electron,
      '',
      '## Executed operation coverage',
      '',
      '| Entity type / operation | Items | Passed | Failed |',
      '| --- | --- | ---: | ---: |',
      ...[...coverage].map(([key, rows]) => '| ' + [
        key,
        [...new Set(rows.map(row => row.entity).filter(Boolean))].join(', ') || '—',
        rows.filter(row => row.status === 'passed').length,
        rows.filter(row => row.status === 'failed').length,
      ].join(' | ') + ' |'),
      '',
      '| Entity / operation / model size | Timing | Samples | Min (ms) | Max (ms) | Median (ms) | Failures |',
      '| --- | --- | ---: | ---: | ---: | ---: | ---: |',
      ...[...grouped].flatMap(([key, rows]) => {
        const failed = round(rows.filter(row => row.status === 'failed').length * 100 / rows.length) + '%';
        const samples = [
          ['Interaction', rows.map(row => row.interactionMs), failed],
          ['Autosave delay', rows.map(row => row.autosaveDelayMs), '—'],
          ['Persistence', rows.map(row => row.persistenceMs), '—'],
          ['Save per operation', rows.map(row => row.saveDurationMs), '—'],
          ['Verification', rows.map(row => row.verificationMs), '—'],
        ];
        return samples.filter(([, durations]) => durations.some(Number.isFinite)).map(([label, durations, failures]) =>
          '| ' + [key, label, ...stats(durations), failures].join(' | ') + ' |');
      }),
      '',
      '## API measurements',
      '',
      '| Method / endpoint / model size | Samples | Min (ms) | Max (ms) | Median (ms) | Failures |',
      '| --- | ---: | ---: | ---: | ---: | ---: |',
      ...[...byRequest].map(([key, rows]) => '| ' + [
        key, ...stats(rows.map(row => row.apiDurationMs)),
        round(rows.filter(row => row.failure || row.status >= 400).length * 100 / rows.length) + '%',
      ].join(' | ') + ' |'),
      '',
      'Expected backend conflicts: ' + expectedEvents.length + '.',
      '',
      'The measurements include observed browser input, API timing and persistence acknowledgements. Verification, changed files and memory samples are in measurements.json.',
      ...(error ? ['', runError ? 'Run ended with an error. See measurements.json for details.' :
        failedOperations.length + ' measured operations failed. See measurements.json for details.'] : []),
      '',
    ].join('\n');
    fs.writeFileSync(path.join(directory, 'summary.md'), summary);
    if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary + '\n');
  }

  return {
    attach, captureProcess, stopTrace, measure, sampleMemory, write, redact, events, assertUnchangedFiles,
    confirmPersistence, rebaseline,
    recordFailure(message) { runErrors.push(redact(message)); },
    get hasFailures() { return runErrors.length > 0; },
    get failureSummary() { return runErrors.join('\n'); },
  };
}
