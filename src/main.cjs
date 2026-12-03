const path = require('node:path');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { app, BrowserWindow, dialog, ipcMain, Menu, nativeImage, Tray } = require('electron');
const { MonitorSession } = require('./session.cjs');
const { encodeMessage, listPorts } = require('./transport.cjs');
const { watchPortAdditions } = require('./port-watcher.cjs');
const { productName: APP_NAME } = require('../package.json');

const APP_ID = 'jp.tasko.simpleserialmonitor';
const APP_ICON_PATH = path.join(app.isPackaged ? process.resourcesPath : path.join(__dirname, '..'), 'assets', 'icon.png');
const execFileAsync = promisify(execFile);
const BACKGROUND_ARG = '--background';
const CONTROL_BYTES = new Set([3, 4, 24, 26]);
const windows = new Map();
const pendingDisposals = new Set();

let tray;
let appIcon;
let stopWatching;
let quitting = false;
let quitReady = false;

function createMonitor(port) {
  const window = new BrowserWindow({
    title: APP_NAME,
    width: 1080,
    height: 720,
    minWidth: 700,
    minHeight: 520,
    show: false,
    icon: appIcon.isEmpty() ? undefined : appIcon,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false
    }
  });

  const contents = window.webContents;
  const id = contents.id;
  const emit = (event) => {
    if (!contents.isDestroyed()) contents.send('monitor:event', event);
  };
  const session = new MonitorSession(emit);
  windows.set(id, { window, session, logDialogOpen: false });

  contents.setWindowOpenHandler(() => ({ action: 'deny' }));
  contents.on('will-navigate', (event) => event.preventDefault());
  contents.once('did-finish-load', () => {
    if (port) emit({ type: 'port-selected', path: port });
  });
  window.once('ready-to-show', () => {
    window.show();
    window.focus();
  });
  window.once('closed', () => {
    windows.delete(id);
    const disposal = session.dispose();
    pendingDisposals.add(disposal);
    void disposal.finally(() => pendingDisposals.delete(disposal));
  });
  void window.loadFile(path.join(__dirname, 'renderer', 'index.html')).catch(console.error);
  return window;
}

function showMonitor() {
  const window = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0];
  if (!window) return createMonitor();
  if (window.isMinimized()) window.restore();
  window.show();
  window.focus();
}

function showPortMonitor(port) {
  if (quitting) return;
  for (const { window, session } of windows.values()) {
    if (session.connection?.options.path === port) {
      if (window.isMinimized()) window.restore();
      window.show();
      window.focus();
      return;
    }
  }
  createMonitor(port);
}

function registerNotificationIdentity() {
  // Windows reads the sender label and icon from the AUMID's registration.
  const registryTool = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'reg.exe');
  const key = `HKCU\\Software\\Classes\\AppUserModelId\\${APP_ID}`;
  const properties = [['DisplayName', APP_NAME]];
  if (!appIcon.isEmpty()) properties.push(['IconUri', APP_ICON_PATH]);
  return Promise.all(properties.map(([name, value]) =>
    execFileAsync(registryTool, [
      'add', key, '/v', name, '/t', 'REG_SZ', '/d', value, '/f'
    ], { windowsHide: true, timeout: 2000 }).catch((error) => {
      console.warn(`Windows notification ${name}:`, error.message);
    })));
}

