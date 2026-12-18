import path from 'node:path';
import { createRequire } from 'node:module';
import { _electron, expect } from '@playwright/test';
import { unusedLoopbackPort } from './test-port.mjs';

const root = path.resolve(import.meta.dirname, '..');
const require = createRequire(path.join(root, 'apps/desktop/package.json'));

export const pinnedPython = path.join(root, 'submodules/datam8-generator/.venv',
  process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');

export async function launchDesktopWorkspace(profile, { pythonPath = pinnedPython, backendEnv = {}, onLaunch } = {}) {
  const backendPort = await unusedLoopbackPort();
  const env = {
    ...process.env,
    ...backendEnv,
    VITE_APP_MODE: 'electron',
    DATAM8_DEVELOPER_TEST_DEBUG: '1',
    DATAM8_BACKEND_TEST_PORT: String(backendPort),
    DATAM8_PYTHON_PATH: pythonPath,
  };
  delete env.ELECTRON_RUN_AS_NODE;
  const app = await _electron.launch({
    executablePath: require('electron'),
    args: [path.join(root, 'apps/desktop'), '--user-data-dir=' + profile,
      ...(process.platform === 'linux' ? ['--no-sandbox'] : [])],
    env,
    timeout: 60_000,
  });
  try {
    await onLaunch?.(app);
    await (await app.firstWindow()).waitForLoadState('load');
    await app.evaluate(async ({ BrowserWindow }, file) => {
      const window = BrowserWindow.getAllWindows().find(window => !window.webContents.getURL().startsWith('devtools:'));
      if (!window) throw new Error('Production renderer window not found');
      window.loadURL = async () => {}; // Disable only the development server retry.
      window.webContents.stop();
      window.webContents.closeDevTools();
      await window.loadFile(file);
    }, path.join(root, 'apps/web/dist/index.html'));
    await expect.poll(() => app.windows().some(window => window.url().startsWith('file:'))).toBe(true);
    const page = app.windows().find(window => window.url().startsWith('file:'));
    await expect(page.getByTitle('Open', { exact: true })).toBeVisible({ timeout: 30_000 });
    return { app, page, backendPort };
  } catch (error) {
    await app.close().catch(() => {});
    throw error;
  }
}

export function selectSolutionFile(app, solution) {
  return app.evaluate(({ dialog }, selected) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [selected] });
  }, solution);
}

export function backendPids(app) {
  return app.evaluate(() => process._getActiveHandles()
    .filter(handle => handle.constructor.name === 'ChildProcess' && handle.spawnargs?.includes('serve'))
    .map(handle => handle.pid));
}
