import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import AdmZip from 'adm-zip';
import { expect } from '@playwright/test';
import { backendPids } from '../desktop-workspace-test-support.mjs';
import { filesIn } from './fixture.mjs';

const exec = promisify(execFile);
const apiSave = '/model/save';
const round = value => Math.round(value * 100) / 100;

function fileStamps(roots) {
  const snapshot = new Map();
  for (const [prefix, root] of Object.entries(roots)) {
    if (!fs.existsSync(root)) continue;
    for (const relative of filesIn(root)) {
      const file = fs.statSync(path.join(root, relative), { bigint: true, throwIfNoEntry: false });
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

function stats(values) {
  const ordered = values.filter(Number.isFinite).sort((a, b) => a - b);
  if (!ordered.length) return [0, '—', '—', '—', '—', '—'];
  const median = ordered.length % 2
    ? ordered[(ordered.length - 1) / 2]
    : round((ordered[ordered.length / 2 - 1] + ordered[ordered.length / 2]) / 2);
  const percentile = p => ordered[Math.ceil(p * ordered.length) - 1];
  return [rows.length, ordered[0], ordered.at(-1), median, percentile(0.95),
    ordered.length >= 100 ? percentile(0.99) : '—'];
}

export function createReport(directory, configuration, fixture, started) {
  const roots = { '': fixture.root, 'external-output/': fixture.externalOutput };
  const operations = [];
  const memory = [];
  const requests = new Map();
  const events = [];
  const frontend = [];
  const desktop = [];
  const tokens = new Set();
  let active;
  let traceNumber = 0;
  let previousFiles = fileStamps(roots);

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
    const origin = 'http://127.0.0.1:' + port;
    const finish = (request, failed) => {
      const entry = requests.get(request);
      if (!entry) return;
      const timing = request.timing();
      entry.durationMs = round(timing.responseEnd >= 0 ? timing.responseEnd : performance.now() - entry.started);
      entry.afterUiMs = entry.operation?.uiEnded ? round(performance.now() - entry.operation.uiEnded) : null;
      if (failed) entry.failure = request.failure()?.errorText || 'Request failed';
      if (failed || entry.status >= 400) {
        events.push({ type: 'api', method: entry.method, path: entry.path, status: entry.status, failure: entry.failure });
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
    if (!failed) {
      await page.context().tracing.stop();
      return;
    }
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
    zip.writeZip(path.join(directory, 'trace-' + suffix + '.zip'));
  }

  async function measure({ operation, entityType, entity = '', files = [], steps, details }, action, verify = async () => {}) {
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
      status: 'failed',
    };
    operations.push(row);
    const eventIndex = events.length;
    active = row;
    let result;
    try {
      result = await action();
      row.uiEnded = performance.now();
      await verify(result);
      await expect.poll(() => [...requests.values()].some(entry => entry.operation === row), { timeout: 30_000 }).toBe(false);
      row.verificationMs = round(performance.now() - row.uiEnded);
      expect(events.slice(eventIndex), 'Unexpected backend failures or renderer exceptions').toEqual([]);
      const after = fileStamps(roots);
      row.changedFiles = changedFiles(previousFiles, after);
      previousFiles = after;
      expect(row.changedFiles.filter(file => !files.includes(file)), 'Unexpected files changed').toEqual([]);
      row.status = 'passed';
      return result;
    } catch (error) {
      row.changedFiles ??= changedFiles(previousFiles, fileStamps(roots));
      row.error = redact(error.message);
      throw new Error('Seed ' + configuration.seed + ', operation ' + row.index + ' (' + operation + ' ' + entityType + ' ' + entity + '): ' + row.error);
    } finally {
      active = undefined;
      row.uiMs = round((row.uiEnded ?? performance.now()) - row.started);
      row.elapsedMs = round(performance.now() - row.started);
    }
  }

  async function sampleMemory(app, label) {
    const electron = await app.evaluate(({ app }) => app.getAppMetrics().map(({ type, memory }) => ({
      type, workingSetKiB: memory.workingSetSize,
    })));
    memory.push({ label, operationIndex: operations.length, electron, backendWorkingSetKiB: await backendMemoryKiB(await backendPids(app)) });
  }

  function write(runError) {
    const measurements = operations.map(({ requests, started, uiEnded, ...row }) => {
      const api = requests.map(({ operation, started: requestStart, ...item }) => ({
        ...item, startMs: round(requestStart - started),
      }));
      const saves = api.filter(({ path }) => path === apiSave);
      return {
        ...row,
        api,
        apiRequestCount: api.length,
        saveRequestCount: saves.length,
        saveRequestTotalMs: round(saves.reduce((total, entry) => total + (entry.durationMs ?? 0), 0)),
        firstSaveStartMs: saves[0]?.startMs ?? null,
        firstSaveAfterUiMs: saves.length && uiEnded !== null ? round(saves[0].startMs - (uiEnded - started)) : null,
        changedFileCount: row.changedFiles?.length ?? null,
      };
    });
    const error = runError ? redact(runError.message) : null;
    const durationMs = round(performance.now() - started);
    const json = (file, value) => fs.writeFileSync(path.join(directory, file), redact(JSON.stringify(value, null, 2)) + '\n');
    const { operations: requestedOperations, ...run } = configuration;
    json('measurements.json', { ...run, requestedOperations, durationMs, error, memory, operations: measurements, events });
    fs.writeFileSync(path.join(directory, 'operations.jsonl'), measurements.map(row => redact(JSON.stringify({
      seed: configuration.seed, index: row.index, operation: row.operation, entityType: row.entityType,
      entity: row.entity, details: row.details, steps: row.steps, status: row.status, error: row.error,
    }))).join('\n') + '\n');
    json('renderer.log.json', frontend);
    // Join chunks before redacting to catch a token split between writes.
    fs.writeFileSync(path.join(directory, 'desktop-backend.log'), redact(desktop.map(row => row.text).join('')));
    const grouped = Map.groupBy(measurements, row => row.entityType + ' / ' + row.operation);
    const summary = [
      '# Desktop metadata ' + configuration.mode,
      '',
      '**' + (error ? 'Failed' : 'Passed') + '** · ' + configuration.profile + ' · seed ' + configuration.seed +
        ' · ' + measurements.length + ' measured operations · ' + durationMs + ' ms',
      '',
      '| Entity / operation | Timing | Samples | Min (ms) | Max (ms) | Median (ms) | P95 (ms) | P99 (ms) | Failures |',
      '| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |',
      ...[...grouped].flatMap(([key, rows]) => {
        const failed = round(rows.filter(row => row.status === 'failed').length * 100 / rows.length) + '%';
        const samples = [
          ['UI', rows.map(row => row.uiMs), failed],
          ['API request', rows.flatMap(row => row.api.map(request => request.durationMs)), '—'],
          ['Save per operation', rows.filter(row => row.saveRequestCount).map(row => row.saveRequestTotalMs), '—'],
        ];
        return samples.filter(([, durations]) => durations.length).map(([label, durations, failures]) =>
          '| ' + [key, label, ...stats(durations), failures].join(' | ') + ' |');
      }),
      '',
      'UI timings include Playwright input and waits for interactive completion. API and Save timings use observed backend requests. Verification, changed files and memory samples are in measurements.json.',
      ...(error ? ['', 'Failed during operation ' + (measurements.at(-1)?.index ?? 'setup') + '. See measurements.json for details.'] : []),
      '',
    ].join('\n');
    fs.writeFileSync(path.join(directory, 'summary.md'), summary);
    if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary + '\n');
  }

  return { attach, captureProcess, stopTrace, measure, sampleMemory, write, redact, events };
}
