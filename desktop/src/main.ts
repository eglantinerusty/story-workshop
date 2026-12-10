import { app, BrowserWindow, Menu, dialog, shell, utilityProcess } from 'electron';
import type { MenuItemConstructorOptions, UtilityProcess } from 'electron';
import { createServer } from 'node:net';
import fs from 'node:fs';
import path from 'node:path';

const APP_NAME = 'Сюжетная мастерская';
const isDev = !app.isPackaged;

// Данные пользователя: в установленном приложении — %AppData%/Сюжетная мастерская,
// при разработке — папка dev-data рядом с исходниками
const baseDir = isDev ? path.join(app.getAppPath(), 'dev-data') : path.join(app.getPath('appData'), APP_NAME);
const settingsPath = path.join(baseDir, 'settings.json');

// Папку данных пользователь может сменить («Файл → Перенести данные…»), выбор — в settings.json
function readDataDirSetting(): string | null {
  try {
    const s = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
    return typeof s?.dataDir === 'string' && s.dataDir.trim() ? s.dataDir : null;
  } catch {
    return null;
  }
}

let dataDir = path.join(baseDir, 'data');
const customDataDir = readDataDirSetting();
if (customDataDir) {
  // Данные лежат в подпапке data выбранной папки (см. moveData)
  const customRoot = path.join(customDataDir, 'data');
  try {
    fs.mkdirSync(customRoot, { recursive: true });
    dataDir = customRoot;
  } catch {
    dialog.showErrorBox(APP_NAME, `Не удалось открыть папку данных:\n${customDataDir}\n\nБудет использована стандартная папка.`);
  }
}
const logFile = path.join(baseDir, 'log.txt');
const appDist = () => (isDev ? path.join(app.getAppPath(), 'app-dist') : path.join(process.resourcesPath, 'app-dist'));

app.setAppUserModelId('com.github.eglantinerusty.story-workshop');
app.setPath('userData', baseDir);

let server: UtilityProcess | null = null;
let quitting = false;

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const port = (srv.address() as { port: number }).port;
      srv.close(() => resolve(port));
    });
  });
}

function startServer(port: number): UtilityProcess {
  const child = utilityProcess.fork(path.join(appDist(), 'server.mjs'), [], {
    serviceName: 'server',
    stdio: isDev ? 'inherit' : 'pipe',
    env: {
      ...process.env,
      HOST: '127.0.0.1',
      PORT: String(port),
      DATA_DIR: dataDir,
      PUBLIC_DIR: path.join(appDist(), 'public'),
      STORY_DESKTOP: '1',
      NODE_ENV: 'production',
    },
  });
  if (!isDev) {
    fs.mkdirSync(baseDir, { recursive: true });
    const log = fs.createWriteStream(logFile, { flags: 'w' });
    child.stdout?.pipe(log);
    child.stderr?.pipe(log);
  }
  child.on('exit', () => {
    server = null;
    if (!quitting) {
      dialog.showErrorBox(APP_NAME, 'Произошла внутренняя ошибка, приложение закроется.');
      app.quit();
    }
  });
  return child;
}