async function setupTray() {
  const [icon] = await Promise.all([
    appIcon.isEmpty() ? app.getFileIcon(process.execPath, { size: 'small' }) : appIcon,
    registerNotificationIdentity()
  ]);
  if (quitting) return;
  tray = new Tray(icon);
  tray.setToolTip(APP_NAME);
  tray.on('click', showMonitor);

  const loginOptions = { name: APP_ID, path: process.execPath, args: [BACKGROUND_ARG] };
  const refreshMenu = () => {
    tray.setContextMenu(Menu.buildFromTemplate([
      { label: 'モニターを開く', click: showMonitor },
      { label: '新規モニター', click: () => createMonitor() },
      { type: 'separator' },
      {
        label: 'Windows ログイン時に起動',
        type: 'checkbox',
        enabled: app.isPackaged,
        checked: app.isPackaged && app.getLoginItemSettings(loginOptions).openAtLogin,
        click: (item) => {
          app.setLoginItemSettings({ ...loginOptions, openAtLogin: item.checked });
          refreshMenu();
        }
      },
      { type: 'separator' },
      { label: '終了', click: () => app.quit() }
    ]));
  };
  refreshMenu();

  const queue = new Map();
  let current = null;
  let nextTimer;
  const balloonIcon = appIcon.isEmpty() ? { iconType: 'info' } : { iconType: 'custom', icon: appIcon };
  const showNext = () => {
    if (quitting || current || !queue.size) return;
    const [port] = queue.values();
    queue.delete(port.path);
    current = port.path;
    const name = port.friendlyName || port.manufacturer;
    const details = name ? `\n${name}` : '';
    tray.displayBalloon({
      title: `${port.path} が追加されました`,
      content: `クリックしてシリアルモニターを開く${details}`,
      ...balloonIcon,
      respectQuietTime: true
    });
    // Windows may suppress a balloon and skip its dismissal event.
    nextTimer = setTimeout(advance, 35000);
  };
  function advance() {
    if (!current || quitting) return;
    current = null;
    clearTimeout(nextTimer);
    nextTimer = setTimeout(showNext, 250);
  }
  tray.on('balloon-click', () => {
    if (current) showPortMonitor(current);
    advance();
  });
  tray.on('balloon-closed', advance);
  const stopScan = watchPortAdditions(listPorts, (ports) => {
    for (const port of ports) {
      if (port.path !== current) queue.set(port.path, port);
    }
    showNext();
  }, (error) => console.warn('COM port scan:', error.message));
  stopWatching = () => {
    stopScan();
    clearTimeout(nextTimer);
    queue.clear();
  };
}

function handle(action, callback) {
  ipcMain.handle(`monitor:${action}`, (event, data) => {
    const entry = windows.get(event.sender.id);
    if (!entry || event.senderFrame !== event.sender.mainFrame) throw new Error('Invalid monitor window');
    return callback(entry, data);
  });
}

function setupIpc() {
  handle('list-ports', () => listPorts());
  handle('connect', ({ session }, options) => session.connect(options));
  handle('disconnect', ({ session }) => session.disconnect());
  handle('send', ({ session }, input) => session.send(encodeMessage(input)));
  handle('send-control', ({ session }, code) => {
    if (!CONTROL_BYTES.has(code)) throw new Error('未対応の制御文字です。');
    return session.send(Buffer.from([code]));
  });
  handle('start-logging', async (entry) => {
    if (entry.logDialogOpen) return null;
    entry.logDialogOpen = true;
    try {
      const result = await dialog.showSaveDialog(entry.window, {
        title: '受信ログの保存先',
        defaultPath: `serial-${new Date().toISOString().replace(/[:.]/g, '-')}.log`,
        filters: [{ name: '受信ログ', extensions: ['log', 'bin', 'txt'] }, { name: 'すべてのファイル', extensions: ['*'] }]
      });
      if (result.canceled || !result.filePath || entry.window.isDestroyed()) return null;
      return await entry.session.startLogging(result.filePath);
    } finally {
      entry.logDialogOpen = false;
    }
  });
  handle('stop-logging', ({ session }) => session.stopLogging());
  handle('new-window', () => { createMonitor(); });
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.setAppUserModelId(APP_ID);
  Menu.setApplicationMenu(null);

  app.on('window-all-closed', () => {});
  app.on('before-quit', (event) => {
    if (quitReady) return;
    event.preventDefault();
    if (quitting) return;
    quitting = true;
    stopWatching?.();
    const cleanup = [...windows.values()].map(({ session }) => session.dispose());
    void Promise.allSettled([...cleanup, ...pendingDisposals]).then(() => {
      tray?.destroy();
      quitReady = true;
      app.quit();
    });
  });

  const ready = app.whenReady().then(async () => {
    if (quitting) return;
    appIcon = nativeImage.createFromPath(APP_ICON_PATH);
    setupIpc();
    if (!process.argv.includes(BACKGROUND_ARG)) createMonitor();
    if (process.platform === 'win32') await setupTray();
  }).catch((error) => {
    console.error(error);
    app.quit();
  });
  app.on('second-instance', (_event, args) => {
    if (!args.includes(BACKGROUND_ARG)) {
      void ready.then(() => { if (!quitting) showMonitor(); });
    }
  });
}
