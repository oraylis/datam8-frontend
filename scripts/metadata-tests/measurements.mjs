export const round = value => Math.round(value * 100) / 100;

export function stats(values) {
  const ordered = values.filter(Number.isFinite).sort((a, b) => a - b);
  const count = ordered.length;
  if (!count) return [0, '—', '—', '—'];
  const middle = Math.floor(count / 2);
  const median = count % 2 ? ordered[middle] : round((ordered[middle - 1] + ordered[middle]) / 2);
  return [count, ordered[0], ordered.at(-1), median];
}

export function endpoint(pathname) {
  if (pathname.startsWith('/functions/')) {
    if (pathname.endsWith('/move')) return '/functions/:entity/:step/move';
    return pathname.split('/').length === 3 ? '/functions/:entity' : '/functions/:entity/:step';
  }
  if (/^\/entities\/(?:clone|move|move-single|rename)$/.test(pathname)) return pathname;
  if (pathname.startsWith('/entities/')) return '/entities/:locator';
  return pathname;
}

export const isWrite = method => ['POST', 'PUT', 'PATCH', 'DELETE'].includes(method);
export const isSave = ({ path, method }) => path === '/model/save' && method === 'POST';
export const isPersistenceRequest = request => isSave(request) || (
  isWrite(request.method) && ((request.path.startsWith('/functions/') && !request.path.endsWith('/move')) || request.path === '/solution')
);

export function operationTiming(row) {
  const { requests, started, uiEnded, mutationAt, persistenceConfirmedAt, persistenceObservedAt, ...fields } = row;
  const lastChange = mutationAt ?? started;
  const api = requests.map(({ operation, started: requestStart, ended, ...item }) => ({
    ...item, endpoint: endpoint(item.path), startMs: round(requestStart - started),
    apiDurationMs: item.durationMs,
  }));
  const writes = requests.filter(request => isWrite(request.method));
  const saves = requests.filter(isSave);
  const firstWrite = writes.find(request => request.started >= lastChange);
  const finalPersist = requests.filter(isPersistenceRequest).at(-1);
  const ended = persistenceConfirmedAt ?? finalPersist?.ended ?? persistenceObservedAt;
  const persistenceStart = mutationAt ?? firstWrite?.started;
  return {
    ...fields,
    interactionMs: round((uiEnded ?? lastChange) - started),
    autosaveDelayMs: mutationAt !== null && firstWrite ? round(firstWrite.started - lastChange) : null,
    persistenceMs: row.status === 'passed' && persistenceStart !== undefined && ended >= persistenceStart
      ? round(ended - persistenceStart) : null,
    persistenceStartSource: mutationAt !== null ? 'ui-event' : firstWrite ? 'first-write' : null,
    saveDurationMs: saves.length ? round(saves.reduce((total, entry) => total + (entry.durationMs ?? 0), 0)) : null,
    apiRequestCount: api.length,
    writeRequestCount: writes.length,
    saveRequestCount: saves.length,
    changedFileCount: row.changedFiles?.length ?? null,
    api,
  };
}

export function preserveFailure(primary, secondary, errors, phase) {
  errors.push({ phase, message: secondary.message });
  return primary ?? secondary;
}