async function waitReady(port: number): Promise<void> {
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/api/auth/me`);
      if (res.ok) return;
    } catch { /* сервер ещё не поднялся */ }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('сервер не запустился');
}

async function moveData(win: BrowserWindow): Promise<void> {
  const picked = await dialog.showOpenDialog(win, {
    title: 'Перенести данные',
    message: 'Выберите папку, где будут храниться проекты',
    buttonLabel: 'Выбрать',
    properties: ['openDirectory', 'createDirectory'],
  });
  if (picked.canceled || !picked.filePaths[0]) return;
  const chosenDir = picked.filePaths[0];
  const targetData = path.join(chosenDir, 'data');
  if (path.resolve(targetData) === path.resolve(dataDir)) return;

  // В папке уже есть данные — переключаемся на них без копирования (так же можно вернуться назад)
  const reuseExisting = fs.existsSync(targetData) && fs.readdirSync(targetData).length > 0;
  const detail = reuseExisting
    ? `В выбранной папке уже есть данные. Приложение начнёт работать с ними, текущие данные останутся на прежнем месте.\n\nПапка: ${chosenDir}`
    : `Проекты будут храниться в:\n${chosenDir}\n\nТекущие данные будут скопированы, прежняя копия останется в:\n${baseDir}\n\nПриложение перезапустится автоматически.`;
  const confirm = await dialog.showMessageBox(win, {
    type: 'question',
    message: 'Перенести данные?',
    detail,
    buttons: ['Продолжить', 'Отмена'],
    defaultId: 0,
    cancelId: 1,
  });
  if (confirm.response !== 0) return;

  // Останавливаем сервер, чтобы файлы не были заняты
  quitting = true;
  await new Promise<void>((resolve) => {
    if (!server) return resolve();
    server.once('exit', () => resolve());
    server.kill();
    setTimeout(resolve, 3000);
  });

  if (!reuseExisting) {
    try {
      await fs.promises.cp(dataDir, targetData, { recursive: true });
      try { fs.renameSync(dataDir, `${dataDir}.backup`); } catch { /* занято — копия останется и на старом месте */ }
    } catch (e) {
      dialog.showErrorBox(APP_NAME, `Не удалось перенести данные: ${(e as Error).message}\n\nДанные остались на прежнем месте, приложение закроется. При следующем запуске оно будет работать как раньше.`);
      app.exit(1);
      return;
    }
  }
  fs.writeFileSync(settingsPath, JSON.stringify({ dataDir: chosenDir }, null, 2));
  app.relaunch();
  app.exit(0);
}

function buildMenu(): void {
  const devTools: MenuItemConstructorOptions[] = isDev
    ? [{ label: 'Инструменты разработчика', role: 'toggleDevTools' }, { type: 'separator' }]
    : [];
  const template: MenuItemConstructorOptions[] = [
    {
      label: 'Файл',
      submenu: [
        { label: 'Открыть папку данных', click: () => void shell.openPath(dataDir) },
        {
          label: 'Перенести данные в другую папку…',
          click: () => {
            const win = BrowserWindow.getAllWindows()[0];
            if (win) void moveData(win);
          },
        },
        { type: 'separator' },
        { label: 'Выход', role: 'quit' },
      ],
    },
    {
      label: 'Правка',
      submenu: [
        { label: 'Отменить', role: 'undo' },
        { label: 'Повторить', role: 'redo' },
        { type: 'separator' },
        { label: 'Вырезать', role: 'cut' },
        { label: 'Копировать', role: 'copy' },
        { label: 'Вставить', role: 'paste' },
        { label: 'Выделить всё', role: 'selectAll' },
      ],
    },
    {
      label: 'Вид',
      submenu: [
        { label: 'Обновить', role: 'reload' },
        ...devTools,
        { label: 'Масштаб больше', role: 'zoomIn' },
        { label: 'Масштаб меньше', role: 'zoomOut' },
        { label: 'Обычный масштаб', role: 'resetZoom' },
        { type: 'separator' },
        { label: 'Во весь экран', role: 'togglefullscreen' },
      ],
    },
    { label: 'Справка', submenu: [{ label: 'О программе', role: 'about' }] },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function createWindow(port: number): void {
  const win = new BrowserWindow({
    width: 1280,
    height: 840,
    minWidth: 480,
    minHeight: 480,
    title: APP_NAME,
    backgroundColor: '#f4ecd8',
    show: false,
    webPreferences: { sandbox: true },
  });
  win.once('ready-to-show', () => win.show());
  win.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url);
    return { action: 'deny' };
  });
  win.on('page-title-updated', (e) => e.preventDefault());
  void win.loadURL(`http://127.0.0.1:${port}/`);
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    const win = BrowserWindow.getAllWindows()[0];
    if (win) {
      if (win.isMinimized()) win.restore();
      win.focus();
    }
  });
  app.whenReady().then(async () => {
    try {
      const port = process.env.STORY_PORT ? Number(process.env.STORY_PORT) : await freePort();
      fs.mkdirSync(dataDir, { recursive: true });
      server = startServer(port);
      await waitReady(port);
      app.setAboutPanelOptions({ applicationName: APP_NAME, applicationVersion: app.getVersion() });
      buildMenu();
      createWindow(port);
      console.log(`Сюжетная мастерская: http://127.0.0.1:${port}  (данные: ${dataDir})`);
    } catch (e) {
      dialog.showErrorBox(APP_NAME, `Не удалось запустить приложение: ${(e as Error).message}`);
      app.quit();
    }
  });
  app.on('window-all-closed', () => app.quit());
  app.on('before-quit', () => {
    quitting = true;
    server?.kill();
  });
}
