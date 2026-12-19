// Electron メインプロセス
const { app, BrowserWindow, ipcMain, dialog, shell, Notification, safeStorage, powerMonitor, systemPreferences } = require('electron');
const path = require('path');

// 承認用の MCP サーバーとして呼ばれたのに ELECTRON_RUN_AS_NODE が効かなかったとき
// （Windows、特に WSL の中の claude から呼ばれたときに起きる）は、ウィンドウを開かない。
// ELECTRON_RUN_AS_NODE を付けて自分を起動し直し、標準入出力をそのまま渡して MCP サーバーとして動かす。
// 起動し直せないときは、この場で MCP サーバーとして動く（stdin が閉じたら終わる）
if (require('./src/launch-mode').isMcpLaunch(process.argv)) {
  const re = require('./src/launch-mode').nodeRelaunch(process.execPath, process.argv, process.env);
  const inProcess = () => require('./src/permission-mcp').start();
  if (!re) {
    inProcess();
  } else {
    const child = require('child_process').spawn(re.file, re.args, { env: re.env, cwd: re.cwd, stdio: 'inherit', windowsHide: true });
    child.on('error', inProcess);
    child.on('exit', (code) => app.exit(code ?? 0));
  }
  return;
}
// CLI（wtk）として呼ばれたとき（AppImage の「--kanban-cli」か、ELECTRON_RUN_AS_NODE が効かなかったとき）は、
// ウィンドウを開かずに Node として起動し直し、CLI（src/kanban-cli.js）を動かす。標準入出力はそのまま渡す（wtk mcp のため）
if (require('./src/launch-mode').cliArgsStart(process.argv) >= 0) {
  const lm = require('./src/launch-mode');
  const script = path.join(__dirname, 'src', 'kanban-cli.js').replace('app.asar', 'app.asar.unpacked');
  const extraEnv = {
    // 常駐モードで自動で起動するときの exe（AppImage は中の exe ではなく AppImage 自体）
    WORKTREE_KANBAN_APP: process.env.APPIMAGE || process.execPath,
    WORKTREE_KANBAN_APP_ARGS: app.isPackaged ? '' : JSON.stringify([app.getAppPath()]),
    WORKTREE_KANBAN_DATA_DIR: process.env.WORKTREE_KANBAN_DATA_DIR || (app.commandLine.hasSwitch('user-data-dir') ? app.commandLine.getSwitchValue('user-data-dir') : path.join(app.getPath('appData'), 'agent-kanban')),
  };
  const re = lm.cliRelaunch(process.execPath, process.argv, process.env, script, extraEnv);
  const inProcess = () => {
    Object.assign(process.env, extraEnv);
    require('./src/kanban-cli').main(process.argv.slice(lm.cliArgsStart(process.argv))).then((code) => app.exit(code || 0), () => app.exit(1));
  };
  if (!re) inProcess();
  else {
    const child = require('child_process').spawn(re.file, re.args, { env: re.env, stdio: 'inherit', windowsHide: true });
    child.on('error', inProcess);
    child.on('exit', (code) => app.exit(code ?? 0));
  }
  return;
}
// 常駐モード（--headless）: ウィンドウを開かずに、スケジューラ・Issue の監視・Slack・遠隔操作のホストだけを動かす（src/headless.js）
const headlessLib = require('./src/headless');
const headlessOpts = headlessLib.parseHeadlessOptions(process.argv, process.env);
const HEADLESS = headlessOpts.headless;
// エージェントやタスクのスクリプトに引き継がない（開発中のアプリを動かしたとき、常駐モードになってしまうため）
delete process.env[headlessLib.ENV_HEADLESS];
const appMode = HEADLESS ? 'headless' : 'desktop';
if (HEADLESS) {
  // 画面を描かないので GPU は使わない。Linux のサーバー（画面なし）でも起動できるようにする
  app.disableHardwareAcceleration();
  // GPU の子プロセスを作らない。systemd などがプロセスのグループごと SIGTERM を送ると、子が先に落ちて
  // 本体も道連れになり、実行中のタスクをコミットする前に終わってしまうため
  app.commandLine.appendSwitch('disable-gpu');
  app.commandLine.appendSwitch('in-process-gpu');
  if (process.platform === 'linux' && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY && !app.commandLine.hasSwitch('ozone-platform')) {
    app.commandLine.appendSwitch('ozone-platform', 'headless');
  }
}
// データの場所はパッケージ名から決まるので、Agent Kanban のころの場所に固定する（名前を変えてもボードをそのまま使う）。
// --user-data-dir を渡したときは、そちらを使う（別のデータで動かすとき）
const dataDir = app.commandLine.hasSwitch('user-data-dir') ? app.commandLine.getSwitchValue('user-data-dir') : path.join(app.getPath('appData'), 'agent-kanban');
// アプリは1つだけ起動する（デスクトップ版と常駐モードも、同じボードを同時には動かさない）。
// デスクトップ版の2つ目は、すぐ終えて今のウィンドウを前に出す（second-instance）。
// 常駐モードが動いているときや、常駐モードの2つ目は、理由を出して終わる
if (!app.requestSingleInstanceLock({ mode: appMode })) {
  // 断る理由は、このマシンで選んでいる言語で出す
  require('./renderer/i18n').setLanguage(require('./src/store').languageForBoardFile(path.join(dataDir, 'board.json')));
  const plan = headlessLib.secondInstancePlan(appMode, headlessLib.readLockInfo(dataDir));
  if (plan.action === 'refuse') {
    console.error(plan.message);
    if (!HEADLESS) dialog.showErrorBox('Worktree Kanban', plan.message);
    app.exit(1);
  } else app.quit();
  return;
}

const { Store, languageForBoardFile, assertLanguage } = require('./src/store');
const I18n = require('./renderer/i18n');
const Budget = require('./renderer/budget');
const { tr } = I18n;
const { AgentManager } = require('./src/agent');
const { PermissionServer } = require('./src/permission-server');
const git = require('./src/git');
const { PromptRefs } = require('./src/prompt-refs');
const promptRefs = new PromptRefs({ git: git.git, listIssues: (repoPath) => require('./src/github').listIssues(repoPath) });
const wsl = require('./src/wsl');
const editors = require('./src/editors');
const { fixPath, resolveCommand } = require('./src/env');
const providers = require('./src/providers');
const { cleanScript } = require('./src/worktree-scripts');
const SharedSettings = require('./src/shared-settings');
const ColumnsFile = require('./src/board-columns-file');
// ボードの列とレーンの設定（リポジトリごと。ファイルが変わったときだけ読み直す）
const boardColumns = ColumnsFile.createColumnsCache();
let lastColumnsRead = null;
const { RemoteHost, RemoteClient, Reconnector, DEFAULT_PORT, isProxyChannel, isLocalChannel, routeSide, stripRouting, stripLocalSettings, droppedSettingKeys, droppedSettingsMessage, composeTabs, VIEW_CHANNELS, connectionKey, upsertConnectionHistory, removeConnectionHistory, findConnectionHistory, publicConnectionHistory, restoreLocalLanguage, terminalSide } = require('./src/remote');
const { SshTunnel, isLoopbackHost, sshHostInfo } = require('./src/ssh-tunnel');
const sshKey = require('./src/ssh-key');
const dirBrowse = require('./src/dir-browse');
const { Updater } = require('./src/updater');
const { Scheduler } = require('./src/scheduler');
const trackersRegistry = require('./src/trackers');
const { SecretStore } = require('./src/secrets');
const { SlackBridge } = require('./src/slack');
const { HookRunner } = require('./src/hooks');
const { NotionPoster } = require('./src/notion');
const { DigestRunner } = require('./src/digest');
const { MobileServer } = require('./src/mobile-server');
const { ApiServer, API_READ_CHANNELS, writeDiscovery: writeApiDiscovery, clearDiscovery: clearApiDiscovery } = require('./src/api-server');
const { createApiOps } = require('./src/api-ops');
const cliShim = require('./src/cli-shim');
const { CloudflareTunnel, findCloudflared, installHint } = require('./src/cloudflare-tunnel');
const { createScheduleApi, notificationClickPlan } = require('./src/schedule-wiring');
const { TerminalManager } = require('./src/terminal');
const fs = require('fs');
const voice = require('./src/voice');
// getUserMedia の求めが、マイク（音）だけか
const micOnlyRequest = (details) => {
  const types = (details && details.mediaTypes) || [];
  return types.length > 0 && types.every((t) => t === 'audio');
};

// Finder やスタートメニューから起動しても claude / git / node が見つかるようにする
fixPath();
if (process.platform === 'win32') app.setAppUserModelId('dev.agentkanban.app'); // Windows の通知に必要
if (!app.commandLine.hasSwitch('user-data-dir')) app.setPath('userData', dataDir);

// 起動したあとにアプリの中身（app.asar）が入れ替えられたか（アップデートを起動中に入れたとき）。
// 入れ替わったまま古いプロセスで新しいウィンドウを開くと、ファイルの位置がずれて画面が壊れるので、再起動する
const appStamp = (() => {
  if (!app.isPackaged) return null;
  try {
    const st = require('original-fs').statSync(app.getAppPath()); // asar を書庫ファイルとして調べる
    return `${st.ino}:${st.size}:${st.mtimeMs}`;
  } catch {
    return null;
  }
})();
function appReplaced() {
  if (!appStamp) return false;
  try {
    const st = require('original-fs').statSync(app.getAppPath());
    return `${st.ino}:${st.size}:${st.mtimeMs}` !== appStamp;
  } catch {
    return true;
  }
}

let win = null;
let tray = null; // メニューバー（タスクトレイ）の常駐（src/tray.js）。常駐モードでは作らない
let quitState = 'idle'; // 終了の流れ: idle → confirming → stopping → done
let store;
let agents;
let trackers; // 課題管理・チャットサービスとの連携（src/trackers）
let slack; // Slack への通知と、Slack からの開始（src/slack.js）
let hooks; // 決まったときに動く自分用のスクリプト・Webhook（src/hooks.js）
let digest = null; // 日・週のまとめ（src/digest.js）。画面とスケジューラから使う
let permServer;
let remoteHost = null;
let mobileServer = null; // スマホ用のサーバー（src/mobile-server.js）
let mobileTunnel = null; // 外からスマホ用のサーバーへつなぐ Cloudflare Tunnel
let mobilePair = null; // 画面に出したペアリングコード（{ code, expiresAt }）。QR に入れる URL を作るため
let visualCompare = null; // 変更の前と後の画面を並べて比べる（src/visual-compare.js）
let agentVerify = null; // エージェント自身による画面での動作確認と録画（src/agent-verify.js）
let recap = null; // タスクの振り返り（GIF・スライド。src/recap.js）
let secretStore = null; // OS の安全な保存先に置く秘密（連携のトークン・名前付きトンネルのトークン）
let remoteClient = null;
let sshTunnel = null;
let reconnector = null; // 前回の接続を再開する（起動時・切れたとき）
// クライアントとして接続中に、画面で見ているのがホストのタブ（'host'）か、このマシンのタブ（'local'）か
// 'local' のあいだは、ボードの操作をこのマシンで行う（ホストとこのマシンのエージェントを並べて動かせる）
let clientView = 'host';
let hostBoardCache = null; // ホストから最後に届いたボード（このマシンのタブを見ているあいだも、ホストのタブを出すため）
let scheduler = null; // スケジュールの実行（アプリの起動中だけ動く）
let updater = null; // アプリの更新（新しい版を調べて、入れ替えて起動し直す）
let updateResult = null; // 前回の起動で更新したときの結果（{ ok, from, to, log }）。画面に一度だけ知らせる
let quittingForUpdate = false; // 更新のために終了するところ（実行中のタスクの確認は画面で済ませている）
const localHandlers = new Map();

// アプリの画面のウィンドウ（メインと、タスクの詳細を出す別ウィンドウ）で同じにする設定
function appWebPreferences() {
  return {
    preload: path.join(__dirname, 'preload.js'),
    contextIsolation: true,
    nodeIntegration: false,
    sandbox: true,
    // 詳細の「ブラウザ」タブ（タスクの開発サーバーのプレビュー）に <webview> を使う。中身は下の will-attach-webview で縛る
    webviewTag: true,
  };
}

// アプリの画面以外へは移動させない。新しいウインドウも開かせない（リンクは open:external で http(s) の URL だけをデフォルトブラウザで開く）
function guardAppContents(contents) {
  guardPreviewWebviews(contents);
  const appUrl = require('url').pathToFileURL(path.join(__dirname, 'renderer', 'index.html')).href;
  contents.on('will-navigate', (e, url) => {
    if (String(url).split(/[?#]/)[0] !== appUrl) e.preventDefault();
  });
  contents.setWindowOpenHandler(() => ({ action: 'deny' }));
}

// アプリの画面（メイン・別ウィンドウ）か
const isAppContents = (wc) => !!wc && ((win && !win.isDestroyed() && wc === win.webContents) || !!popouts?.has(wc));

// ダイアログを出す先: 前に出ているアプリのウィンドウ（別ウィンドウから開いたときはそちら）。無ければメイン
function dialogParent() {
  const f = BrowserWindow.getFocusedWindow();
  if (f && !f.isDestroyed() && isAppContents(f.webContents)) return f;
  return win && !win.isDestroyed() ? win : undefined;
}

function createWindow() {
  setupPreviewSession();
  win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 960,
    minHeight: 600,
    title: 'Worktree Kanban',
    backgroundColor: '#0f1115',
    webPreferences: appWebPreferences(),
  });
  guardAppContents(win.webContents);
  // マイクは、アプリの画面（指示の音声入力）が音だけを求めたときだけ許す（カメラ・画面の共有は許さない）
  win.webContents.session.setPermissionRequestHandler((wc, permission, cb, details) => {
    if (permission === 'media' && popouts.has(wc)) return cb(micOnlyRequest(details)); // タスクの別ウィンドウ
    if (permission === 'media') return cb(wc === win?.webContents && micOnlyRequest(details));
    cb(permission === 'clipboard-sanitized-write');
  });
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  win.on('closed', () => {
    win = null;
    // 動作確認の見えないウィンドウが残っていると、Windows・Linux で閉じてもアプリが終わらないので閉じる
    // タスクの別ウィンドウも同じ（メインのウィンドウを閉じたらアプリを終える）
    if (!HEADLESS && process.platform !== 'darwin') {
      agentVerify?.closeAll();
      popouts.closeAll();
    }
  });
  // Windows / Linux はウインドウを閉じるとアプリも終わるので、閉じる前に終了の確認を出す（キャンセルならウインドウを残す）
  win.on('close', (e) => {
    if (process.platform === 'darwin' || quitState === 'done' || !agents) return;
    const { running, queued } = agents.activeCount();
    if (!running && !queued) return;
    e.preventDefault();
    app.quit();
  });
}

// タスクの詳細を出す別ウィンドウ（src/popout-windows.js）。index.html?popout=<タスクの ID> を開く
const PopoutLib = require('./src/popout-windows');
const popouts = new PopoutLib.PopoutWindows({
  create: (cardId, bounds) => {
    setupPreviewSession();
    const { center, ...b } = bounds;
    const w = new BrowserWindow({
      ...b,
      center: !!center,
      minWidth: 600,
      minHeight: 420,
      title: 'Worktree Kanban',
      backgroundColor: '#0f1115',
      webPreferences: appWebPreferences(),
    });
    guardAppContents(w.webContents);
    w.loadFile(path.join(__dirname, 'renderer', 'index.html'), { query: PopoutLib.popoutQuery(cardId) });
    return w;
  },
  bounds: () => ({ displays: require('electron').screen.getAllDisplays(), mainBounds: win && !win.isDestroyed() ? win.getBounds() : null }),
  // どのタスクを別ウィンドウで出しているかが変わった: メインの画面（ボードのカードを押したら前に出す）と、ボード（ほかのリポジトリのタスク）を更新する
  onChange: (ids) => {
    send('popout:changed', ids);
    if (store && agents) notifyBoard();
  },
});
// 別ウィンドウで出しているのに今のボードに無いタスク（ほかのリポジトリのタブのもの）を、画面に送るボードに足す
const withPopouts = (board) => PopoutLib.withPopoutCards(board, popouts.cardIds(), (ids) => agents.publicCards(null, { ids }));

// 内蔵ブラウザの <webview>。決まったセッション（アプリの画面とは別）で、Node もプリロードも使わせず、http(s) のページだけを開く。
// ポップアップ（target="_blank" など）は開かず、http(s) ならデフォルトブラウザで開く。カメラ・位置情報などの許可は出さない
const PREVIEW_PARTITION = 'persist:worktree-kanban-preview';
const BrowserPasswordsLib = require('./src/browser-passwords');
let browserPasswords = null; // 内蔵ブラウザで覚えたパスワード（src/browser-passwords.js）
const previewGuests = new Map(); // <webview> の webContents の id → パスワードの見張り（保存するかを聞いているログイン）
function previewUrlAllowed(url) {
  return url === 'about:blank' || !!require('./src/external-url').externalUrl(url);
}
function guardPreviewWebviews(contents) {
  contents.on('will-attach-webview', (e, prefs, params) => {
    delete prefs.preload;
    delete prefs.preloadURL;
    prefs.nodeIntegration = false;
    prefs.nodeIntegrationInSubFrames = false;
    prefs.contextIsolation = true;
    prefs.sandbox = true;
    prefs.webSecurity = true;
    prefs.allowRunningInsecureContent = false;
    if (params.partition !== PREVIEW_PARTITION || !previewUrlAllowed(params.src || 'about:blank')) e.preventDefault();
  });
  contents.on('did-attach-webview', (_e, guest) => {
    // パスワードを覚えて入れる（パスワードはメインプロセスの中だけで扱い、画面にはサイトとユーザー名だけを知らせる）
    if (browserPasswords) {
      const watch = BrowserPasswordsLib.attach(guest, { store: browserPasswords, offer: (o) => send('browser:passwordOffer', o), credentialFor: (url) => (visualCompare ? visualCompare.credentialForUrl(url) : null) });
      previewGuests.set(guest.id, watch);
      guest.once('destroyed', () => previewGuests.delete(guest.id));
    }
    guest.setWindowOpenHandler(({ url }) => {
      if (require('./src/external-url').externalUrl(url)) shell.openExternal(url).catch(() => {});
      return { action: 'deny' };
    });
    guest.on('will-navigate', (e, url) => {
      if (!previewUrlAllowed(url)) e.preventDefault();
    });
    guest.on('will-redirect', (e, url) => {
      if (!previewUrlAllowed(url)) e.preventDefault();
    });
  });
}
let previewSessionReady = false;
function setupPreviewSession() {
  if (previewSessionReady) return;
  previewSessionReady = true;
  const ses = require('electron').session.fromPartition(PREVIEW_PARTITION);
  ses.setPermissionRequestHandler((_wc, permission, cb) => cb(permission === 'clipboard-sanitized-write' || permission === 'fullscreen'));
  ses.setPermissionCheckHandler((_wc, permission) => permission === 'clipboard-sanitized-write' || permission === 'fullscreen');
}

// アプリの中のターミナル（src/terminal.js）。スマホから使ってよい操作（設定で許可したときだけ）
let terminals = null;
const TERMINAL_CHANNELS = new Set(['terminal:available', 'terminal:open', 'terminal:attach', 'terminal:read', 'terminal:write', 'terminal:resize', 'terminal:close', 'terminal:list']);

function send(channel, payload) {
  sendMain(channel, payload);
  // タスクの詳細を出している別ウィンドウにも同じものを送る（ボード・ログ・ターミナルの出力など）
  for (const w of popouts.windows()) w.webContents.send(channel, payload);
}
// メインのウィンドウだけに送る（カードを開く知らせなど、別ウィンドウで受けると出しているタスクが替わってしまうもの）
function sendMain(channel, payload) {
  if (win && !win.isDestroyed()) win.webContents.send(channel, payload);
}

// 承認と質問の受信箱は、タブを開いていないものも含めて全部のリポジトリから集める（src/inbox.js）
const Inbox = require('./src/inbox');
const AllBoardModel = require('./renderer/all-board-model');
function boardState() {
  const { cleanRepoTabs, repoTabSummary } = require('./src/store');
  const tabPaths = cleanRepoTabs(store.settings.repoTabs, store.settings.repoPath);
  const repoTabs = repoTabSummary(tabPaths, store.cards, store.settings);
  // 全部のリポジトリのボード・タイムライン用に、今のリポジトリ以外のタブのカードも渡す（重い項目は外す。renderer/all-board-model.js）
  const tabCards = tabPaths.filter((p) => p !== store.settings.repoPath).flatMap((p) => agents.publicCards(p).map(AllBoardModel.slimCard));
  // runningAll: 同時に動かす数の上限は全部のリポジトリで共有するので、画面の「実行中 N/上限」は全部を数える
  const runningAll = store.cards.filter((c) => c.status === 'running' && c.kind !== 'chat').length;
  return { settings: store.settings, repoTabs, tabCards, runningAll, issueProviders: trackersRegistry.issueProviderMeta(), trackerStatus: trackers.statusMap(), cards: agents.publicCards(store.settings.repoPath), totalCostUsd: store.totalCost(store.settings.repoPath), notifications: agents.listNotifications(store.settings.repoPath), schedules: store.schedulesOf(store.settings.repoPath).map((x) => (scheduler && scheduler.isWaitingIdle(x.id) ? { ...x, waitingIdle: true } : x)), cycles: store.cyclesOf(store.settings.repoPath), play: store.play, boardColumns: boardColumnsState(store.settings.repoPath), repoMap: agents.repoMapStatus(store.settings.repoPath), inbox: Inbox.collect(store.cards) };
}

// 留守のあいだのまとめ。タブで開いているリポジトリのカードを、優先順にまとめる
function awaySummary(arg) {
  const { cleanRepoTabs } = require('./src/store');
  const AwayModel = require('./renderer/away-model');
  const repos = cleanRepoTabs(store.settings.repoTabs, store.settings.repoPath);
  const since = arg && typeof arg === 'object' ? Number(arg.since) || 0 : 0;
  return { ...AwayModel.summarize(store.cards, { since, repos }), repos };
}

// 画面に渡すボードの列の設定（ファイルがあるか・読めなかった理由も）
function boardColumnsState(dir) {
  const r = boardColumns.get(dir);
  return { config: r.config, exists: r.exists, error: r.error, file: ColumnsFile.COLUMNS_REL };
}

// 画面に渡すボード。クライアントとして接続中は、見ている側（ホスト / このマシン）のボードに、両方のタブを並べて載せる
// このマシンのタブは画面に出すだけで、ホストへは送らない（ホストの画面にはホストのタブだけが出る）
function viewBoard() {
  const local = boardState();
  const board = withPopouts(!remoteClient?.connected || !hostBoardCache ? withRemoteSession(composeTabs(null, local, 'local')) : withRemoteSession(composeTabs(hostBoardCache, local, clientView)));
  // 言語はこのマシンの設定。ホストのボードを見ていても、ホストの言語では置き換えない
  if (board.settings) return { ...board, settings: { ...board.settings, language: store.settings.language } };
  return board;
}

function remoteSession() {
  const h = remoteHost?.status() || {};
  const c = remoteClient?.status() || {};
  return {
    role: c.connected ? 'client' : h.listening ? 'host' : 'local',
    host: {
      enabled: !!store.settings.remoteHostEnabled,
      listening: !!h.listening,
      port: h.port || store.settings.remotePort || DEFAULT_PORT,
      pairCode: h.pairCode || null,
      pairExpiresAt: h.pairExpiresAt || 0,
      pairedCount: h.pairedCount || (store.settings.remotePairTokens || []).length,
      clients: h.clients || 0,
    },
    client: {
      connected: !!c.connected,
      mode: store.settings.remoteClientMode === 'direct' ? 'direct' : 'ssh',
      host: store.settings.remoteClientHost || '127.0.0.1',
      port: store.settings.remoteClientPort || DEFAULT_PORT,
      hasToken: !!(store.settings.remoteClientToken || c.hasToken),
      sshHost: store.settings.remoteSshHost || '',
      sshUser: store.settings.remoteSshUser || '',
      sshPort: store.settings.remoteSshPort || 22,
      sshKey: store.settings.remoteSshKey || '',
      sshPath: store.settings.remoteSshPath || 'ssh',
      tunnel: !!sshTunnel?.active(),
      // 前回の接続先とトークンが残っていて、ワンクリックで再開できる
      canResume: canResumeRemote(),
      reconnecting: reconnector?.status() || null,
      resumeError: resumeError || '',
      // これまでつないだ接続先（新しい順・トークンは渡さない）。RC設定でカードにして選べるようにする
      history: publicConnectionHistory(store.settings.remoteClientHistory),
      currentId: connectionKey(currentConnection()),
      // 接続中に見ているタブの側（'host' / 'local'）
      view: c.connected ? clientView : 'host',
    },
  };
}

function withRemoteSession(state) {
  return { ...state, remoteSession: remoteSession() };
}

let boardTimer = null;
// リポジトリの共有ファイル（.worktree-kanban/settings.json）を読み直して、ファイルの値をそのプロジェクトの設定に当てる
function refreshShared(dir) {
  const d = String(dir || '').trim();
  if (!d || !store) return { exists: false, values: {}, ignored: [], error: '', file: '' };
  const shared = SharedSettings.readShared(d, require('./src/store').SHARED_SPEC);
  const prevInfo = JSON.stringify(store.sharedInfo(d));
  const changed = store.applyShared(d, shared);
  if (changed && d === store.settings.repoPath) store.settings.defaultAgent = providers.defaultTaskRefOf(store.settings);
  if (changed || JSON.stringify(store.sharedInfo(d)) !== prevInfo) store.save();
  if (changed) {
    notifyBoard();
    agents?.pump();
  }
  return shared;
}

const SCRIPT_KIND_LABELS = { setup: 'セットアップスクリプト', teardown: '片付けスクリプト', run: '実行スクリプト' };

// 共有ファイルのスクリプトを動かしてよいか、このマシンの画面で聞く（常駐モードは聞く相手がいないので動かさない。設定画面から許可できる）
async function confirmSharedScript({ repoPath, kind, script }) {
  const name = tr(SCRIPT_KIND_LABELS[kind] || 'スクリプト');
  if (HEADLESS || !win || win.isDestroyed()) {
    if (HEADLESS) headlessLib.log(`${repoPath}: ${SharedSettings.SHARED_REL} の${SCRIPT_KIND_LABELS[kind] || 'スクリプト'}をまだ許可していないので動かしません（設定の「チームで共有」で許可できます）`);
    return false;
  }
  const body = String(script || '');
  const { response } = await dialog.showMessageBox(win, {
    type: 'warning',
    buttons: [tr('動かす'), tr('動かさない')],
    defaultId: 1,
    cancelId: 1,
    title: tr('リポジトリで共有しているスクリプト'),
    message: tr('リポジトリの {file} にある{name}を動かしますか？', { file: SharedSettings.SHARED_REL, name }),
    detail: tr('{repo}\n\nリポジトリに入っている設定なので、初めて動かすときと中身が変わったときに確かめます。中身を見て、信用できるときだけ動かしてください。\n\n{script}', { repo: repoPath, script: body.length > 3000 ? `${body.slice(0, 3000)}\n…` : body }),
  });
  return response === 0;
}

let playSnaps = null; // 遊びの要素: カードの前の写し（Play.step）
function notifyBoard() {
  if (boardTimer) return;
  boardTimer = setTimeout(() => {
    boardTimer = null;
    // 遊びの要素の記録（完了・マージの数と実績）。ボードの変化はここに集まるので、送る前に前の写しとくらべる
    try {
      playSnaps = store.observePlay(playSnaps).snaps;
    } catch {
      /* 記録できなくても、ボードは送る */
    }
    // このマシンにつないでいる操作側へは、いつもこのマシンだけのボードを送る
    // （このマシンが別のホストにつないでいても、そのホストのタブやカードは混ぜない）
    const own = withRemoteSession(boardState());
    remoteHost?.broadcast('board:changed', own);
    mobileServer?.broadcast('board:changed', own);
    // クライアント接続中の画面には、ホストのタブと並べて出す
    send('board:changed', remoteClient?.connected ? viewBoard() : withPopouts(own));
    // メニューバー（タスクトレイ）の数と小窓は、いつもこのマシンの全部のタスクから数える
    tray?.update();
  }, 120);
}

function notifyRemoteOnly() {
  send('remote:changed', remoteSession());
  if (!remoteClient?.connected) notifyBoard();
}

// ローカル処理。クライアント接続中は、見ている側（またはリポジトリの操作で選んだ側）がホストなら PROXY 対象をホストへ転送する
async function dispatch(channel, arg) {
  if (remoteClient?.connected && !isLocalChannel(channel)) {
    // ターミナルの一覧は、ホストとこのマシンの両方を並べる（画面の下のパネルは、どちらのタブを見ていても両方を出す）
    if (channel === 'terminal:list') {
      const local = terminals ? terminals.list().map((t) => ({ ...t, remote: false })) : [];
      const host = await remoteClient.invoke('terminal:list').catch(() => []); // 古い版のホストには無い
      return [...(Array.isArray(host) ? host : []).map((t) => ({ ...t, remote: true })), ...local];
    }
    const side = terminalSide(channel, arg, terminals?.prefix) || routeSide(channel, arg, clientView);
    if (side === 'host' && channel === 'terminal:openExternal') throw new Error(tr('ホストのタブでは、外部のターミナルでは開けません（ホスト側で開いてください）'));
    if (side === 'host') {
      // 手元のボードを触る操作（リポジトリの選択ダイアログなど）は、ホストの画面に出てしまうので止める
      if (!isProxyChannel(channel)) throw new Error(tr('ホストのタブではこの操作を使えません（このマシンのタブで行うか、ホスト側で行ってください）'));
      if (channel === 'settings:update') arg = stripLocalSettings(arg);
      const data = await remoteClient.invoke(channel, stripRouting(arg));
      // 古い版のホストは知らない設定を黙って捨てる。「保存しました」と出て残らないので、エラーにして知らせる
      if (channel === 'settings:update') {
        const dropped = droppedSettingKeys(stripRouting(arg), data);
        if (dropped.length) throw new Error(droppedSettingsMessage(dropped));
        // ホストの設定そのものには language が無い（あってもホストの言語）。画面へ返す前に手元の言語を入れ直す
        return restoreLocalLanguage(data, store.settings);
      }
      if (channel === 'board:get' && data && typeof data === 'object') {
        hostBoardCache = data;
        return viewBoard();
      }
      if (VIEW_CHANNELS.has(channel)) setClientView('host');
      // ホストの最後のタブを閉じたら、このマシンのタブを見る
      else if (channel === 'repo:closeTab' && data === '') setClientView('local');
      return data;
    }
    const fn = localHandlers.get(channel);
    if (!fn) throw new Error(tr('未対応の操作です: {channel}', { channel }));
    const data = await fn(arg);
    if (VIEW_CHANNELS.has(channel) && data) setClientView('local');
    // このマシンの最後のタブを閉じたら、ホストのタブを見る
    else if (channel === 'repo:closeTab' && data === '') setClientView('host');
    return data;
  }
  const fn = localHandlers.get(channel);
  if (!fn) throw new Error(tr('未対応の操作です: {channel}', { channel }));
  return fn(arg);
}

// 見ている側を変える（タブを切り替えた・リポジトリを開いた）
function setClientView(side) {
  if (clientView === side) return;
  clientView = side;
  notifyBoard();
}

// エラーはメッセージだけをきれいに返す
// WSL のリポジトリなら、WSL の中の ~/.claude からスキルと会話を読む（会話を消すときも同じ場所）
async function claudeConfigFor(repo) {
  const w = wsl.parseWslPath(repo);
  return w ? (await wsl.claudeConfigDir(w.distro)) || undefined : undefined;
}

// マージ・PR の画面で選んだ ADR の下書きの扱い（承認ならその題名・本文。残さないなら dismiss）
function cleanAdrChoice(adr) {
  if (!adr || typeof adr !== 'object') return undefined;
  if (adr.approve === false) return { approve: false };
  return { approve: true, title: typeof adr.title === 'string' ? adr.title : undefined, body: typeof adr.body === 'string' ? adr.body : undefined };
}

function handle(channel, fn) {
  localHandlers.set(channel, fn);
  ipcMain.handle(channel, async (_e, arg) => {
    try {
      return { ok: true, data: await dispatch(channel, arg) };
    } catch (err) {
      return { ok: false, error: (err && err.message) || String(err) };
    }
  });
}

// ssh のパス。Windows は PATH に無くても標準の OpenSSH クライアントの場所を見る
function sshCommand(setting) {
  const cmd = String(setting || '').trim() || 'ssh';
  const found = resolveCommand(cmd);
  if (found) return found;
  if (process.platform === 'win32' && cmd === 'ssh') {
    const win = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'OpenSSH', 'ssh.exe');
    if (resolveCommand(win)) return win;
  }
  return cmd;
}

async function startRemoteHost() {
  const port = store.settings.remotePort || DEFAULT_PORT;
  if (!remoteHost) {
    remoteHost = new RemoteHost({
      port,
      tokens: store.settings.remotePairTokens || [],
      onTokens: (tokens) => {
        store.settings.remotePairTokens = tokens;
        store.save();
      },
      invoke: (channel, arg) => {
        const fn = localHandlers.get(channel);
        if (!fn || !isProxyChannel(channel)) throw new Error(tr('この操作は遠隔では使えません: {channel}', { channel }));
        // 操作側へは、このマシンのボードだけを返す（画面用の viewBoard は、このマシンが別のホストにつないでいると
        // そのホストのタブとカードが混ざり、操作側に「自分の PC のリポジトリ」が出てしまう）
        if (channel === 'board:get') return withRemoteSession(boardState());
        return fn(arg);
      },
    });
    remoteHost.on('changed', notifyRemoteOnly);
  }
  await remoteHost.start(port);
  store.settings.remoteHostEnabled = true;
  store.settings.remotePort = remoteHost.port;
  store.save();
  notifyRemoteOnly();
  return remoteSession();
}

// ---- スマホから使う（src/mobile-server.js と src/cloudflare-tunnel.js） ----
// スマホ用のサーバーは 127.0.0.1 で待ち受け、外からは Cloudflare Tunnel だけが届く。
// スマホが見るのは、いつもこのマシンのボード（このマシンが別のホストにつないでいても、そのホストのボードは混ぜない）
const MOBILE_TOKEN_SECRET = 'mobile:namedTunnelToken';
// 見るだけの操作。これ以外の操作は、どのスマホから行ったかを記録に残す
const MOBILE_READ_CHANNELS = new Set(['board:get', 'away:summary', 'card:logs', 'card:diff', 'card:markSeen', 'notifications:read', 'skills:list', 'sessions:list']);

function mobileCloudflared() {
  const found = findCloudflared(store.settings.cloudflaredPath || '');
  return { path: found || '', hint: installHint(process.platform) };
}

function mobilePublicUrl() {
  const t = mobileTunnel?.status();
  return t && t.state === 'running' && t.url ? t.url : '';
}

function mobileStatus() {
  const server = mobileServer?.status() || { listening: false, port: store.settings.mobilePort, pairCode: null, devices: [] };
  if (!server.devices || !server.devices.length) server.devices = (store.settings.mobileDevices || []).map(({ tokenHash, ...d }) => d);
  // 期限が切れた・使われたコードは、画面に出さない
  if (mobilePair && (!server.pairCode || mobilePair.expiresAt <= Date.now())) mobilePair = null;
  const url = mobilePublicUrl();
  let hasNamedToken = false;
  try {
    hasNamedToken = !!secretStore?.has(MOBILE_TOKEN_SECRET);
  } catch {
    /* 読めなければ、無いものとして出す */
  }
  return {
    enabled: !!store.settings.mobileEnabled,
    terminalEnabled: !!store.settings.mobileTerminalEnabled,
    mode: store.settings.mobileTunnelMode === 'named' ? 'named' : 'quick',
    namedHostname: store.settings.mobileNamedHostname || '',
    hasNamedToken,
    server,
    tunnel: mobileTunnel?.status() || { state: 'stopped', url: '', mode: store.settings.mobileTunnelMode, error: '' },
    cloudflared: mobileCloudflared(),
    pair: mobilePair ? { ...mobilePair, url: url ? `${url}/#pair=${encodeURIComponent(mobilePair.code)}` : '' } : null,
  };
}

let mobileNotifyTimer = null;
let lastMobileUrl = '';
function notifyMobile() {
  if (mobileNotifyTimer) return;
  mobileNotifyTimer = setTimeout(() => {
    mobileNotifyTimer = null;
    send('mobile:changed', mobileStatus());
    // 常駐モード: 外からスマホで開く URL が決まったら、ログに出す
    if (HEADLESS) {
      const url = mobilePublicUrl();
      if (url && url !== lastMobileUrl) headlessLib.log(`スマホ用の Web 画面: ${url}`);
      if (url) lastMobileUrl = url;
    }
  }, 100);
}

function mobileTunnelOptions() {
  const named = store.settings.mobileTunnelMode === 'named';
  return {
    command: mobileCloudflared().path,
    mode: named ? 'named' : 'quick',
    localPort: mobileServer?.status().port || store.settings.mobilePort,
    namedToken: named ? secretStore.get(MOBILE_TOKEN_SECRET) : '',
    namedHostname: named ? store.settings.mobileNamedHostname || '' : '',
  };
}

async function startMobile() {
  if (!mobileCloudflared().path) throw new Error(tr('cloudflared が見つかりません。入れてから、もう一度試してください'));
  if (store.settings.mobileTunnelMode === 'named') {
    if (!store.settings.mobileNamedHostname) throw new Error(tr('名前付きトンネルの、公開するホスト名を入れてください'));
    if (!secretStore.has(MOBILE_TOKEN_SECRET)) throw new Error(tr('名前付きトンネルの、トンネルのトークンを入れてください'));
  }
  if (!mobileServer) {
    mobileServer = new MobileServer({
      port: store.settings.mobilePort,
      devices: store.settings.mobileDevices || [],
      onDevices: (devices) => {
        store.settings.mobileDevices = devices;
        store.save();
      },
      appVersion: app.getVersion(),
      getLanguage: () => store.settings.language,
      getTerminalEnabled: () => !!store.settings.mobileTerminalEnabled,
      invoke: (channel, arg, who) => {
        const fn = localHandlers.get(channel);
        if (!fn) throw new Error(tr('未対応の操作です: {channel}', { channel }));
        // ターミナルはシェルを丸ごと渡すことになるので、設定で許可したときだけ（既定はオフ）
        if (TERMINAL_CHANNELS.has(channel) && !store.settings.mobileTerminalEnabled) throw new Error(tr('スマホからのターミナルは許可されていません（パソコンのアプリの「スマホから使う」で許可できます）'));
        // 入力・大きさの変更は多いので、記録に残すのは開く・閉じるだけ
        if (!MOBILE_READ_CHANNELS.has(channel) && channel !== 'terminal:write' && channel !== 'terminal:resize') console.log(`[mobile] ${who?.deviceName || who?.deviceId || '?'}: ${channel}`);
        if (channel === 'board:get') return withRemoteSession(boardState());
        return fn(arg);
      },
    });
    mobileServer.on('changed', notifyMobile);
    mobileServer.on('error', (err) => console.error('スマホ用のサーバーのエラー:', err));
  }
  await mobileServer.start(store.settings.mobilePort);
  try {
    if (!mobileTunnel) {
      mobileTunnel = new CloudflareTunnel(mobileTunnelOptions());
      mobileTunnel.on('status', notifyMobile);
      // Quick Tunnel は起動し直すと URL が変わる。前の URL の QR は使えないので、コードも出し直してもらう
      mobileTunnel.on('url', () => {
        if (mobilePair) {
          mobilePair = null;
          mobileServer?.clearPairCode();
        }
        notifyMobile();
      });
    } else mobileTunnel.setOptions(mobileTunnelOptions());
    store.settings.mobileEnabled = true;
    store.save();
    // トンネルがつながるまで待つ（つながらなくても裏で起動し直し続け、状態は画面に出る）
    await mobileTunnel.start();
  } catch (err) {
    if (!store.settings.mobileEnabled) await mobileServer.stop();
    throw err;
  } finally {
    notifyMobile();
  }
  return mobileStatus();
}

// keepEnabled: アプリの終了で止めるとき（次の起動で再開する）
async function stopMobile({ keepEnabled = false } = {}) {
  if (!keepEnabled) {
    store.settings.mobileEnabled = false;
    store.save();
  }
  mobilePair = null;
  await Promise.allSettled([mobileTunnel?.stop(), mobileServer?.stop()]);
  if (!keepEnabled) notifyMobile();
  return mobileStatus();
}

// ---- CLI・MCP から使う（src/api-server.js・src/api-ops.js・src/kanban-cli.js・src/api-mcp.js） ----
// API は 127.0.0.1 だけで待ち受ける。同じ PC の CLI・MCP は userData/api.json のトークンを読んで使い、
// ほかの PC はペアリングコードと引き換えにもらったトークンで使う（SSH のポート転送などで届ける）
let apiServer = null;
let apiError = '';
let apiPair = null; // 画面で出したペアリングコード（{ code, expiresAt }）

function cliShimPlan() {
  const script = path.join(__dirname, 'src', 'kanban-cli.js').replace('app.asar', 'app.asar.unpacked');
  return cliShim.shimPlan({ platform: process.platform, home: app.getPath('home'), execPath: process.execPath, appImage: process.env.APPIMAGE || '', script, dataDir: app.getPath('userData'), appArgs: app.isPackaged ? [] : [app.getAppPath()] });
}

function apiStatus() {
  const server = apiServer?.status() || { listening: false, port: store.settings.apiPort, pairCode: null, devices: [] };
  if (!server.listening) server.devices = (store.settings.apiDevices || []).map(({ tokenHash, ...d }) => d);
  if (apiPair && (!server.pairCode || apiPair.expiresAt <= Date.now())) apiPair = null;
  const plan = cliShimPlan();
  return {
    enabled: !!store.settings.apiEnabled,
    error: apiError,
    server,
    pair: apiPair,
    shim: { file: plan.file, dir: plan.dir, onPath: cliShim.onPath(plan.dir), ...cliShim.shimState(plan) },
    mcp: plan.mcp,
    claudeAdd: plan.claudeAdd,
  };
}

let apiNotifyTimer = null;
function notifyApi() {
  if (apiNotifyTimer) return;
  apiNotifyTimer = setTimeout(() => {
    apiNotifyTimer = null;
    send('cli:changed', apiStatus());
  }, 100);
}

async function startApi() {
  if (!apiServer) {
    apiServer = new ApiServer({
      port: store.settings.apiPort,
      devices: store.settings.apiDevices || [],
      onDevices: (devices) => {
        store.settings.apiDevices = devices;
        store.save();
      },
      appVersion: app.getVersion(),
      mode: appMode,
      invoke: (channel, arg, who) => {
        const fn = localHandlers.get(channel);
        if (!fn) throw new Error(tr('未対応の操作です: {channel}', { channel }));
        if (!API_READ_CHANNELS.has(channel)) console.log(`[api] ${who?.deviceName || who?.deviceId || '?'}: ${channel}`);
        // 見せるのは、いつもこのマシンのボード（遠隔のホストにつないでいても混ぜない）
        if (channel === 'board:get') return withRemoteSession(boardState());
        return fn(arg);
      },
    });
    apiServer.on('changed', notifyApi);
    apiServer.on('error', (err) => console.error('CLI・MCP の API のエラー:', err));
  }
  try {
    try {
      await apiServer.start(store.settings.apiPort);
    } catch (err) {
      // 決まったポートがふさがっていたら、空いているポートで待ち受ける（CLI は api.json でポートを知る）
      if (err && err.code === 'EADDRINUSE') await apiServer.start(0);
      else throw err;
    }
    writeApiDiscovery(app.getPath('userData'), apiServer.discoveryInfo());
    apiError = '';
  } catch (err) {
    apiError = (err && err.message) || String(err);
    throw err;
  } finally {
    notifyApi();
  }
  return apiStatus();
}

async function stopApi() {
  apiPair = null;
  clearApiDiscovery(app.getPath('userData'));
  await apiServer?.stop();
  notifyApi();
}

async function stopRemoteHost() {
  store.settings.remoteHostEnabled = false;
  store.save();
  if (remoteHost) await remoteHost.stop();
  notifyRemoteOnly();
  return remoteSession();
}

let resumeError = ''; // 自動の再開をあきらめたときの理由（画面に出す）
// 裏で再開している最中に、切断や別の接続をされたら、古い試みは結果を捨てる
let connectSeq = 0;
let wantConnected = false;
const cancelledError = () => Object.assign(new Error(tr('接続を取り消しました')), { cancelled: true });

// いまの設定にある接続先
function currentConnection() {
  const s = store.settings;
  return { mode: s.remoteClientMode, host: s.remoteClientHost, port: s.remoteClientPort, sshHost: s.remoteSshHost, sshUser: s.remoteSshUser, sshPort: s.remoteSshPort, sshKey: s.remoteSshKey, sshPath: s.remoteSshPath };
}

// これまでの接続から1つ選んで、いまの設定にする（トークンもその接続のものにする）
function useConnection(entry) {
  const s = store.settings;
  s.remoteClientMode = entry.mode === 'direct' ? 'direct' : 'ssh';
  s.remoteClientHost = entry.host || '127.0.0.1';
  s.remoteClientPort = entry.port || DEFAULT_PORT;
  s.remoteSshHost = entry.sshHost || '';
  s.remoteSshUser = entry.sshUser || '';
  s.remoteSshPort = entry.sshPort || 22;
  s.remoteSshKey = entry.sshKey || '';
  s.remoteSshPath = entry.sshPath || 'ssh';
  s.remoteClientToken = entry.token || '';
  store.save();
}

function canResumeRemote() {
  const s = store.settings;
  if (!s.remoteClientToken || remoteClient?.connected || remoteHost?.listening()) return false;
  return s.remoteClientMode === 'direct' ? true : !!String(s.remoteSshHost || '').trim();
}

// 保存した設定（とトークンかコード）でホストへつなぐ。ssh なら先にトンネルを張る
async function connectRemote({ code = '' } = {}) {
  if (remoteHost?.listening()) throw new Error(tr('ホストとして待ち受け中は接続できません。先にホストを停止してください'));
  const s = store.settings;
  const m = s.remoteClientMode === 'direct' ? 'direct' : 'ssh';
  const h = s.remoteClientHost || '127.0.0.1';
  const p = s.remoteClientPort || DEFAULT_PORT;
  const token = s.remoteClientToken || '';
  const seq = ++connectSeq;
  wantConnected = true;
  let target = { host: h, port: p };
  if (m === 'ssh') {
    // アプリが ssh -N -L を張り、手元の空きポート経由でホストの 127.0.0.1:p へつなぐ
    sshTunnel?.close();
    const tunnel = new SshTunnel({ command: sshCommand(s.remoteSshPath) });
    sshTunnel = tunnel;
    tunnel.on('exit', () => {
      if (sshTunnel !== tunnel) return; // 張り直した古いトンネル
      // トンネルが落ちたら接続も切れる。自分で切ったのでなければ、つなぎ直す
      if (remoteClient?.connected) {
        remoteClient.disconnect();
        onRemoteLost();
      }
      notifyRemoteOnly();
    });
    const localPort = await tunnel.open({ host: s.remoteSshHost, user: s.remoteSshUser, sshPort: s.remoteSshPort, remotePort: p, identityFile: s.remoteSshKey });
    if (seq !== connectSeq) {
      if (sshTunnel === tunnel) tunnel.close();
      throw cancelledError();
    }
    target = { host: '127.0.0.1', port: localPort };
  }
  let result;
  try {
    result = await remoteClient.connect({ ...target, code: code || '', token: code ? '' : token });
  } catch (err) {
    if (seq !== connectSeq) throw cancelledError();
    sshTunnel?.close();
    if (err?.code === 'BAD_TOKEN') {
      // ホスト側でペアが破棄された。コードでペアリングし直すしかない
      store.settings.remoteClientToken = '';
      store.settings.remoteClientResume = false;
      // これまでの接続からも外す（トークンなしでは選んでもつながらない）
      store.settings.remoteClientHistory = removeConnectionHistory(store.settings.remoteClientHistory, connectionKey(currentConnection()));
      store.save();
      const e = new Error(tr('保存したトークンがホストで無効になっています。ホストに出ている 6 桁のコードで、もう一度ペアリングしてください'));
      e.fatal = true;
      throw e;
    }
    if (m === 'ssh' && (err?.code === 'ECONNRESET' || err?.code === 'ECONNREFUSED')) {
      throw new Error(tr('SSH はつながりましたが、ホストの Worktree Kanban に届きませんでした。ホストの Worktree Kanban で「ホストを開始」しているか、待ち受けポート（{p}）が合っているかを確かめてください', { p }));
    }
    if (m === 'direct' && !isLoopbackHost(h) && /ETIMEDOUT|ECONNREFUSED|EHOSTUNREACH|ENETUNREACH/.test(String(err?.code || err?.message))) {
      throw new Error(tr('{h}:{p} に直接つながりません。ホストは外に見せないよう 127.0.0.1 でしか待ち受けていないため、Tailscale の IP などへは直接つなげません。接続方法を「SSH 経由」にして、SSH の接続先にその IP を入れてください', { h, p }));
    }
    throw err;
  }
  if (seq !== connectSeq) {
    // つながる前に切断を押された（新しい接続の途中なら、そちらに任せる）
    if (!wantConnected) {
      remoteClient.disconnect();
      sshTunnel?.close();
    }
    throw cancelledError();
  }
  if (result.token) store.settings.remoteClientToken = result.token;
  // これまでの接続に残す（RC設定のカードから選んで、またつなげる）
  store.settings.remoteClientHistory = upsertConnectionHistory(store.settings.remoteClientHistory, currentConnection(), { token: store.settings.remoteClientToken });
  // 次の起動時や切れたときは、この接続を再開する
  store.settings.remoteClientResume = true;
  store.save();
  resumeError = '';
  notifyRemoteOnly();
  // 接続直後にホストのボードを取る
  hostBoardCache = await remoteClient.invoke('board:get');
  send('board:changed', viewBoard());
  return remoteSession();
}

// 前回の接続を再開する（起動時・切れたとき・「前回の接続を再開」）。つながるまで間をあけて何度か試す
function resumeRemote() {
  if (!canResumeRemote()) return false;
  resumeError = '';
  reconnector.start();
  notifyRemoteOnly();
  return true;
}

// 自分で切断したのではなく、接続が切れたとき
function onRemoteLost() {
  if (quitState !== 'idle') return;
  hostBoardCache = null;
  send('board:changed', viewBoard());
  if (store.settings.remoteClientResume) resumeRemote();
}

// 裏での再開や、つないでいる途中の接続をやめる
function cancelConnecting() {
  connectSeq++;
  wantConnected = false;
  reconnector?.cancel();
}

// 自分で切断する。次の起動時には自動で再開しない
function disconnectRemote() {
  cancelConnecting();
  store.settings.remoteClientResume = false;
  store.save();
  remoteClient?.disconnect();
  sshTunnel?.close();
  hostBoardCache = null;
  clientView = 'host'; // 次につないだときは、ホストのタブから見せる
}

app.whenReady().then(async () => {
  const userData = app.getPath('userData');
  // ロックを持っているのがどちらか（デスクトップ版 / 常駐モード）を書いておく。後から起動した側が理由を出せるように
  try {
    headlessLib.writeLockInfo(userData, { mode: appMode, version: app.getVersion() });
  } catch (err) {
    console.error('instance.json を書けませんでした:', err.message);
  }
  if (HEADLESS) app.dock?.hide(); // macOS: Dock にアイコンを出さない
  const boardFile = path.join(userData, 'board.json');
  // Store のコンストラクタでは setLanguage しない。新規の既定フローを選んだ言語で作るため、先に決める
  I18n.setLanguage(languageForBoardFile(boardFile));
  store = new Store(boardFile);
  // 初めて起動したときは、インストールされているエージェントを使う設定にする
  store.adoptAgents(providers.AGENT_IDS.filter((a) => resolveCommand(providers.agentCommand(store.settings, a))));
  browserPasswords = new BrowserPasswordsLib.BrowserPasswords({ file: path.join(userData, 'browser-passwords.json'), safeStorage });
  secretStore = new SecretStore({ file: path.join(userData, 'secrets.json'), safeStorage, overrides: HEADLESS ? headlessSecretOverrides(userData) : null });
  trackers = new trackersRegistry.Trackers({ store, secrets: secretStore });
  trackers.on('changed', notifyBoard);
  agents = new AgentManager(store, {
    // パッケージ後は asar の外に出した MCP スクリプトを使う
    mcpScript: path.join(__dirname, 'src', 'permission-mcp.js').replace('app.asar', 'app.asar.unpacked'),
    mcpDir: path.join(userData, 'mcp'),
    attachDir: path.join(userData, 'attachments'), // 指示に添付したファイル（作業フォルダの外に置く）
    nodeBin: process.execPath, // ELECTRON_RUN_AS_NODE=1 で Node として動かす
    claudeConfigFor, // 会話を消すときの Claude Code の設定フォルダ（WSL のリポジトリなら WSL の中）
    trackers,
    boardColumnsOf: (dir) => boardColumns.get(dir).config, // ボードの列とレーン（.worktree-kanban/board.json）
    confirmScript: confirmSharedScript, // リポジトリで共有しているスクリプトを、初めて動かす・中身が変わったときに確かめる
  });

  // 画面での動作確認（MCP の browser_* ツール）も同じサーバーで受ける。作るのは下（agents の changed を見るので）
  permServer = new PermissionServer(
    (payload, signal) => agents.requestPermission(payload, signal),
    (payload) => {
      if (!agentVerify) throw new Error('not ready');
      return agentVerify.handle(String((payload && payload.cardId) || ''), (payload && payload.action) || '', (payload && payload.args) || {});
    },
  );
  await permServer.start();
  agents.setPermissionEndpoint(permServer.port, permServer.token);

  agents.on('changed', notifyBoard);
  // 変更の前と後の画面を並べて比べる（プロジェクトの設定で ON にしたときだけ、レビュー待ちになったら撮る）
  {
    const { nativeImage } = require('electron');
    const { VisualCompare } = require('./src/visual-compare');
    const { capturePages } = require('./src/page-capture');
    visualCompare = new VisualCompare({
      agents,
      store,
      secrets: secretStore,
      dir: path.join(userData, 'visual-compare'),
      capture: (o) => capturePages({ BrowserWindow, ...o }),
      decode: (png) => {
        const img = nativeImage.createFromBuffer(png);
        const { width, height } = img.getSize();
        return { width, height, data: img.toBitmap() };
      },
      encode: ({ width, height, data }) => nativeImage.createFromBitmap(data, { width, height }).toPNG(),
      resize: (png, width) => nativeImage.createFromBuffer(png).resize({ width, quality: 'best' }).toPNG(),
    });
    let vcTimer = null;
    agents.on('changed', () => {
      if (vcTimer) return;
      vcTimer = setTimeout(() => {
        vcTimer = null;
        visualCompare.onChanged();
      }, 200);
    });
    visualCompare.onChanged(); // 起動したときの状態を覚える（すでにレビュー待ちのものは撮らない）
  }
  // エージェント自身による画面での動作確認（プロジェクトの設定で ON にしたときだけ、MCP のツールで操作して録画する）
  {
    const { AgentVerify } = require('./src/agent-verify');
    const { createVerifyBrowser } = require('./src/verify-browser');
    agentVerify = new AgentVerify({
      agents,
      store,
      dir: path.join(userData, 'agent-verify'),
      openBrowser: ({ isAllowedUrl }) => createVerifyBrowser({ BrowserWindow, isAllowedUrl }),
    });
    let avTimer = null;
    agents.on('changed', () => {
      if (avTimer) return;
      avTimer = setTimeout(() => {
        avTimer = null;
        agentVerify.onChanged();
      }, 300);
    });
    agentVerify.onChanged();
  }
  // タスクの振り返り（GIF・スライド）。カードのボタンから作る
  {
    const { nativeImage } = require('electron');
    const { Recap } = require('./src/recap');
    recap = new Recap({
      agents,
      store,
      dir: path.join(userData, 'recap'),
      visualCompareDir: path.join(userData, 'visual-compare'),
      render: renderSlides,
      toBitmap: (png, { width, height }) => {
        let img = nativeImage.createFromBuffer(png);
        const s = img.getSize();
        if (s.width !== width || s.height !== height) img = img.resize({ width, height, quality: 'best' });
        const size = img.getSize();
        return { width: size.width, height: size.height, data: img.toBitmap() };
      },
    });
    recap.prune();
    let recapTimer = null;
    agents.on('changed', () => {
      if (recapTimer) return;
      recapTimer = setTimeout(() => {
        recapTimer = null;
        recap.prune();
      }, 5000);
    });
  }
  terminals = new TerminalManager({ which: resolveCommand, parseWslPath: wsl.parseWslPath, wslExe: wsl.wslExe() });
  // 出力は、この画面と、このマシンにつないでいる操作側（遠隔）と、許可していればスマホへ送る
  const terminalEvent = (channel, payload) => {
    send(channel, payload);
    remoteHost?.broadcast(channel, payload);
    // スマホへは小さなお知らせだけ（出力は terminal:read で読む。イベントの流れを出力で埋めると、ボードの読み直しが起きる）
    if (store.settings.mobileTerminalEnabled && channel !== 'terminal:data') mobileServer?.broadcast(channel, payload);
  };
  terminals.on('data', (id, data) => terminalEvent('terminal:data', { id, data }));
  terminals.on('exit', (id, code) => terminalEvent('terminal:exit', { id, code }));
  terminals.on('changed', () => terminalEvent('terminal:changed', terminals.list()));
  // タスクを消したら、そのタスクのターミナルも閉じる
  agents.on('changed', () => terminals.prune(store.cards.map((c) => c.id)));
  scheduler = new Scheduler({ store, agents });
  scheduler.on('changed', notifyBoard);
  // 作った PR がマージされたら、タスクを完了にする（1分ごとに GitHub で確かめる）
  agents.watchPullRequests(60000);
  // main などのベースブランチが進んだら、レビュー待ちのタスクに「◯ コミット遅れ・コンフリクトの見込み」を出す（1分ごと）
  agents.watchBaseSync(60000);
  // 走っているタスクどうしで、変更しているファイル・関数が重なり始めたら、両方のカードに出す（30秒ごと）
  agents.watchOverlaps(30000);
  agents.on('log', (id, entry) => {
    const payload = { id, entry };
    send('card:log', payload);
    remoteHost?.broadcast('card:log', payload);
    mobileServer?.broadcast('card:log', payload);
  });
  // 通知（右上のベルに貯まるもの）は、デスクトップ通知でも知らせる
  agents.on('notification', (n) => {
    notifyBoard();
    // 常駐モードには画面が無いので、ログに出す（承認待ち・質問は Slack にも通知が行く）
    if (HEADLESS) {
      console.log(headlessLib.notificationLine(n));
      return;
    }
    if (Notification.isSupported()) {
      const dn = new Notification({ title: n.title, body: String(n.body || '').slice(0, 200) });
      dn.on('click', () => {
        if (!win) return;
        showTaskInMain(n).catch(() => {});
      });
      dn.show();
    }
    if (win && !win.isFocused()) win.flashFrame(true);
  });

  // フック: 完了・マージ・承認待ちなどで、利用者のスクリプトや Webhook を呼ぶ（常駐モードでも動く）
  hooks = new HookRunner({
    store,
    agents,
    onResult: (r) => {
      if (HEADLESS) console.log(`[hook] ${r.ok ? 'ok' : 'NG'} ${r.name || r.hookId} (${r.event}) ${r.message}`);
      send('hooks:changed', hooks.status());
    },
  });

  slack = new SlackBridge({ trackers, agents, store });
  trackers.setStatusSource('slack', () => slack.status());
  slack.on('status', notifyBoard);
  slack.start();
  digest = new DigestRunner({ store, slack, notion: new NotionPoster({ trackers }) });
  scheduler.digest = digest;
  powerMonitor.on('resume', () => slack.reconnect()); // スリープの間に切れた接続には、自分では気づけない

  remoteClient = new RemoteClient();
  remoteClient.on('event', (channel, payload) => {
    if (channel === 'board:changed' && payload && typeof payload === 'object') {
      hostBoardCache = payload;
      send('board:changed', viewBoard());
      return;
    }
    send(channel, payload);
  });
  // 'disconnected' は自分で切ったときには来ない（ホストが落ちた・回線が切れたとき）
  remoteClient.on('disconnected', () => {
    sshTunnel?.close();
    notifyRemoteOnly();
    onRemoteLost();
  });
  remoteClient.on('changed', notifyRemoteOnly);
  reconnector = new Reconnector({ connect: () => connectRemote() });
  reconnector.on('changed', notifyRemoteOnly);
  reconnector.on('failed', (err) => {
    resumeError = (err && err.message) || String(err);
    notifyRemoteOnly();
  });

  // 音声で指示する（PC）: この PC の Whisper で文字にする（src/voice.js）。
  // マイクも Whisper もこのマシンのものなので、遠隔操作中もホストには送らない（handle ではなく ipcMain で受ける）
  const voiceSettings = () => ({ whisperPath: store.settings.whisperPath || '', whisperModel: store.settings.whisperModel || '' });
  const voiceReply = (fn) => async (_e, arg) => {
    try {
      return { ok: true, data: await fn(arg) };
    } catch (err) {
      return { ok: false, error: (err && err.message) || String(err) };
    }
  };
  ipcMain.handle(
    'voice:status',
    voiceReply(() => {
      const info = voice.detect(voiceSettings());
      return { available: info.available, reason: info.reason || null, engine: info.engine || null, command: info.command || null, model: info.model || null, platform: process.platform, ...voiceSettings() };
    }),
  );
  ipcMain.handle(
    'voice:setConfig',
    voiceReply((cfg) => {
      for (const k of ['whisperPath', 'whisperModel']) if (cfg && k in cfg) store.settings[k] = String(cfg[k] || '').trim();
      store.save();
      return voiceSettings();
    }),
  );
  // 録音を始める前に、macOS のマイクの許可を求める（初めてのときだけダイアログが出る）
  ipcMain.handle(
    'voice:askMic',
    voiceReply(async () => (process.platform === 'darwin' && systemPreferences.askForMediaAccess ? systemPreferences.askForMediaAccess('microphone') : true)),
  );
  ipcMain.handle(
    'voice:transcribe',
    voiceReply(async (arg) => {
      const data = arg && arg.audio;
      const buf = Buffer.isBuffer(data) ? data : data instanceof Uint8Array ? Buffer.from(data) : data instanceof ArrayBuffer ? Buffer.from(new Uint8Array(data)) : null;
      if (!buf) throw new Error(tr('録音が空です'));
      // 話す言語は画面の言語と同じとは限らない（英語の画面で日本語を話すと、言語を決めた Whisper は英語に訳してしまう）ので、Whisper に見分けさせる
      return voice.transcribe(buf, { settings: voiceSettings(), lang: 'auto' });
    }),
  );

  handle('board:get', () => viewBoard());
  // タスクの詳細を別のウィンドウで開く（開いていれば前に出す）。どの画面からでも、このマシンのウィンドウで開く
  const popoutReply = (fn) => async (e, arg) => {
    try {
      return { ok: true, data: await fn(arg, e.sender) };
    } catch (err) {
      return { ok: false, error: (err && err.message) || String(err) };
    }
  };
  ipcMain.handle('popout:open', popoutReply((id) => popouts.open(String(id || ''))));
  ipcMain.handle('popout:list', popoutReply(() => popouts.cardIds()));
  // 別ウィンドウの中で、ほかのタスク（サブタスクなど）を開いた
  ipcMain.handle('popout:setCard', popoutReply((id, sender) => popouts.setCard(sender, String(id || ''))));
  // 別ウィンドウを閉じる。back が true なら、メインのウィンドウを前に出して、同じタスクを詳細パネルで開く
  ipcMain.handle(
    'popout:close',
    popoutReply((arg, sender) => {
      const id = popouts.close(sender);
      if (id && arg && arg.back && win && !win.isDestroyed()) {
        if (win.isMinimized()) win.restore();
        win.show();
        win.focus();
        // popout:changed（onChange）のあとに届くので、メインの画面は別ウィンドウで開き直さない。ほかのリポジトリのタスクなら、画面がそのタブに切り替える
        const c = store.cards.find((x) => x.id === id);
        sendMain('popout:back', { id, repoPath: c ? c.repoPath : '' });
      }
      return !!id;
    }),
  );
  // 留守のあいだのまとめ（開いているリポジトリのタブすべて）。{ since: 前に見た時刻 }
  handle('away:summary', (arg) => awaySummary(arg));
  handle('app:info', () => ({ version: app.getVersion(), packaged: app.isPackaged }));
  // メニューバー（タスクトレイ）の常駐は、このマシンの設定。選んだらすぐ保存して出し入れする
  const trayStatus = () => ({ available: !!tray, enabled: !!(tray && tray.enabled), setting: store.settings.trayEnabled !== false });
  handle('tray:status', () => trayStatus());
  handle('tray:setEnabled', (on) => {
    if (!tray) throw new Error(tr('この OS ではメニューバー（タスクトレイ）を使えません'));
    store.settings.trayEnabled = !!on;
    store.save();
    tray.setEnabled(!!on);
    return trayStatus();
  });
  // 言語はこのマシンの設定。sendSync で読み、選んだらすぐ保存する（画面の読み直しはレンダラが行う）
  ipcMain.on('app:language', (e) => {
    e.returnValue = store.settings.language;
  });
  handle('app:setLanguage', (code) => {
    const c = assertLanguage(code);
    store.settings.language = c;
    I18n.setLanguage(c);
    store.save();
    return c;
  });
  setupUpdater(userData);
  handle('remote:status', () => remoteSession());
  // このマシンをホストにするとき、操作側に入れてもらう接続先と SSH サーバーの状態
  handle('remote:hostInfo', () => sshHostInfo());
  // 操作側で使う SSH の鍵（作るのはアプリ、ホストへの登録はユーザー）
  const keyInfo = (st) => ({ ...st, commands: st.publicKey ? sshKey.registerCommands(st.publicKey) : null });
  // keyPath: 画面の「鍵ファイル」の欄（空ならアプリの専用の鍵 ~/.ssh/agent-kanban_ed25519）
  const keyPathOf = (keyPath) => (keyPath != null ? String(keyPath) : store.settings.remoteSshKey || '');
  handle('remote:keyStatus', ({ keyPath } = {}) => keyInfo(sshKey.keyStatus({ keyPath: keyPathOf(keyPath) })));
  handle('remote:genKey', async ({ keyPath, sshPath } = {}) => {
    const cmd = sshCommand(sshPath != null ? sshPath : store.settings.remoteSshPath);
    const st = await sshKey.generateKey({ keyPath: keyPathOf(keyPath), command: sshKey.keygenCommandFor(cmd) });
    // 接続のときにこの鍵を使う
    store.settings.remoteSshKey = st.path;
    store.save();
    return keyInfo(st);
  });
  // ホスト側: 操作側から受け取った公開鍵ファイルを選んで、authorized_keys に登録する
  handle('remote:pickPubKey', async () => {
    const r = await dialog.showOpenDialog(dialogParent(), {
      title: tr('操作側から受け取った公開鍵（.pub）を選択'),
      properties: ['openFile'],
      filters: [{ name: tr('公開鍵'), extensions: ['pub'] }, { name: tr('すべてのファイル'), extensions: ['*'] }],
    });
    if (r.canceled || !r.filePaths[0]) return null;
    const file = r.filePaths[0];
    const st = fs.statSync(file);
    if (st.size > 64 * 1024) throw new Error(tr('公開鍵のファイルではないようです（大きすぎます）'));
    const key = sshKey.parsePublicKey(fs.readFileSync(file, 'utf8'));
    return { path: file, key: key.line, type: key.type, comment: key.comment };
  });
  handle('remote:installPubKey', async ({ path: file } = {}) => {
    if (!file) throw new Error(tr('公開鍵のファイルを選んでください'));
    const r = await sshKey.installPublicKey({ text: fs.readFileSync(String(file), 'utf8') });
    notifyRemoteOnly();
    return r;
  });
  handle('remote:startHost', async ({ port } = {}) => {
    if (remoteClient?.connected) throw new Error(tr('クライアントとして接続中はホストを開始できません。先に切断してください'));
    // ホストになるなら、クライアントとしての再開はしない
    cancelConnecting();
    store.settings.remoteClientResume = false;
    if (port != null) {
      const n = parseInt(port, 10);
      store.settings.remotePort = n === 0 ? 0 : Math.min(65535, Math.max(1024, n || DEFAULT_PORT));
      store.save();
    }
    return startRemoteHost();
  });
  handle('remote:stopHost', () => stopRemoteHost());
  handle('remote:refreshPair', () => {
    if (!remoteHost?.listening()) throw new Error(tr('ホストが起動していません'));
    const r = remoteHost.refreshPairCode();
    notifyRemoteOnly();
    return r;
  });
  handle('remote:clearPairs', () => {
    if (remoteHost) remoteHost.clearPairs();
    else {
      store.settings.remotePairTokens = [];
      store.save();
    }
    notifyRemoteOnly();
    return remoteSession();
  });
  // スマホから使う
  // CLI・MCP（設定の「CLI・MCP」）
  handle('cli:status', () => apiStatus());
  handle('cli:setEnabled', async (on) => {
    store.settings.apiEnabled = !!on;
    store.save();
    if (on) await startApi();
    else await stopApi();
    return apiStatus();
  });
  handle('cli:pair', () => {
    if (!apiServer?.listening()) throw new Error(tr('CLI・MCP の API が動いていません'));
    apiPair = apiServer.refreshPairCode();
    return apiStatus();
  });
  handle('cli:revoke', ({ id } = {}) => {
    apiServer ? apiServer.revokeDevice(id) : (store.settings.apiDevices = (store.settings.apiDevices || []).filter((d) => d.id !== id));
    store.save();
    notifyApi();
    return apiStatus();
  });
  handle('cli:revokeAll', () => {
    apiServer ? apiServer.revokeAll() : (store.settings.apiDevices = []);
    store.save();
    notifyApi();
    return apiStatus();
  });
  // フック（設定の「フック」）。この PC の中だけの設定なので、遠隔操作・API・スマホからは使えない（remote.js の isLocalChannel）
  handle('hooks:status', () => hooks.status());
  handle('hooks:save', (list) => {
    hooks.setHooks(list);
    return hooks.status();
  });
  handle('hooks:test', (hook) => hooks.test(hook || {}));
  handle('cli:install', () => {
    cliShim.installShim(cliShimPlan());
    return apiStatus();
  });
  handle('mobile:status', () => mobileStatus());
  handle('mobile:start', () => startMobile());
  handle('mobile:stop', () => stopMobile());
  handle('mobile:recheck', () => mobileStatus());
  // スマホからターミナルを使ってよいか（このマシンだけの設定。遠隔の操作側からは変えられない: mobile: は転送しない）
  handle('mobile:setTerminal', (on) => {
    store.settings.mobileTerminalEnabled = !!on;
    store.save();
    // 許可をやめたら、スマホが開いたものも含めて、スマホへは出力を送らない（ターミナル自体はパソコンで使い続けられる）
    mobileServer?.broadcast('session:changed', { terminal: !!on });
    notifyMobile();
    return mobileStatus();
  });
  handle('mobile:pair', () => {
    if (!mobileServer?.listening()) throw new Error(tr('スマホ用のサーバーが動いていません。先に「使う」を押してください'));
    if (!mobilePublicUrl()) throw new Error(tr('トンネルがまだつながっていません。つながるまで待ってください'));
    mobilePair = mobileServer.refreshPairCode();
    return mobileStatus();
  });
  handle('mobile:revoke', ({ id } = {}) => {
    if (mobileServer) mobileServer.revokeDevice(String(id || ''));
    else {
      store.settings.mobileDevices = (store.settings.mobileDevices || []).filter((d) => d.id !== id);
      store.save();
    }
    return mobileStatus();
  });
  handle('mobile:revokeAll', () => {
    if (mobileServer) mobileServer.revokeAll();
    else {
      store.settings.mobileDevices = [];
      store.save();
    }
    return mobileStatus();
  });
  handle('mobile:setTunnel', async ({ mode, hostname, token } = {}) => {
    const named = mode === 'named';
    if (named) {
      const host = String(hostname || '').trim().replace(/^https?:\/\//i, '').replace(/\/+$/, '');
      if (!host || !/^[a-z0-9.-]+$/i.test(host)) throw new Error(tr('公開するホスト名が正しくありません（例: kanban.example.com）'));
      if (token) secretStore.set(MOBILE_TOKEN_SECRET, String(token).trim());
      else if (!secretStore.has(MOBILE_TOKEN_SECRET)) throw new Error(tr('名前付きトンネルの、トンネルのトークンを入れてください'));
      store.settings.mobileNamedHostname = host;
    }
    store.settings.mobileTunnelMode = named ? 'named' : 'quick';
    store.save();
    mobilePair = null;
    mobileServer?.clearPairCode();
    // 動いていれば、新しい設定でつなぎ直す
    if (store.settings.mobileEnabled && mobileTunnel) {
      mobileTunnel.setOptions(mobileTunnelOptions());
    }
    notifyMobile();
    return mobileStatus();
  });
  handle('remote:connect', async ({ mode, host, port, code, sshHost, sshUser, sshPort, sshKey, sshPath } = {}) => {
    if (remoteHost?.listening()) throw new Error(tr('ホストとして待ち受け中は接続できません。先にホストを停止してください'));
    const s = store.settings;
    const m = (mode || s.remoteClientMode) === 'direct' ? 'direct' : 'ssh';
    const h = String(host || s.remoteClientHost || '127.0.0.1').trim() || '127.0.0.1';
    const p = parseInt(port != null ? port : s.remoteClientPort, 10) || DEFAULT_PORT;
    s.remoteClientMode = m;
    s.remoteClientHost = h;
    s.remoteClientPort = p;
    if (sshHost != null) s.remoteSshHost = String(sshHost).trim();
    if (sshUser != null) s.remoteSshUser = String(sshUser).trim();
    if (sshPort != null) s.remoteSshPort = Math.min(65535, Math.max(1, parseInt(sshPort, 10) || 22));
    if (sshKey != null) s.remoteSshKey = String(sshKey).trim();
    if (sshPath != null) s.remoteSshPath = String(sshPath).trim() || 'ssh';
    // 前にトークンをもらった接続先なら、そのトークンを使う
    const known = findConnectionHistory(s.remoteClientHistory, connectionKey(currentConnection()));
    if (known?.token) s.remoteClientToken = known.token;
    store.save();
    // 手で接続するときは、裏でのつなぎ直しを止める
    reconnector.cancel();
    resumeError = '';
    return connectRemote({ code });
  });
  // 保存した接続先とトークンで、前回の接続を再開する（ボード上部の「前回の接続を再開」）
  // id を渡したときは、これまでの接続（RC設定のカード）から選んだ接続先につなぐ
  handle('remote:resume', async ({ id } = {}) => {
    if (remoteClient?.connected) return remoteSession();
    if (id) {
      if (remoteHost?.listening()) throw new Error(tr('ホストとして待ち受け中は接続できません。先にホストを停止してください'));
      const entry = findConnectionHistory(store.settings.remoteClientHistory, String(id));
      if (!entry) throw new Error(tr('その接続は見つかりません。RC設定を開き直してください'));
      if (!entry.token) throw new Error(tr('この接続にはトークンがありません。ホストに出ている 6 桁のコードで、もう一度ペアリングしてください'));
      cancelConnecting();
      sshTunnel?.close();
      useConnection(entry);
    }
    if (!canResumeRemote()) throw new Error(tr('再開できる前回の接続がありません。RC設定から接続してください'));
    reconnector.cancel();
    resumeError = '';
    notifyRemoteOnly();
    try {
      return await connectRemote();
    } catch (err) {
      resumeError = (err && err.message) || String(err);
      notifyRemoteOnly();
      throw err;
    }
  });
  handle('remote:cancelResume', () => {
    if (remoteClient?.connected) return remoteSession();
    cancelConnecting();
    sshTunnel?.close();
    notifyRemoteOnly();
    return remoteSession();
  });
  handle('remote:disconnect', () => {
    disconnectRemote();
    send('board:changed', viewBoard());
    return remoteSession();
  });
  // これまでの接続から1つ消す（いまの設定の接続先なら、そのトークンも忘れる）
  handle('remote:forgetConnection', ({ id } = {}) => {
    const key = String(id || '');
    const isCurrent = key === connectionKey(currentConnection());
    if (isCurrent && (remoteClient?.connected || reconnector?.active())) throw new Error(tr('つないでいる接続は消せません。先に切断してください'));
    store.settings.remoteClientHistory = removeConnectionHistory(store.settings.remoteClientHistory, key);
    if (isCurrent) {
      store.settings.remoteClientToken = '';
      store.settings.remoteClientResume = false;
      resumeError = '';
    }
    store.save();
    notifyRemoteOnly();
    return remoteSession();
  });
  handle('remote:forgetToken', () => {
    disconnectRemote();
    store.settings.remoteClientToken = '';
    store.settings.remoteClientHistory = removeConnectionHistory(store.settings.remoteClientHistory, connectionKey(currentConnection()));
    store.save();
    resumeError = '';
    notifyRemoteOnly();
    return remoteSession();
  });
  handle('env:check', async () => {
    // WSL のリポジトリなら、WSL の中に git と claude があるかを見る
    const w = wsl.parseWslPath(store.settings.repoPath);
    if (w) {
      return {
        git: await wsl.which(w.distro, 'git'),
        claude: await wsl.which(w.distro, store.settings.wslClaudePath || 'claude'),
        agents: Object.fromEntries(await Promise.all(providers.AGENT_IDS.map(async (a) => [a, await wsl.which(w.distro, a === 'claude' ? store.settings.wslClaudePath || 'claude' : providers.AGENTS[a].defaultCmd)]))),
        platform: process.platform,
        wsl: w.distro,
      };
    }
    return {
      git: resolveCommand('git'),
      claude: resolveCommand(store.settings.claudePath || 'claude'),
      agents: Object.fromEntries(providers.AGENT_IDS.map((a) => [a, resolveCommand(providers.agentCommand(store.settings, a))])),
      platform: process.platform,
    };
  });
  // Windows: WSL のディストリビューション（Ubuntu など）。リポジトリを選ぶときに、その中のフォルダも選べるようにする
  handle('wsl:distros', () => (process.platform === 'win32' || process.env.AGENT_KANBAN_WSL ? wsl.listDistros() : []));
  const { touchRecentRepo, cleanRepoTabs, openRepoTab, closeRepoTab, markNoGitRepo } = require('./src/store');
  const forgetRecentRepo = (dir) => {
    const s = String(dir || '').trim();
    if (!s) return;
    store.settings.recentRepoPaths = (store.settings.recentRepoPaths || []).filter((p) => p !== s);
    store.save();
    notifyBoard();
  };
  // パスが git リポジトリか調べて toplevel を返す（だめなら recent から外すこともある）
  // git で管理していないフォルダ（動画づくりなど）は、そのフォルダをそのまま返し、git なしのフォルダとして覚えておく
  const resolveRepoDir = async (picked, { forgetOnMissing = false } = {}) => {
    const fs = require('fs');
    if (!picked) throw new Error(tr('パスが空です'));
    if (!fs.existsSync(picked)) {
      if (forgetOnMissing) forgetRecentRepo(picked);
      throw new Error(tr('フォルダが見つかりません: {picked}', { picked }));
    }
    if (!fs.statSync(picked).isDirectory()) throw new Error(tr('フォルダではありません: {picked}', { picked }));
    const pw = wsl.parseWslPath(picked);
    const asFolder = () => {
      const dir = pw ? picked.replace(/[\\/]+$/, '') : path.resolve(picked);
      markNoGitRepo(store.settings, dir, true);
      return dir;
    };
    let top = '';
    try {
      top = wsl.fromLinux(picked, (await git.git(picked, ['rev-parse', '--show-toplevel'])).trim());
    } catch (err) {
      if (/not a git repository/i.test(err.message)) return asFolder();
      // このパソコンに git が入っていなくても、git なしのフォルダとしてなら開ける
      if (!pw && /ENOENT/.test(err.message)) return asFolder();
      if (pw && /not found|No such file|127/i.test(err.message)) throw new Error(tr('{distro}（WSL）の中に git が見つかりません。{distro2} のターミナルで sudo apt install git を実行してください。\n{message}', { distro: pw.distro, distro2: pw.distro, message: err.message }));
      throw new Error(tr('git でフォルダを調べられませんでした（{picked}）\n{message}', { picked, message: err.message }));
    }
    if (!top) throw new Error(tr('git から答えが返ってきませんでした（{picked}）', { picked }));
    markNoGitRepo(store.settings, top, false);
    return top;
  };
  handle('repo:choose', async (opts = {}) => {
    const distro = opts && opts.wsl;
    const home = distro ? await wsl.homeDir(distro) : '';
    const r = await dialog.showOpenDialog(dialogParent(), {
      properties: ['openDirectory', 'createDirectory'],
      title: distro ? tr('フォルダを選択（{distro}）', { distro }) : tr('フォルダを選択（git リポジトリ、または git で管理していないフォルダ）'),
      ...(distro ? { defaultPath: wsl.toUnc(distro, home || '/home') } : {}),
    });
    if (r.canceled || !r.filePaths[0]) return null;
    return openRepo(await resolveRepoDir(r.filePaths[0]), opts || {});
  });
  // 最近開いたリポジトリなど、すでにパスが分かっているものを開く（フォルダダイアログは出さない）
  handle('repo:open', async ({ path: dir, tab } = {}) => {
    const picked = String(dir || '').trim();
    return openRepo(await resolveRepoDir(picked, { forgetOnMissing: true }), { tab });
  });
  // フォルダの中のフォルダを返す。遠隔操作中に、ホストのフォルダを操作側の画面で辿って選ぶのに使う
  // path が空なら、今のリポジトリの親（WSL を選んだときはその中のホーム）→ ホームから始める
  handle('repo:browse', async ({ path: dir, wsl: distro, showHidden } = {}) => {
    let start = String(dir || '').trim();
    if (!start && distro) {
      const home = await wsl.homeDir(distro);
      start = wsl.toUnc(distro, home || '/');
    }
    if (!start) {
      const cur = store.settings.repoPath;
      start = cur && fs.existsSync(cur) ? (wsl.isWslPath(cur) ? path.win32 : path).dirname(cur) : app.getPath('home');
    }
    return { ...dirBrowse.listDirs(start, { showHidden: !!showHidden }), home: app.getPath('home') };
  });
  // リポジトリを開く（tab: 'new' なら新しいタブ、'replace' なら今のタブを置き換える。すでにタブにあればそのタブに移る）
  // 設定（ベースブランチ・取り込み方など）はプロジェクト（リポジトリ）ごとに覚えておき、開いたリポジトリの分に切り替える
  const { switchRepoSettings, hasRepoSettings, isNoGitRepo } = require('./src/store');
  const switchRepo = (dir, tabs) => {
    const s = store.settings;
    switchRepoSettings(s, dir);
    s.repoTabs = tabs;
    refreshShared(dir);
  };
  // 初めて開いたプロジェクトは初期値から始める。取り込み方は PR を作成。ただし origin が GitHub でも GitLab でもない・git なしなら直接マージ。
  // 使う課題管理サービスは origin から推定する（分からなければ GitHub のまま）
  const initRepoSettings = async (dir) => {
    const noGit = isNoGitRepo(store.settings, dir);
    const gh = noGit ? false : await git.isGitHubRemote(dir).catch(() => false);
    const url = noGit ? '' : await git.git(dir, ['remote', 'get-url', 'origin']).catch(() => '');
    const issueProvider = url ? trackers.guessFromRemote(url.trim()) : 'github';
    const canReview = gh || (!!url && !!trackers.codeHostOf(url.trim()));
    const patch = { ...(canReview ? {} : { integration: 'merge' }), ...(issueProvider === 'github' ? {} : { issueProvider }) };
    // リポジトリの共有ファイルで決めている項目は、推定で変えない
    for (const k of store.sharedInfo(dir).keys) delete patch[k];
    if (!Object.keys(patch).length) return;
    store.setRepoSettings(dir, patch);
    store.save();
    notifyBoard();
  };
  // origin のコードのホストを覚える（画面の PR / MR の文言に使う。origin や接続先は変わることがあるので、開くたびに確かめる）
  const refreshCodeHost = async (dir) => {
    if (!dir || isNoGitRepo(store.settings, dir)) return;
    const url = await git.git(dir, ['remote', 'get-url', 'origin']).catch(() => '');
    const codeHost = url ? trackers.codeHostOf(url.trim()) : '';
    if ((store.repoSettings(dir).codeHost || '') === codeHost) return;
    store.setRepoSettings(dir, { codeHost });
    store.save();
    notifyBoard();
  };
  trackers.on('changed', () => refreshCodeHost(store.settings.repoPath).catch(() => {}));
  refreshCodeHost(store.settings.repoPath).catch(() => {});
  refreshShared(store.settings.repoPath);
  // git pull などでファイルが変わったときのために、画面に戻ってきたら読み直す
  app.on('browser-window-focus', () => {
    refreshShared(store.settings.repoPath);
    // ボードの列の設定（.worktree-kanban/board.json）が変わっていたら、画面に出し直す
    const cols = boardColumns.get(store.settings.repoPath);
    if (lastColumnsRead && cols !== lastColumnsRead) notifyBoard();
    lastColumnsRead = cols;
  });
  // リポジトリで共有する設定（.worktree-kanban/settings.json）。画面の「チームで共有」で使う
  const sharedStatus = (dir) => {
    const d = String(dir || store.settings.repoPath || '').trim();
    if (!d) return { repoPath: '', file: SharedSettings.SHARED_REL, exists: false, keys: [], overrides: [], ignored: [], error: '', scripts: [] };
    const shared = refreshShared(d);
    const info = store.sharedInfo(d);
    const rs = store.repoSettings(d);
    const scripts = Object.entries(SharedSettings.SCRIPT_KEYS)
      .filter(([kind]) => store.isSharedScript(d, kind) && cleanScript(rs[SharedSettings.SCRIPT_KEYS[kind]]))
      .map(([kind, key]) => ({ kind, approved: store.isScriptApproved(d, kind, cleanScript(rs[key])) }));
    return { repoPath: d, file: SharedSettings.SHARED_REL, exists: shared.exists, error: shared.error, ignored: shared.ignored, keys: info.keys, overrides: info.overrides, scripts };
  };
  handle('shared:status', () => sharedStatus());
  // 不安定なテスト（CI のチェック）: 今のリポジトリの一覧／一覧から外す
  const flakyRepo = () => String(store.settings.repoPath || '').trim();
  handle('flaky:list', () => (flakyRepo() ? store.flakyChecks(flakyRepo()) : []));
  handle('flaky:dismiss', (name) => {
    const d = flakyRepo();
    if (!d) throw new Error(tr('リポジトリを開いていません'));
    store.dismissFlakyCheck(d, String(name || ''));
    return store.flakyChecks(d);
  });
  // タスクに合わせてモデルを選ぶ: エージェントごとのモデルの段階と、今のリポジトリの記録のまとめ／段階を今すぐ判定し直す
  handle('models:routing', () => agents.modelRoutingInfo(String(store.settings.repoPath || '').trim()));
  handle('models:detect', async (p) => {
    const list = p && typeof p.agent === 'string' && p.agent ? [p.agent] : undefined;
    const results = await agents.checkModelTiers({ force: true, agents: list });
    return { results, info: agents.modelRoutingInfo(String(store.settings.repoPath || '').trim()) };
  });
  // 今のプロジェクトの設定を、リポジトリのファイルに書き出す（コミットはユーザーがする）
  handle('shared:save', () => {
    const d = store.settings.repoPath;
    if (!d) throw new Error(tr('リポジトリを開いていません'));
    SharedSettings.writeShared(d, store.repoSettings(d), require('./src/store').SHARED_KEYS);
    // 書き出した値はこの PC の値なので、上書きはもういらない。書いたスクリプトは自分で書いたものなので許可しておく
    store.clearSharedOverrides(d);
    refreshShared(d);
    const rs = store.repoSettings(d);
    for (const [kind, key] of Object.entries(SharedSettings.SCRIPT_KEYS)) if (cleanScript(rs[key])) store.approveScript(d, kind, cleanScript(rs[key]));
    store.save();
    notifyBoard();
    return sharedStatus(d);
  });
  // この PC の上書きをやめて、ファイルの値に戻す（keys を省くとすべて）
  handle('shared:revert', ({ keys } = {}) => {
    const d = store.settings.repoPath;
    if (!d) throw new Error(tr('リポジトリを開いていません'));
    store.clearSharedOverrides(d, Array.isArray(keys) ? keys.map(String) : undefined);
    refreshShared(d);
    store.save();
    notifyBoard();
    return sharedStatus(d);
  });
  // ファイルのスクリプトを許可する（今の中身。変わったら、また確かめる）
  handle('shared:approveScripts', () => {
    const d = store.settings.repoPath;
    if (!d) throw new Error(tr('リポジトリを開いていません'));
    const rs = store.repoSettings(d);
    for (const [kind, key] of Object.entries(SharedSettings.SCRIPT_KEYS)) if (store.isSharedScript(d, kind) && cleanScript(rs[key])) store.approveScript(d, kind, cleanScript(rs[key]));
    store.save();
    return sharedStatus(d);
  });
  const openRepo = (dir, { tab } = {}) => {
    const s = store.settings;
    const fresh = !!dir && !hasRepoSettings(s, dir);
    switchRepo(dir, openRepoTab(s.repoTabs, s.repoPath, dir, { mode: tab === 'replace' ? 'replace' : 'new' }));
    s.recentRepoPaths = touchRecentRepo(s.recentRepoPaths, dir);
    store.save();
    notifyBoard();
    (fresh ? initRepoSettings(dir).catch(() => {}) : Promise.resolve()).then(() => refreshCodeHost(dir)).catch(() => {});
    // 初めて開いたリポジトリでは、地図（.worktree-kanban/map.md）がまだなければ裏で作ってもらう
    if (fresh) agents.ensureRepoMap(dir);
    return dir;
  };
  // タブを切り替える（タブにあるリポジトリだけ）
  handle('repo:switchTab', async ({ path: dir } = {}) => {
    const picked = String(dir || '').trim();
    if (!cleanRepoTabs(store.settings.repoTabs, store.settings.repoPath).includes(picked)) throw new Error(tr('そのリポジトリはタブにありません'));
    if (picked === store.settings.repoPath) return picked;
    return openRepo(await resolveRepoDir(picked));
  });
  // タブを閉じる。動いているタスクは止めない。今のタブを閉じたら隣のタブに移る
  // allowEmpty: 遠隔操作中に、片方の側（ホスト / このマシン）の最後のタブを閉じる（もう片方の側にタブが残るとき）
  handle('repo:closeTab', ({ path: dir, allowEmpty } = {}) => {
    const s = store.settings;
    const tabs = cleanRepoTabs(s.repoTabs, s.repoPath);
    if (tabs.length <= 1 && allowEmpty && tabs[0] === String(dir || '').trim()) {
      switchRepo('', []);
      store.save();
      notifyBoard();
      return '';
    }
    if (tabs.length <= 1) throw new Error(tr('最後のタブは閉じられません'));
    const r = closeRepoTab(tabs, s.repoPath, dir);
    switchRepo(r.next, r.tabs);
    store.save();
    notifyBoard();
    return r.next;
  });
  // クローン・新規作成の置き場所（親フォルダ）。前回使ったフォルダ → 今のリポジトリの親 → ホーム
  handle('repo:defaultParent', async (opts = {}) => {
    const distro = opts && opts.wsl;
    const fs = require('fs');
    const ok = (p) => p && (distro ? wsl.parseWslPath(p)?.distro === distro : !wsl.isWslPath(p)) && fs.existsSync(p);
    const last = store.settings.lastRepoParent;
    if (ok(last)) return last;
    const cur = store.settings.repoPath;
    if (ok(cur)) return (wsl.isWslPath(cur) ? path.win32 : path).dirname(cur);
    if (distro) {
      const home = await wsl.homeDir(distro);
      return home ? wsl.toUnc(distro, home) : '';
    }
    return app.getPath('home');
  });
  handle('repo:chooseParent', async (opts = {}) => {
    const r = await dialog.showOpenDialog(dialogParent(), {
      properties: ['openDirectory', 'createDirectory'],
      title: tr('置き場所のフォルダを選択'),
      ...(opts && opts.defaultPath ? { defaultPath: opts.defaultPath } : {}),
    });
    return r.canceled || !r.filePaths[0] ? null : r.filePaths[0];
  });
  const repoSetup = require('./src/repo-setup');
  handle('repo:clone', async ({ url, parent, name, tab } = {}) => {
    const dir = await repoSetup.cloneRepo({ url, parent, name });
    store.settings.lastRepoParent = parent;
    markNoGitRepo(store.settings, dir, false);
    openRepo(dir, { tab });
    const warning = (await repoSetup.hasCommit(dir)) ? '' : tr('クローンしましたが、このリポジトリにはコミットがまだありません。タスクを動かすには、最初のコミットを入れて push してください');
    return { dir, warning };
  });
  handle('repo:create', async ({ parent, name, github, git: useGit, tab } = {}) => {
    const r = await repoSetup.createRepo({ parent, name, github, git: useGit !== false });
    store.settings.lastRepoParent = parent;
    markNoGitRepo(store.settings, r.dir, useGit === false);
    openRepo(r.dir, { tab });
    return r;
  });
  // 初めて使う人の案内: git・gh・各エージェントの CLI が入っているかと、ログインしているかを確かめる
  const onboarding = require('./src/onboarding');
  handle('onboarding:check', async () => {
    const installed = Object.fromEntries(providers.AGENT_IDS.map((a) => [a, resolveCommand(providers.agentCommand(store.settings, a))]));
    const [logins, ghStatus] = await Promise.all([onboarding.checkLogins(installed), require('./src/gh').status().catch(() => null)]);
    return {
      platform: process.platform,
      git: resolveCommand('git'),
      gh: ghStatus ? { installed: ghStatus.installed, loggedIn: ghStatus.loggedIn } : { installed: false, loggedIn: false },
      agents: providers.AGENT_IDS.map((id) => ({ id, label: providers.AGENTS[id].label, path: installed[id], login: logins[id] })),
    };
  });
  // 練習用の小さなリポジトリを作って、新しいタブで開く
  handle('onboarding:createPractice', async ({ parent } = {}) => {
    const p = String(parent || '').trim() || app.getPath('home');
    const r = await onboarding.createPracticeRepo({ parent: p, createRepo: repoSetup.createRepo, git });
    markNoGitRepo(store.settings, r.dir, false);
    openRepo(r.dir);
    // 遠隔でホストを見ていても、このマシンに作った練習用リポジトリを見る
    if (remoteClient?.connected) setClientView('local');
    return { dir: r.dir, task: onboarding.practiceTask() };
  });
  // 練習を最後までやった: 最初の実績（はじめの一歩）を記録する
  handle('onboarding:practiceDone', async () => {
    const r = store.completePractice();
    if (r.changed) notifyBoard();
    return { unlocked: r.unlocked };
  });
  handle('repo:info', async () => {
    const repo = store.settings.repoPath;
    if (!repo) return { branches: [], current: '' };
    if (require('./src/store').isNoGitRepo(store.settings, repo)) return { branches: [], current: '', hasOrigin: false, noGit: true };
    // git の起動は Windows だと遅いので、並べて走らせる
    const [branches, current, hasOrigin] = await Promise.all([
      git.branches(repo).catch(() => []),
      git.currentBranch(repo).catch(() => ''),
      git.hasRemote(repo, 'origin').catch(() => false),
    ]);
    return { branches, current, hasOrigin };
  });
  handle('settings:update', (patch) => {
    if (patch && 'executionBackend' in patch) require('./src/store').validateBackend(patch.executionBackend);
    const allowed = ['executionBackend', 'portStart', 'portCount', 'baseBranch', 'permissionMode', 'allowedTools', 'model', 'claudePath', 'maxParallel', 'defaultSkill', 'integration', 'issueProvider', 'issueComments', 'issueStatusSync', 'statusFieldName', 'statusMapping', 'suggestSkillsOnDone', 'promptLint', 'promptAssist', 'deleteSessionsOnMerge', 'specCheck', 'planGate', 'autoModel', 'modelTierCheck', 'modelTierCheckDays', 'learnNotes', 'repoMap', 'requireTodos', 'ciAutoFix', 'reviewAutoFix', 'autopilot', 'subtaskMerge', 'sprintBranch', 'branchNamingRule', 'commitTemplate', 'commitRule', 'prTemplate', 'prRule', 'setupScript', 'teardownScript', 'runScript', 'visualCompare', 'visualComparePages', 'visualCompareLoginPath', 'visualCompareUsername', 'visualCompareDesignMax', 'agentVerify', 'adr', 'adrDir', 'defaultAgent', 'codexPath', 'codexModel', 'antigravityPath', 'antigravityModel', 'geminiPath', 'geminiModel', 'cursorPath', 'cursorModel', 'opencodePath', 'opencodeModel', 'copilotPath', 'copilotModel', 'ampPath', 'ampModel', 'piPath', 'piModel', 'droidPath', 'droidModel', 'relaySteps', 'relayFlow', 'relayFlows', 'relayFlowId', 'competeAgents', 'competeCustomAgents', 'competes', 'customAgents', 'orchestration', 'enabledAgents', 'skillsOffAgents', 'budgetUsd', 'budgetMinutes', 'yieldToHigh', 'digestEnabled', 'weeklyResetDay', 'fxLevel', 'fxSound', 'playOn', 'weeklyResetTime', 'cycleView', 'progressScene'];
    if (patch && 'budgetUsd' in patch) patch = { ...patch, budgetUsd: Budget.cleanUsd(patch.budgetUsd) };
    if (patch && 'budgetMinutes' in patch) patch = { ...patch, budgetMinutes: Budget.cleanMinutes(patch.budgetMinutes) };
    if (patch && 'branchNamingRule' in patch) patch = { ...patch, branchNamingRule: String(patch.branchNamingRule || '').trim() };
    for (const k of ['commitTemplate', 'commitRule', 'prTemplate', 'prRule']) if (patch && k in patch) patch = { ...patch, [k]: String(patch[k] || '').replace(/\r\n/g, '\n').trim().slice(0, 20000) };
    for (const k of ['setupScript', 'teardownScript', 'runScript']) if (patch && k in patch) patch = { ...patch, [k]: cleanScript(patch[k]) };
    if (patch && 'portCount' in patch) patch = { ...patch, portCount: require('./src/store').cleanPortCount(patch.portCount) };
    if (patch && 'portStart' in patch) patch = { ...patch, portStart: require('./src/store').cleanPortStart(patch.portStart, 'portCount' in patch ? patch.portCount : store.settings.portCount) };
    if (patch && 'integration' in patch && !['merge', 'pr'].includes(patch.integration)) patch = { ...patch, integration: 'merge' };
    if (patch && 'skillsOffAgents' in patch) patch = { ...patch, skillsOffAgents: (Array.isArray(patch.skillsOffAgents) ? patch.skillsOffAgents : []).filter((a, i, all) => require('./src/providers').isAgent(a) && all.indexOf(a) === i) };
    if (patch && 'suggestSkillsOnDone' in patch) patch = { ...patch, suggestSkillsOnDone: !!patch.suggestSkillsOnDone };
    if (patch && 'promptLint' in patch) patch = { ...patch, promptLint: !!patch.promptLint };
    if (patch && 'promptAssist' in patch) patch = { ...patch, promptAssist: !!patch.promptAssist };
    if (patch && 'deleteSessionsOnMerge' in patch) patch = { ...patch, deleteSessionsOnMerge: !!patch.deleteSessionsOnMerge };
    if (patch && 'specCheck' in patch) patch = { ...patch, specCheck: !!patch.specCheck };
    if (patch && 'planGate' in patch) patch = { ...patch, planGate: require('./src/plan-gate').cleanMode(patch.planGate) };
    if (patch && 'learnNotes' in patch) patch = { ...patch, learnNotes: !!patch.learnNotes };
    if (patch && 'adr' in patch) patch = { ...patch, adr: !!patch.adr };
    if (patch && 'adrDir' in patch) patch = { ...patch, adrDir: require('./src/adr').cleanAdrDir(patch.adrDir) };
    if (patch && 'repoMap' in patch) patch = { ...patch, repoMap: !!patch.repoMap };
    if (patch && 'autoModel' in patch) patch = { ...patch, autoModel: !!patch.autoModel };
    if (patch && 'modelTierCheck' in patch) patch = { ...patch, modelTierCheck: !!patch.modelTierCheck };
    if (patch && 'modelTierCheckDays' in patch) patch = { ...patch, modelTierCheckDays: require('./src/model-routing').cleanCheckDays(patch.modelTierCheckDays) };
    if (patch && 'requireTodos' in patch) patch = { ...patch, requireTodos: !!patch.requireTodos };
    if (patch && 'ciAutoFix' in patch) patch = { ...patch, ciAutoFix: !!patch.ciAutoFix };
    if (patch && 'reviewAutoFix' in patch) patch = { ...patch, reviewAutoFix: !!patch.reviewAutoFix };
    if (patch && 'autopilot' in patch) patch = { ...patch, autopilot: !!patch.autopilot };
    if (patch && 'visualCompare' in patch) patch = { ...patch, visualCompare: !!patch.visualCompare };
    if (patch && 'visualCompareDesignMax' in patch) patch = { ...patch, visualCompareDesignMax: require('./src/design-ref').cleanMaxPercent(patch.visualCompareDesignMax) };
    if (patch && 'agentVerify' in patch) patch = { ...patch, agentVerify: !!patch.agentVerify };
    for (const [k, max] of [['visualComparePages', 2000], ['visualCompareLoginPath', 500], ['visualCompareUsername', 500]]) if (patch && k in patch) patch = { ...patch, [k]: require('./src/store').cleanVisualText(patch[k], max) };
    if (patch && 'sprintBranch' in patch) patch = { ...patch, sprintBranch: !!patch.sprintBranch };
    if (patch && 'digestEnabled' in patch) patch = { ...patch, digestEnabled: patch.digestEnabled === true };
    if (patch && 'weeklyResetDay' in patch) patch = { ...patch, weeklyResetDay: /^[0-6]$/.test(String(patch.weeklyResetDay)) ? String(patch.weeklyResetDay) : '' };
    if (patch && 'weeklyResetTime' in patch) patch = { ...patch, weeklyResetTime: /^([01]\d|2[0-3]):[0-5]\d$/.test(String(patch.weeklyResetTime)) ? String(patch.weeklyResetTime) : '00:00' };
    if (patch && 'issueStatusSync' in patch) patch = { ...patch, issueStatusSync: !!patch.issueStatusSync };
    if (patch && 'issueComments' in patch) patch = { ...patch, issueComments: !!patch.issueComments };
    if (patch && 'issueProvider' in patch && !trackersRegistry.isIssueProvider(patch.issueProvider)) throw new Error(tr('連携先「{id}」は使えません', { id: String(patch.issueProvider) }));
    if (patch && 'baseBranch' in patch) {
      const b = String(patch.baseBranch || '').trim();
      if (b) git.assertSafeRef(b, tr('ベースブランチ名'));
      patch = { ...patch, baseBranch: b };
    }
    if (patch && 'enabledAgents' in patch) {
      patch = { ...patch, enabledAgents: providers.cleanEnabledAgents(patch.enabledAgents) };
      delete store.settings.agentsUnset; // ユーザーが決めたので、起動したときに選び直さない
    }
    // 最初から選んでおくもの: 1つのエージェント・カスタムエージェント・Pipeline「relay:<ID>」・競争「compete:<ID>」（あるかどうかは保存の最後に確かめる）
    if (patch && 'defaultAgent' in patch && !providers.isAgent(patch.defaultAgent) && !providers.isCustomRef(patch.defaultAgent) && !(providers.isRelayRef(patch.defaultAgent) && patch.defaultAgent !== 'relay') && !(providers.isCompeteRef(patch.defaultAgent) && patch.defaultAgent !== 'compete')) patch = { ...patch, defaultAgent: 'claude' };
    for (const k of ['codexPath', 'codexModel', 'antigravityPath', 'antigravityModel', 'geminiPath', 'geminiModel', 'cursorPath', 'cursorModel', 'opencodePath', 'opencodeModel', 'copilotPath', 'copilotModel', 'ampPath', 'ampModel', 'piPath', 'piModel', 'droidPath', 'droidModel']) if (patch && k in patch) patch = { ...patch, [k]: String(patch[k] || '').trim() };
    if (patch && 'relaySteps' in patch) patch = { ...patch, relaySteps: providers.cleanRelaySteps(patch.relaySteps) };
    // Pipeline（複数）: 一覧・既定の Pipeline・既定のフローを、そろえて保存する
    const relay = patch && require('./src/store').relayPatchOf(store.settings, patch);
    if (relay) patch = { ...patch, ...relay };
    if (patch && 'orchestration' in patch) patch = { ...patch, orchestration: providers.cleanOrchestration(patch.orchestration) };
    if (patch && 'competeAgents' in patch) patch = { ...patch, competeAgents: providers.cleanCompeteAgents(patch.competeAgents) };
    if (patch && 'customAgents' in patch) patch = { ...patch, customAgents: providers.cleanCustomAgents(patch.customAgents) };
    if (patch && 'competeCustomAgents' in patch) {
      const ids = new Set(((patch.customAgents || store.settings.customAgents) || []).map((x) => x.id));
      patch = { ...patch, competeCustomAgents: [...new Set((Array.isArray(patch.competeCustomAgents) ? patch.competeCustomAgents : []).map((v) => String(v || '').replace(/^custom:/, '')))].filter((id) => ids.has(id)) };
    }
    // 競争の一覧（プロジェクトごと）。カスタムエージェントは、あるものだけ
    if (patch && 'competes' in patch) patch = { ...patch, competes: providers.cleanCompetes(patch.competes, patch.customAgents || store.settings.customAgents) };
    // カスタムエージェントを消したら、競争からも外す
    else if (patch && 'customAgents' in patch) patch = { ...patch, competes: providers.cleanCompetes(store.settings.competes, patch.customAgents) };
    if (patch && 'cycleView' in patch) patch = { ...patch, cycleView: require('./renderer/cycle-model').cleanCycleView(patch.cycleView) };
    if (patch && 'progressScene' in patch) patch = { ...patch, progressScene: require('./renderer/agent-sprite').cleanScene(patch.progressScene) };
    if (patch && 'fxLevel' in patch) patch = { ...patch, fxLevel: require('./renderer/fx').cleanLevel(patch.fxLevel) };
    if (patch && 'fxSound' in patch) patch = { ...patch, fxSound: require('./renderer/fx').cleanSound(patch.fxSound) };
    if (patch && 'playOn' in patch) patch = { ...patch, playOn: patch.playOn !== false };
    if (patch && 'statusFieldName' in patch) patch = { ...patch, statusFieldName: String(patch.statusFieldName || '').trim() };
    if (patch && 'statusMapping' in patch) {
      const m = patch.statusMapping || {};
      const str = (v) => String(v || '').trim();
      patch = { ...patch, statusMapping: { inProgress: str(m.inProgress), inReview: str(m.inReview), done: str(m.done) } };
    }
    const before = store.repoSettings(store.settings.repoPath);
    for (const k of allowed) if (patch && k in patch) store.settings[k] = patch[k];
    // 最初から選んでおくものは、使うエージェントとこのプロジェクトのカスタムエージェント・Pipeline・競争の中から（消えた・使わない設定にしたら、使うものの先頭にする）
    store.settings.defaultAgent = providers.defaultTaskRefOf(store.settings);
    store.settings.maxParallel = Math.min(10, Math.max(1, parseInt(store.settings.maxParallel, 10) || 1));
    store.settings.yieldToHigh = store.settings.yieldToHigh === true;
    // リポジトリの共有ファイルの値から変えた項目は、この PC の上書きにする
    if (store.settings.repoPath) store.noteSharedOverrides(store.settings.repoPath, before, store.repoSettings(store.settings.repoPath));
    store.save();
    agents.pump();
    notifyBoard();
    return store.settings;
  });
  // 文章の指示から Pipeline のフローチャートを作る・直す（保存はしない。編集画面で確かめてから保存してもらう）
  handle('flow:generate', ({ request, flow, agent, enabled, customAgents } = {}) => {
    const use = providers.isAgent(agent) ? agent : providers.defaultAgentOf(store.settings);
    const cwd = store.settings.repoPath || require('os').homedir();
    const ask = (prompt) => agents.askOnce(use, cwd, prompt, undefined, 300000);
    return require('./src/flow-ai').generateFlow(ask, { request, flow, defaultAgent: use, enabled: providers.cleanEnabledAgents(enabled), customAgents: providers.cleanCustomAgents(customAgents) });
  });
  // Pipeline・カスタムエージェントのエクスポート・インポート（このマシンのファイル。遠隔操作中も、操作している側のマシンに保存する・から読む）
  // 中身（JSON・zip）を作る・読むのは画面（renderer/pipeline-pack.js）。ここはファイルを選んで書く・読むだけ
  const PACK_EXTS = ['json', 'zip'];
  handle('file:save', async ({ name, data, ext } = {}) => {
    const e = PACK_EXTS.includes(ext) ? ext : 'json';
    const base = String(name || 'pipeline').replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '_').slice(0, 80) || 'pipeline';
    const r = await dialog.showSaveDialog(dialogParent(), {
      title: e === 'zip' ? tr('Pipelineとカスタムエージェントをまとめてエクスポート') : tr('Pipelineをエクスポート'),
      defaultPath: path.join(app.getPath('downloads'), base.endsWith(`.${e}`) ? base : `${base}.${e}`),
      filters: [e === 'zip' ? { name: 'zip', extensions: ['zip'] } : { name: tr('Pipeline（JSON）'), extensions: ['json'] }],
    });
    if (r.canceled || !r.filePath) return null;
    const buf = Buffer.from(String(data || ''), 'base64');
    if (buf.length > 20 * 1024 * 1024) throw new Error(tr('エクスポートするファイルが大きすぎます'));
    fs.writeFileSync(r.filePath, buf);
    return { path: r.filePath };
  });
  handle('file:open', async () => {
    const r = await dialog.showOpenDialog(dialogParent(), {
      title: tr('Pipeline（.json）か、Pipelineとカスタムエージェントをまとめた zip を選択'),
      properties: ['openFile'],
      filters: [{ name: tr('Pipeline（.json / .zip）'), extensions: PACK_EXTS }, { name: tr('すべてのファイル'), extensions: ['*'] }],
    });
    if (r.canceled || !r.filePaths[0]) return null;
    const file = r.filePaths[0];
    if (fs.statSync(file).size > 20 * 1024 * 1024) throw new Error(tr('ファイルが大きすぎます（20MB まで）'));
    return { name: path.basename(file), data: fs.readFileSync(file).toString('base64') };
  });
  // agent: claude / codex / antigravity / gemini / cursor / opencode / copilot / amp / pi / droid / relay（Pipeline） / compete（競争。カードが複数できる）。返すのは最初のカードの ID
  // fromChat: 会話の続きとしてタスクを作るときの、元の会話のカードの ID
  // attachments: 添付ファイル [{ name, mediaType, data(base64) }]
  // model: このタスク・会話で使うモデル（空なら設定のエージェントごとの既定）
  // readOnly: ソースを変更しないタスク（SQL を作るだけなど。worktree を作らず、ファイルを書き換えるツールを止める）
  // cycleIds: 入れるサイクル（サイクルを選んでいるときに作ったタスクは、そのサイクルに入る）
  // planReview: 実装の前に計画を見る（プロジェクトの設定「計画を挟む条件」が「カードで印を付けたものだけ」のとき）
  const cycleApi = require('./src/cycles').createCycleApi({ store, onChange: notifyBoard });
  // priority: 優先度（high / normal / low）
  handle('card:create', ({ title, prompt, autoStart, session, skill, agent, model, fromChat, attachments, readOnly, cycleIds, planReview, priority }) => {
    const cards = agents.createTask({ title, prompt, session, skill, agent, model, fromChat, attachments, readOnly: !!readOnly, planReview: !!planReview, priority });
    cycleApi.assignNew(cards.map((c) => c.id), cycleIds);
    if (autoStart) for (const c of cards) agents.start(c.id);
    return cards[0].id;
  });
  // 始める前の見積もり（作る画面で、前に完了した似たタスクから「だいたい 15 分・$0.8・差し戻し率 30%」を出す）
  handle('card:estimate', ({ title, prompt } = {}) => agents.estimateTask({ title, prompt }));
  // CLI・MCP の API だけで使う操作（リポジトリを指定して、画面のタブを切り替えずに読む・作る）
  // まだタブに無いリポジトリにタスクを作るときは、タブに足す（今開いているタブは切り替えない。何も開いていなければ開く）
  const addRepoTab = async (picked) => {
    const dir = await resolveRepoDir(String(picked || '').trim());
    const s = store.settings;
    if (!s.repoPath) return openRepo(dir);
    if (cleanRepoTabs(s.repoTabs, s.repoPath).includes(dir)) return dir;
    const fresh = !hasRepoSettings(s, dir);
    s.repoTabs = openRepoTab(s.repoTabs, s.repoPath, dir);
    s.recentRepoPaths = touchRecentRepo(s.recentRepoPaths, dir);
    store.save();
    notifyBoard();
    if (fresh) await initRepoSettings(dir).catch(() => {});
    if (fresh) agents.ensureRepoMap(dir);
    refreshCodeHost(dir).catch(() => {});
    return dir;
  };
  const apiOps = createApiOps({ store, agents, addRepo: addRepoTab });
  handle('api:status', () => apiOps.status());
  handle('api:tasks', (a) => apiOps.tasks(a || {}));
  handle('api:task', (a) => apiOps.task(a || {}));
  handle('api:create', (a) => apiOps.create(a || {}));
  handle('api:pipelines', (a) => apiOps.pipelines(a || {}));
  handle('api:pairCode', () => {
    if (!apiServer?.listening()) throw new Error(tr('CLI・MCP の API が動いていません'));
    apiPair = apiServer.refreshPairCode();
    notifyApi();
    if (HEADLESS) headlessLib.log(`CLI・MCP のペアリングのコードを出しました（${new Date(apiPair.expiresAt).toLocaleTimeString()} まで）`);
    return { ...apiPair, port: apiServer.port };
  });
  handle('api:devices', () => apiStatus().server.devices);
  handle('api:revoke', ({ id } = {}) => {
    const r = apiServer ? apiServer.revokeDevice(String(id || '')) : false;
    notifyApi();
    return r;
  });
  handle('chat:create', ({ message, title, session, skill, agent, model, attachments }) => agents.createChat({ message, title, session, skill, agent, model, attachments }).id);
  handle('card:createFromIssues', async ({ numbers, extra, autoStart, session, skill, agent, model, cycleIds }) => {
    const { cards, errors, similar } = await agents.createFromIssues({ numbers, extra, session, skill, agent, model });
    cycleApi.assignNew(cards.map((c) => c.id), cycleIds);
    if (autoStart) for (const c of cards) agents.start(c.id);
    return { ids: cards.map((c) => c.id), errors, similar };
  });
  handle('repo:github', async () => {
    const repo = store.settings.repoPath;
    if (!repo) return null;
    const { repoSlug } = require('./src/github');
    const slug = await repoSlug(repo).catch(() => null);
    return { slug, gh: !!resolveCommand('gh') };
  });
  // 連携: 設定の「連携」の欄。トークンは受け取るだけで、値はどのチャンネルでも返さない（設定済みかどうかだけ返す）
  handle('trackers:list', () => trackers.publicList());
  handle('trackers:save', ({ id, config, secrets } = {}) => trackers.save(id, { config, secrets }));
  handle('trackers:remove', ({ id } = {}) => trackers.remove(id));
  handle('trackers:test', ({ id, config, secrets } = {}) => trackers.test(id, { config, secrets }));
  handle('open:external', async (url) => {
    const target = require('./src/external-url').externalUrl(url);
    if (!target) throw new Error(tr('開けない URL です'));
    await shell.openExternal(target);
  });
  // 内蔵ブラウザで覚えたパスワード。画面に渡すのはサイトとユーザー名だけ（パスワードはメインプロセスの外に出さない）
  handle('browser:passwords', () => browserPasswords.list());
  // 保存するかを聞いたログインに答える。answer: 'save'（保存する）・'never'（このサイトでは保存しない）・'dismiss'（今回はしない）
  handle('browser:passwordAnswer', ({ webContentsId, answer } = {}) => {
    const watch = previewGuests.get(Number(webContentsId));
    const p = watch && watch.pending();
    if (!p) return false;
    watch.clear();
    if (answer === 'save') browserPasswords.save(p.site, p.username, p.password);
    else if (answer === 'never') browserPasswords.setNever(p.site, true);
    return true;
  });
  handle('browser:passwordDelete', ({ site, username } = {}) => browserPasswords.remove(String(site || ''), String(username || '')));
  handle('browser:passwordNever', ({ site, on } = {}) => browserPasswords.setNever(String(site || ''), !!on));
  // gh（GitHub CLI）: 状態の確認・インストール・ログイン
  const gh = require('./src/gh');
  const pushEvent = (channel, payload) => {
    send(channel, payload);
    remoteHost?.broadcast(channel, payload);
  };
  handle('gh:status', () => gh.status());
  handle('gh:install', () => gh.install((line) => pushEvent('gh:event', { type: 'line', line })));
  handle('gh:login', () =>
    gh.login((ev) => {
      if (ev.type === 'code') shell.openExternal(ev.url).catch(() => {});
      pushEvent('gh:event', ev);
    }),
  );
  handle('gh:addProjectScope', () =>
    gh.addProjectScope((ev) => {
      if (ev.type === 'code') shell.openExternal(ev.url).catch(() => {});
      pushEvent('gh:event', ev);
    }),
  );
  handle('gh:cancel', () => gh.cancel());
  handle('card:update', ({ id, title, prompt, skill, attachments, removeAttachments }) => agents.updateCard(id, { title, prompt, skill, attachments, removeAttachments }));
  handle('card:start', (id) => agents.start(id));
  handle('card:resume', (id) => agents.resume(id));
  handle('card:resumeAll', () => agents.resumeAll(store.settings.repoPath));
  handle('card:dismissInterrupted', (id) => agents.dismissInterrupted(id));
  // 優先度を変える・優先度の低いタスクに席を譲ってもらって今すぐ始める
  handle('card:setPriority', ({ id, priority }) => agents.setPriority(id, priority));
  handle('card:startNow', (id) => agents.startNow(id));
  handle('card:setBudget', ({ id, usd, minutes }) => agents.setBudget(id, { usd, minutes }));
  handle('card:continueBudget', ({ id, usd }) => agents.continueOverBudget(id, { usd }));
  handle('card:dismissBudget', (id) => agents.dismissBudgetHold(id));
  handle('card:setLater', ({ id, at }) => agents.setLater(id, at));
  handle('card:returnLater', (id) => agents.returnLater(id));
  handle('card:markSeen', (id) => agents.markSeen(id));
  handle('card:stop', (id) => agents.stop(id));
  // 指示の入力の補助: @ でファイル・関数、# で Issue の候補を出す（タスクの候補は画面が盤面から出す）。
  // cardId があれば、そのタスクの worktree から探す
  handle('prompt:refs', ({ kind, query, cardId, limit } = {}) => {
    const c = cardId ? store.card(cardId) : null;
    const repoPath = (c && c.repoPath) || store.settings.repoPath;
    const root = (c && c.worktreePath && fs.existsSync(c.worktreePath) && c.worktreePath) || repoPath;
    if (kind === 'issues' && (store.settings.issueProvider || 'github') !== 'github') return [];
    return promptRefs.lookup({ kind, query, root, repoPath, limit });
  });
  handle('card:send', ({ id, message, skill, attachments, agent, model }) => agents.send(id, message, skill, attachments, { agent, model }));
  handle('card:rewind', ({ id, checkpointId }) => agents.rewind(id, checkpointId));
  handle('compete:adopt', (id) => agents.adoptCompetitor(id));
  // サブタスク: 開始前に決める・提案に答える・確かめたサブタスクを親のブランチに取り込む
  handle('subtasks:set', ({ id, items, merge }) => agents.setSubtasks(id, { items, merge }));
  handle('subtasks:accept', ({ id, items, merge, createIssues }) => agents.acceptSubtasks(id, { items, merge, createIssues: !!createIssues }));
  handle('subtasks:decline', (id) => agents.declineSubtasks(id));
  // 計画を見てから実装させる: OK（text: 書き換えた計画）・直す（指摘）・やめる
  handle('plan:approve', ({ id, text }) => agents.approvePlan(id, { text: typeof text === 'string' ? text : undefined }));
  handle('plan:revise', ({ id, feedback }) => agents.revisePlan(id, feedback));
  handle('plan:cancel', (id) => agents.cancelPlan(id));
  // 「学んだこと」の提案を承認して .worktree-kanban/notes.md に足す（approve: false なら見送る）
  // 設計の判断の記録（ADR）の下書きを承認して worktree に書いてコミットする / 残さない
  handle('adr:settle', ({ id, approve, title, body } = {}) => agents.settleAdr(id, { approve: approve !== false, title: typeof title === 'string' ? title : undefined, body: typeof body === 'string' ? body : undefined }));

  handle('humanTasks:set', ({ id, taskId, done }) => agents.setHumanTaskDone(id, taskId, done !== false));
  handle('humanTasks:add', ({ id, text, detail }) => agents.addHumanTask(id, text, detail));
  handle('humanTasks:remove', ({ id, taskId }) => agents.removeHumanTask(id, taskId));
  handle('humanTasks:pending', (opts) => agents.pendingHumanTasks(opts && typeof opts === 'object' ? { repoPath: opts.repoPath, mergedOnly: !!opts.mergedOnly } : {}));
  // リポジトリの地図（.worktree-kanban/map.md）: 見る・作る（作り直す）・直して保存する。今開いているリポジトリのもの
  handle('repoMap:get', () => agents.repoMapGet(store.settings.repoPath));
  handle('repoMap:generate', () => {
    const dir = store.settings.repoPath;
    // 作り終わるまで待たない（状態はボードの repoMap で知らせる）
    agents.generateRepoMap(dir).catch(() => {});
    return agents.repoMapStatus(dir);
  });
  handle('repoMap:save', ({ text } = {}) => agents.saveRepoMap(store.settings.repoPath, String(text || '')));
  // 地図の「設計の判断（ADR）」の節から ADR を開く: 中身を読む・OS の既定のアプリで開く（どちらも一覧にあるものだけ）
  handle('repoMap:adr', ({ rel } = {}) => agents.readRepoAdr(store.settings.repoPath, rel));
  handle('repoMap:openAdr', async ({ rel } = {}) => {
    const { file } = agents.readRepoAdr(store.settings.repoPath, rel);
    const err = await shell.openPath(file);
    if (err) throw new Error(err);
  });
  handle('learnings:settle', ({ id, ids, approve, texts }) => agents.settleLearnings(id, ids, { approve: approve !== false, texts: texts && typeof texts === 'object' ? texts : {} }));
  handle('subtasks:approve', (id) => agents.approveSubtask(id));
  // まとめて探す検索（カード・ADR・学んだこと・地図）。scope: 'all' なら開いているタブのリポジトリすべて、それ以外は今のリポジトリ
  handle('search:query', ({ q, scope, limit } = {}) => {
    const { cleanRepoTabs } = require('./src/store');
    const cur = store.settings.repoPath;
    const dirs = scope === 'all' ? cleanRepoTabs(store.settings.repoTabs, cur) : cur ? [cur] : [];
    const repos = dirs.map((dir) => {
      const rs = store.repoSettings(dir);
      return { path: dir, adrDir: rs.adrDir };
    });
    const r = require('./src/search').search({ query: typeof q === 'string' ? q : '', cards: store.cards, repos, limit });
    return { ...r, current: cur || '', repos: dirs };
  });
  // 検索の結果から文書（ADR・学んだこと・地図）を開く。開いているタブのリポジトリの、決まったファイルだけを読む
  handle('search:doc', ({ repoPath, kind, rel } = {}) => {
    const { cleanRepoTabs } = require('./src/store');
    if (!cleanRepoTabs(store.settings.repoTabs, store.settings.repoPath).includes(repoPath)) throw new Error(tr('そのリポジトリはタブにありません'));
    return require('./src/search').readDoc({ repoPath, adrDir: store.repoSettings(repoPath).adrDir, kind, rel: typeof rel === 'string' ? rel : '' });
  });
  // サブタスクだけ開始する・状態をドラッグ&ドロップで変える・残りを自動で進める。ボードのカードの列を変える
  handle('subtasks:startOne', ({ id, key }) => agents.startSubtaskOnly(id, key));
  handle('subtasks:move', ({ id, key, to }) => agents.moveSubtask(id, key, to));
  handle('subtasks:auto', (id) => agents.autoRunSubtasks(id));
  handle('subtasks:edit', ({ id, key, title, prompt }) => agents.editSubtask(id, key, { title, prompt }));
  handle('card:move', ({ id, to }) => agents.moveCard(id, to));
  // ボードのカードを、設定した列（とレーン）へ動かす
  handle('card:place', ({ id, col, lane }) => agents.placeCard(id, col, lane || null));
  // ボードの列とレーン: 説明を AI に「段階＋条件」へ変換してもらう（保存はしない）・保存する・今までの4つの列に戻す
  handle('columns:convert', ({ draft, agent } = {}) => {
    const use = providers.isAgent(agent) ? agent : providers.defaultAgentOf(store.settings);
    const cwd = store.settings.repoPath || require('os').homedir();
    const ask = (prompt) => agents.askOnce(use, cwd, prompt, undefined, 300000);
    return require('./src/columns-ai').convertColumns(ask, draft);
  });
  handle('columns:save', ({ config } = {}) => {
    const d = store.settings.repoPath;
    if (!d) throw new Error(tr('リポジトリを開いていません'));
    ColumnsFile.writeColumns(d, config);
    boardColumns.forget(d);
    notifyBoard();
    return boardColumnsState(d);
  });
  handle('columns:reset', () => {
    const d = store.settings.repoPath;
    if (!d) throw new Error(tr('リポジトリを開いていません'));
    ColumnsFile.removeColumns(d);
    boardColumns.forget(d);
    notifyBoard();
    return boardColumnsState(d);
  });
  handle('compete:compare', (id) => agents.compareCompetitors(id).id);
  handle('card:suggestSkills', ({ id }) => agents.suggestSkills(id));
  // 改善タスクの提案: 「タスクにする」（Todo のタスクにする）・「見送る」（カードを消し、同じ提案はもう出さない）
  handle('proposal:accept', (id) => agents.acceptProposal(id));
  handle('proposal:dismiss', (id) => agents.dismissProposal(id));
  handle('notifications:read', ({ ids } = {}) => agents.readNotifications(store.settings.repoPath, ids));
  handle('notifications:clear', ({ ids } = {}) => agents.clearNotifications(store.settings.repoPath, ids));
  handle('notifications:act', ({ id }) => agents.actNotification(id));
  const scheduleApi = createScheduleApi({ scheduler, store });
  handle('schedules:create', (p) => scheduleApi.create(p));
  handle('schedules:update', (p) => scheduleApi.update(p));
  handle('schedules:delete', (p) => scheduleApi.delete(p));
  handle('schedules:run', (p) => scheduleApi.run(p));
  // 日・週のまとめ（設定でオンのときだけ。オフなら例外）。p: { period: 'day'|'week', scope: 'repo'|'all', targets?: ['slack'|'notion'] }
  handle('digest:preview', (p) => digest.preview({ period: p && p.period, scope: p && p.scope }));
  // 日・週のまとめの GIF・スライド（src/recap.js）
  handle('digest:recap', (p) => recap.generateDigest(digest.build({ period: p && p.period, scope: p && p.scope }), { hideCost: !!(p && p.hideCost) }));
  handle('digest:recapResult', (p) => recap.digestResult(p && p.period, p && p.scope));
  handle('digest:recapSave', async (p) => {
    const d = digest.build({ period: p && p.period, scope: p && p.scope });
    return saveRecapFile(recap.digestResult(d.period, d.scope), p && p.kind, require('./src/digest').digestTitle(d));
  });
  handle('digest:recapShow', (p) => showRecapFolder(recap.digestResult(p && p.period, p && p.scope)));
  handle('digest:post', (p) => digest.post({ period: p && p.period, scope: p && p.scope, targets: p && Array.isArray(p.targets) ? p.targets : [] }));
  // サイクル（期間とゴールを持つ、タスクのまとまり。プロジェクトごと）
  handle('cycles:create', (p) => cycleApi.create(p));
  handle('cycles:update', (p) => cycleApi.update(p));
  handle('cycles:delete', (p) => cycleApi.delete(p));
  handle('cycles:setCard', (p) => cycleApi.setCard(p));
  // スプリントのブランチを、作成元（ベース）のブランチへマージする / PR を作る
  handle('cycles:merge', async (p) => {
    try {
      return await agents.mergeSprintBranch(p && p.id, { push: !!(p && p.push) });
    } finally {
      notifyBoard();
    }
  });
  handle('cycles:pr', async (p) => {
    try {
      return await agents.sprintPullRequest(p && p.id, { title: p && p.title, body: p && p.body });
    } finally {
      notifyBoard();
    }
  });
  // agent を渡すと、そのエージェントで使えるスキル（そのエージェントの置き場所・共通の .agents/skills・Claude Code の置き場所）
  handle('skills:list', async (arg) => {
    const agent = arg && require('./src/providers').isAgent(arg.agent) ? arg.agent : undefined;
    return require('./src/skills').listSkills(store.settings.repoPath, { configDir: await claudeConfigFor(store.settings.repoPath), agent });
  });
  handle('card:btw', ({ id, text }) => agents.btw(id, text));
  handle('card:setSession', ({ id, session }) => agents.setSession(id, session));
  // 会話の一覧（このリポジトリとタスク用 worktree の会話だけ）。どのカードが使っているか（usedBy）も付ける
  handle('sessions:list', async () => {
    const usage = agents.sessionUsage();
    return require('./src/sessions')
      .listSessions(store.settings.repoPath, { configDir: await claudeConfigFor(store.settings.repoPath) })
      .filter((s) => s.related)
      .map((s) => ({ ...s, usedBy: usage.get(s.id) || [] }));
  });
  handle('sessions:delete', ({ ids } = {}) => agents.deleteSessions(ids));
  handle('card:logs', (id) => agents.logs(id));
  handle('card:diff', (id) => agents.diff(id));
  // 差分の行への質問（コードは変えずに答えてもらう）。答えはカードの diffQuestions に入る
  handle('card:askDiff', ({ id, ...input } = {}) => agents.askDiffQuestion(id, input));
  handle('card:deleteDiffQuestion', ({ id, qid } = {}) => agents.deleteDiffQuestion(id, qid));
  // 変更の説明ツアー（読む順と、ファイルごとの説明）を作る。できたらカードの diffTour に入る
  handle('card:diffTour', (id) => agents.diffTour(id));
  handle('card:worktree', (id) => agents.worktree(id));
  handle('worktrees:usage', (opts = {}) => agents.worktreeUsage({ staleDays: opts.staleDays }));
  // 成果物のギャラリー（src/gallery.js）: 一覧・1 つ分の中身・フォルダで表示
  {
    const gallery = require('./src/gallery');
    const vcDir = () => (visualCompare ? visualCompare.dir : '');
    handle('gallery:list', (cardId) => gallery.list(cardId ? store.cards.filter((c) => c && c.id === String(cardId)) : store.cards));
    handle('gallery:read', (id) => gallery.read(store.cards, vcDir(), String(id || '')));
    handle('gallery:reveal', (id) => shell.showItemInFolder(gallery.filePath(store.cards, vcDir(), String(id || ''))));
  }
  handle('worktrees:cleanup', ({ paths, staleDays } = {}) => agents.cleanupWorktrees(paths, { staleDays }));
  handle('card:scripts', (id) => agents.scriptState(id));
  // 画面の比較: 撮り直す・結果（画像は data URL）・ログインのパスワード（今のプロジェクト。画面には有無だけを返す）
  handle('card:visualCompare', (id) => visualCompare.start(id));
  handle('card:visualCompareResult', (id) => visualCompare.images(id));
  // タスクの振り返り: 作る・前に作ったもの・保存する・フォルダを開く
  handle('card:recap', ({ id, hideCost, hidePrompt } = {}) => recap.generate(id, { hideCost: !!hideCost, hidePrompt: !!hidePrompt }));
  handle('card:recapResult', (id) => recap.result(id));
  handle('card:recapSave', ({ id, kind } = {}) => {
    const c = store.card(id);
    return saveRecapFile(c && recap.result(c.id), kind, c && c.title);
  });
  handle('card:recapShow', (id) => showRecapFolder(recap.result(id)));
  handle('visualCompare:login', () => visualCompare.loginState(store.settings.repoPath));
  // 動作確認の録画（GIF は data URL）
  handle('card:agentVerifyResult', (id) => agentVerify.images(id));
  handle('visualCompare:setPassword', ({ password } = {}) => visualCompare.setPassword(store.settings.repoPath, String(password || '').slice(0, 1000)));
  // デザインとの比較: カードのデザインの一覧・比べるか／比べるページ・Figma のアクセストークン（画面には有無だけを返す）
  handle('card:designs', (id) => visualCompare.designs(id));
  handle('card:designSettings', ({ id, patch } = {}) => visualCompare.setDesignSettings(id, patch));
  handle('visualCompare:figma', () => visualCompare.figmaState());
  handle('visualCompare:setFigmaToken', ({ token } = {}) => visualCompare.setFigmaToken(String(token || '').slice(0, 500)));
  handle('card:runScript', ({ id, kind }) => agents.startScriptNow(id, kind));
  handle('card:stopScript', (id) => agents.stopScriptNow(id));
  handle('card:merge', async ({ id, target, createNew, keep, push, adr }) => {
    // push するかどうかはプロジェクトごとに覚えておき、次のマージでも同じにする
    const card = store.card(id);
    store.setRepoSettingsByUser((card && card.repoPath) || store.settings.repoPath, { pushAfterMerge: !!push });
    store.save();
    return agents.merge(id, { target, createNew, keep, push, adr: cleanAdrChoice(adr) });
  });
  // マージの順番待ち: base に追いつく → テスト（セットアップ・実行のスクリプト）→ マージ を1つずつ進める
  handle('card:queueMerge', async ({ id, target, keep, push }) => {
    const card = store.card(id);
    store.setRepoSettingsByUser((card && card.repoPath) || store.settings.repoPath, { pushAfterMerge: !!push });
    store.save();
    return agents.queueMerge(id, { target, keep, push });
  });
  handle('card:unqueueMerge', (id) => agents.unqueueMerge(id));
  handle('card:autopilotResume', (id) => agents.autopilotResume(id));
  handle('card:pr', ({ id, base, title, body, keep, adr }) => agents.createPullRequest(id, { base, title, body, keep, adr: cleanAdrChoice(adr) }));
  // PR のタイトルと本文の下書き（PR テンプレートとドキュメントのルールに従う）
  handle('card:prDraft', ({ id, base } = {}) => agents.prDraft(id, { base }));
  handle('card:discard', (id) => agents.discard(id));
  handle('card:complete', (id) => agents.complete(id));
  handle('base:catchUp', ({ id, mode }) => agents.catchUpBase(id, mode));
  handle('overlap:wait', ({ id, withId }) => agents.waitForOverlap(id, withId));
  handle('overlap:release', (id) => agents.releaseOverlapHold(id, { manual: true }));
  handle('overlap:continue', ({ id, withId }) => agents.continueOverlap(id, withId));
  handle('conflict:resolve', ({ id, mode }) => agents.resolveConflict(id, mode));
  handle('conflict:complete', (id) => agents.completeConflict(id));
  handle('conflict:abort', (id) => agents.abortConflict(id));
  handle('conflict:dismiss', (id) => agents.dismissConflict(id));
  handle('conflict:fromPr', (id) => agents.reopenPrConflict(id));
  handle('conflict:retrySubtask', (id) => agents.retrySubtaskMerge(id));
  handle('conflict:inSubtask', (id) => agents.resolveSubtaskConflictInChild(id));
  handle('ci:fix', (id) => agents.fixCi(id));
  handle('tests:fix', ({ id, source, name } = {}) => agents.fixTests(id, { source, name }));
  handle('review:fix', (id) => agents.fixReviewComments(id));
  handle('card:permission', ({ id, reqId, decision, message }) => agents.answerPermission(id, reqId, decision, message));
  handle('card:answer', ({ id, reqId, answers }) => agents.answerQuestion(id, reqId, answers));
  // ---- アプリの中のターミナル（シェルだけ。src/terminal.js） ----
  // タスクのターミナルは worktree（git で管理していないフォルダのタスクはそのフォルダ）、自由なターミナルは今のリポジトリ（無ければホーム）で開く
  const terminalCwd = ({ kind, cardId, cwd } = {}) => {
    if (kind === 'card') {
      const c = agents.must(cardId);
      // worktree がまだ無い（開始前の）タスクでは、リポジトリ本体では開かない（タスクの作業と取り違えないように）
      const dir = c.noGit || c.kind === 'chat' ? c.repoPath : c.worktreePath;
      if (!dir || !(wsl.isWslPath(dir) || fs.existsSync(dir))) throw new Error(tr('worktree がありません'));
      return dir;
    }
    const want = String(cwd || '').trim();
    if (want && (wsl.isWslPath(want) || fs.existsSync(want))) return want;
    const repo = store.settings.repoPath;
    return repo && (wsl.isWslPath(repo) || fs.existsSync(repo)) ? repo : require('os').homedir();
  };
  const terminalTitle = ({ kind, cardId } = {}, dir) => {
    if (kind === 'card') {
      const c = store.card(cardId);
      return (c && c.title) || tr('タスク');
    }
    return path.basename(String(dir).replace(/[\\/]+$/, '')) || dir;
  };
  handle('terminal:available', () => terminals.available());
  handle('terminal:list', () => terminals.list());
  handle('terminal:open', (arg = {}) => {
    const kind = arg.kind === 'card' ? 'card' : 'free';
    const dir = terminalCwd({ ...arg, kind });
    return terminals.open({ kind, cardId: arg.cardId, cwd: dir, title: terminalTitle({ ...arg, kind }, dir), cols: arg.cols, rows: arg.rows });
  });
  handle('terminal:attach', ({ id } = {}) => terminals.attach(id));
  // 出力を offset の続きから読む（待ち受け型。スマホが使う）
  handle('terminal:read', ({ id, offset, wait } = {}) => terminals.read(id, offset, Math.min(20000, Math.max(0, Number(wait) || 0))));
  handle('terminal:write', ({ id, data } = {}) => terminals.write(id, data));
  handle('terminal:resize', ({ id, cols, rows } = {}) => terminals.resize(id, cols, rows));
  handle('terminal:close', ({ id } = {}) => terminals.close(id));
  // アプリの中で開けないとき（node-pty も python3 も使えない）の代わり: OS のターミナルをそのフォルダで開く
  handle('terminal:openExternal', (arg = {}) => terminals.openExternal(terminalCwd({ ...arg, kind: arg.cardId ? 'card' : 'free' })));

  handle('card:open', async (id) => {
    const c = agents.must(id);
    const dir = c.noGit ? c.repoPath : c.worktreePath;
    if (!dir) throw new Error(tr('worktree がありません'));
    const err = await shell.openPath(dir);
    if (err) throw new Error(err);
  });

  // エディタ（VS Code・Cursor・JetBrains）で worktree を開く。使えるものは、そのつど探す（入れた・消したがすぐ反映されるように）
  const findEditors = () => editors.detectEditors({ which: resolveCommand });
  handle('editor:list', () => findEditors().map((e) => ({ id: e.id, label: e.label, family: e.family })));
  handle('card:openEditor', async ({ id, editor } = {}) => {
    const c = agents.must(id);
    const dir = c.noGit ? c.repoPath : c.worktreePath;
    if (!dir) throw new Error(tr('worktree がありません'));
    const found = findEditors().find((e) => e.id === editor);
    if (!found) throw new Error(tr('{name} が見つかりません。インストールして、コマンド（code・cursor・idea など）を PATH に入れてください', { name: (editors.editorById(editor) || { label: String(editor || '') }).label }));
    const cmd = editors.openCommand(found, dir, { parseWslPath: wsl.parseWslPath });
    await new Promise((resolve, reject) => {
      let child;
      try {
        child = require('child_process').spawn(cmd.file, cmd.args, { detached: true, stdio: 'ignore', windowsHide: true, shell: !!cmd.shell });
      } catch (err) {
        reject(err);
        return;
      }
      child.once('error', reject);
      child.once('spawn', () => {
        child.unref();
        resolve();
      });
    });
    return { editor: found.id };
  });

  // 前回ホストを有効にしていたら、起動時に待ち受けを再開する
  if (store.settings.remoteHostEnabled) {
    try {
      await startRemoteHost();
    } catch (err) {
      console.error('遠隔ホストの起動に失敗:', err);
      store.settings.remoteHostEnabled = false;
      store.save();
    }
  }

  // CLI・MCP の API（既定で動かす。wtk が常駐モードを起動したときは --api で必ず動かす）
  if (store.settings.apiEnabled || process.argv.includes('--api')) {
    startApi()
      .then((st) => {
        if (HEADLESS) headlessLib.log(`CLI・MCP の API: 127.0.0.1:${st.server.port} で待ち受けています`);
      })
      .catch((err) => console.error('CLI・MCP の API の起動に失敗:', err));
  }
  // 前に置いた wtk が古い場所のアプリを指していたら、書き直す（アプリを移した・AppImage を入れ替えた）
  try {
    cliShim.refreshShim(cliShimPlan());
  } catch (err) {
    console.error('wtk を書き直せませんでした:', err.message);
  }

  // 前回スマホから使えるようにしていたら、起動時に再開する（トンネルがつながるのは待たない）
  if (store.settings.mobileEnabled) {
    startMobile().catch((err) => console.error('スマホ用のサーバーの起動に失敗:', err));
  }

  // 以前の版で保存したトークン（接続先1つ分）を、これまでの接続に移す
  if (store.settings.remoteClientToken && (store.settings.remoteClientMode === 'direct' || String(store.settings.remoteSshHost || '').trim()) && !findConnectionHistory(store.settings.remoteClientHistory, connectionKey(currentConnection()))) {
    store.settings.remoteClientHistory = upsertConnectionHistory(store.settings.remoteClientHistory, currentConnection(), { token: store.settings.remoteClientToken, at: 0 });
    store.save();
  }

  // メニューの About に寄付のページを開く項目を足す（開くのは http(s) だけ）
  if (!HEADLESS) {
    const { Menu, MenuItem } = require('electron');
    require('./src/about-menu').installSponsorMenu({ app, Menu, MenuItem, tr, openUrl: (url) => require('./src/external-url').externalUrl(url) && shell.openExternal(url).catch(() => {}) });
  }
  setupTray(); // メニューバー（タスクトレイ）。常駐モードでは何もしない
  if (HEADLESS) await startHeadless();
  else createWindow();
  scheduler.start();
  // 前回クライアントとして接続したまま終えていたら、その接続を裏で再開する（自分で切断していたらしない）
  // 常駐モードは操作される側なので、ほかのホストへはつながない
  if (!HEADLESS && store.settings.remoteClientResume && !remoteHost?.listening()) resumeRemote();
  app.on('activate', () => {
    // タスクの別ウィンドウ・メニューバーの小窓だけが残っているときも、メインのウィンドウを開き直す
    if (HEADLESS || (win && !win.isDestroyed())) return;
    // ウィンドウを閉じて裏で動いているあいだに新しい版が入ったら、新しい版で起動し直す
    if (appReplaced()) {
      app.relaunch();
      app.quit();
      return;
    }
    createWindow();
  });
});

// メインのウィンドウを出して、タスクを開く（デスクトップ通知・メニューバーの小窓から）。
// 別のリポジトリのタスクなら、そのリポジトリに移ってから開く。n は { cardId, repoPath? }（cardId が無ければウィンドウを出すだけ）
async function showTaskInMain(n) {
  if (HEADLESS || quitState !== 'idle') return;
  const fresh = !win || win.isDestroyed();
  if (fresh) createWindow();
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
  if (process.platform === 'darwin') app.focus({ steal: true });
  const card = n && n.cardId ? store.cards.find((x) => x.id === n.cardId) : null;
  const plan = notificationClickPlan(n || {}, { card, currentRepo: store.settings.repoPath, viewingHost: remoteClient?.connected && clientView === 'host' });
  if (plan.toLocal) clientView = 'local';
  // フォルダがなくなっていたら開かない（repo:open は「最近開いたリポジトリ」から外してしまう）
  const openRepo = plan.openRepo && fs.existsSync(plan.openRepo) ? plan.openRepo : '';
  if (openRepo) await dispatch('repo:open', { path: openRepo, target: 'local' }).catch(() => {});
  if (fresh) {
    // 作ったばかりのウィンドウは、画面がボードを読み込んでから開く
    const w = win;
    await new Promise((resolve) => (w.webContents.isLoading() ? w.webContents.once('did-finish-load', resolve) : resolve()));
    if (plan.focusId) for (const ms of [600, 1500]) setTimeout(() => sendMain('card:focus', plan.focusId), ms);
    return;
  }
  // カードが画面に届いてから開く（notifyBoard は少し遅れる）
  if (plan.toLocal || openRepo) send('board:changed', viewBoard());
  if (plan.focusId) sendMain('card:focus', plan.focusId);
}

// メニューバー（タスクトレイ）の常駐。設定（このマシンだけ）で切り替える。既定はオン
function setupTray() {
  if (HEADLESS) return;
  const { Tray, Menu, nativeImage, screen } = require('electron');
  const { TrayController } = require('./src/tray');
  tray = new TrayController({
    electron: { Tray, Menu, BrowserWindow, nativeImage, screen },
    getCards: () => store.cards,
    openMain: (cardId) => showTaskInMain({ cardId: cardId || '' }).catch(() => {}),
    quit: () => app.quit(),
  });
  try {
    tray.setEnabled(store.settings.trayEnabled !== false);
  } catch (err) {
    // トレイを出せない環境（Linux の一部のデスクトップなど）でも、アプリは止めない
    console.error('メニューバー（タスクトレイ）に出せませんでした:', err.message);
    tray.setEnabled(false);
  }
  // 小窓（renderer/tray.html）からだけ受ける操作。答えはメインの画面・受信箱と同じ処理に渡す。
  // 遠隔操作でホストを見ていても、小窓はこのマシンのタスクだけを扱うので、dispatch を通さずこのマシンで行う
  const fromPopup = (channel, fn) =>
    ipcMain.handle(channel, async (e, arg) => {
      try {
        if (!tray || !tray.isPopup(e.sender)) throw new Error('not allowed');
        return { ok: true, data: await fn(arg || {}) };
      } catch (err) {
        return { ok: false, error: (err && err.message) || String(err) };
      }
    });
  fromPopup('tray:state', () => tray.state());
  fromPopup('tray:permission', ({ id, reqId, decision, message }) => localHandlers.get('card:permission')({ id, reqId, decision, message }));
  fromPopup('tray:answer', ({ id, reqId, answers }) => localHandlers.get('card:answer')({ id, reqId, answers }));
  fromPopup('tray:spec', ({ id, message }) => localHandlers.get('card:send')({ id, message: String(message || ''), skill: null }));
  fromPopup('tray:openMain', ({ id }) => {
    tray.closePopup();
    return showTaskInMain({ cardId: String(id || '') });
  });
  fromPopup('tray:close', () => tray.closePopup());
}

// ---- 常駐モード（--headless） ----

// トークンを環境変数と、本人しか読めないファイル（既定は userData/headless.env）から読む。
// ファイルが本人以外も読めるときは、気づけるように起動をやめる
function headlessSecretOverrides(userData) {
  const file = headlessOpts.secretsFile || path.join(userData, headlessLib.DEFAULT_SECRETS_FILE);
  try {
    const o = headlessLib.createSecretOverrides({ env: process.env, file });
    const known = [...trackersRegistry.list().flatMap((p) => (p.configFields || []).filter((f) => f.type === 'secret').map((f) => trackersRegistry.secretName(p.id, f.name))), MOBILE_TOKEN_SECRET];
    const found = o.found(known);
    headlessLib.scrubSecretEnv(process.env, known);
    headlessLib.log(found.length ? `トークン: ${found.join(', ')} を使います（ファイル: ${file}）` : `トークン: 環境変数にも ${file} にもありません（OS の安全な保存先に保存したものを使います）`);
    return o;
  } catch (err) {
    console.error(err.message);
    headlessLib.clearLockInfo(userData);
    process.exit(1);
  }
}

// 画面の代わりに、状態をログに出す。シグナルで終了する。--remote-host なら遠隔操作のホストを始める
async function startHeadless() {
  headlessLib.log(`Worktree Kanban ${app.getVersion()} を常駐モードで起動しました（pid ${process.pid}、データ: ${app.getPath('userData')}）`);
  let signals = 0;
  const onSignal = (sig) => {
    // 2回目は待たずに終わる（タスクの片付けが止まったとき）
    if (++signals > 1) return app.exit(1);
    headlessLib.log(`${sig} を受け取りました。終了します`);
    app.quit();
  };
  for (const sig of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.on(sig, () => onSignal(sig));

  // 遠隔操作のホスト: 操作側の PC から SSH 経由でつなぎ、ボードと設定（連携など）を画面で操作する
  if (headlessOpts.remoteHost && !remoteHost?.listening()) {
    if (headlessOpts.remoteHost.port) store.settings.remotePort = Math.min(65535, Math.max(1024, headlessOpts.remoteHost.port));
    cancelConnecting();
    store.settings.remoteClientResume = false;
    store.save();
    try {
      await startRemoteHost();
    } catch (err) {
      console.error('遠隔操作のホストを始められませんでした:', err.message);
    }
  }
  let lastCode = null;
  const logPair = () => {
    const st = remoteHost?.status();
    if (!st || !st.listening || !st.pairCode || st.pairCode === lastCode) return;
    lastCode = st.pairCode;
    headlessLib.log(`遠隔操作のホスト: 127.0.0.1:${st.port} で待ち受けています。ペアリングのコード ${st.pairCode}（${new Date(st.pairExpiresAt).toLocaleTimeString()} まで。出し直すには kill -USR2 ${process.pid}）`);
  };
  remoteHost?.on('changed', logPair);
  logPair();
  if (process.platform !== 'win32') {
    process.on('SIGUSR2', () => {
      if (!remoteHost?.listening()) return headlessLib.log('遠隔操作のホストが動いていないので、ペアリングのコードは出せません（--remote-host を付けて起動してください）');
      remoteHost.refreshPairCode();
    });
  }

  // Slack の状態。承認待ち・質問は、つながっていて通知のチャンネルがあるときだけ Slack に届く
  let lastSlack = '';
  const logSlack = () => {
    const st = slack.status();
    const line = `${st.state}${st.text ? `: ${st.text}` : ''}`;
    if (line === lastSlack) return;
    lastSlack = line;
    if (st.state !== 'off') headlessLib.log(`Slack: ${line}`);
  };
  slack.on('status', logSlack);
  logSlack();
  const slackConf = trackers.configOf('slack') || {};
  if (slack.status().state === 'off') headlessLib.log('Slack につながっていません（連携の設定か、トークンが足りません）。承認待ちと質問は、答えが来るまで待ちますが、どこにも通知されません（遠隔操作かスマホの画面で答えてください）');
  else if (!slackConf.notifyChannel) headlessLib.log('Slack の「通知を投稿するチャンネル ID」が空です。Slack から頼んだタスク以外の承認待ちと質問は、Slack に通知されません');

  // 新しい版が出たら知らせる（常駐モードは自動では入れ替えない）
  let lastAvailable = '';
  updater.on('changed', () => {
    const st = updater.status();
    if (st.state !== 'available' || st.latestVersion === lastAvailable) return;
    lastAvailable = st.latestVersion;
    headlessLib.log(`新しい版 ${st.latestVersion} が出ています（常駐モードでは自動で更新しません。止めてから入れ替えてください: ${st.releaseUrl}）`);
  });

  const schedules = store.schedules?.length ?? 0;
  headlessLib.log(`スケジュール ${schedules} 件・実行中のタスクの監視を始めます。止めるには Ctrl+C か kill ${process.pid}`);
}

// ---- アプリの更新 ----
function updateStatus() {
  return { ...updater.status(), autoUpdate: !!store.settings.autoUpdate, lastResult: updateResult, active: agents.activeCount(), quitting: quittingForUpdate };
}

// 入れ替えのスクリプトを起動して、アプリを終了する（終了するときに実行中のタスクは止めてブランチにコミットする）
function installUpdate() {
  const st = updater.install();
  store.settings.updatePending = { from: app.getVersion(), to: st.latestVersion, at: Date.now() };
  store.save();
  quittingForUpdate = true;
  scheduler?.stop();
  send('update:changed', updateStatus());
  // 画面に「更新しています」を出してから終了する
  setTimeout(() => app.quit(), 800);
  return updateStatus();
}

// 「新しい版が出たら自動で更新する」: 実行中・待機中のタスクがないときだけ入れ替える（あれば、なくなるまで待つ）
function maybeAutoUpdate() {
  if (!store.settings.autoUpdate || quittingForUpdate || updater.status().state !== 'available') return;
  // 常駐モードは、入れ替えたあとデスクトップ版として起動し直してしまうので、自動では入れ替えない（ログで知らせる）
  if (HEADLESS) return;
  if (remoteClient?.connected) return; // 遠隔操作中は、勝手に切らない
  const { running, queued } = agents.activeCount();
  if (running || queued) return;
  try {
    installUpdate();
  } catch {
    /* 次に確かめたときにもう一度 */
  }
}

// 振り返りの GIF・スライドを、選んだ場所に保存する（r は Recap の result）
async function saveRecapFile(r, kind, title) {
  if (!r) throw new Error(tr('まだ振り返りを作っていません'));
  const ext = kind === 'html' ? 'html' : 'gif';
  const out = await dialog.showSaveDialog(dialogParent(), {
    title: ext === 'gif' ? tr('振り返りの GIF を保存') : tr('振り返りのスライドを保存'),
    defaultPath: path.join(app.getPath('downloads'), require('./src/recap').fileName(title, ext)),
    filters: [ext === 'gif' ? { name: 'GIF', extensions: ['gif'] } : { name: tr('スライド（HTML）'), extensions: ['html'] }],
  });
  if (out.canceled || !out.filePath) return null;
  fs.copyFileSync(ext === 'gif' ? r.gif : r.html, out.filePath);
  return { path: out.filePath };
}

function showRecapFolder(r) {
  if (!r) throw new Error(tr('まだ振り返りを作っていません'));
  shell.showItemInFolder(r.slides[0] || r.gif);
  return true;
}

// 振り返りのスライド（HTML のファイル）を、画面に出さないウィンドウで開いて PNG にする（src/recap.js から使う）
// JS は動かさない。ほかのページへは移らせない
async function renderSlides(files, { width, height }) {
  const win = new BrowserWindow({
    show: false,
    width,
    height,
    useContentSize: true,
    paintWhenInitiallyHidden: true,
    webPreferences: { partition: 'recap-slides', offscreen: true, sandbox: true, contextIsolation: true, nodeIntegration: false, javascript: false, backgroundThrottling: false },
  });
  const wc = win.webContents;
  wc.setWindowOpenHandler(() => ({ action: 'deny' }));
  wc.on('will-navigate', (e) => e.preventDefault());
  try {
    const out = [];
    for (const file of files) {
      await win.loadFile(file);
      await new Promise((r) => setTimeout(r, 250)); // 画像と文字の描画が落ち着くまで
      const img = await wc.capturePage({ x: 0, y: 0, width, height });
      const s = img.getSize();
      out.push(s.width !== width || s.height !== height ? img.resize({ width, height, quality: 'best' }).toPNG() : img.toPNG());
    }
    return out;
  } finally {
    if (!win.isDestroyed()) win.destroy();
  }
}

function setupUpdater(userData) {
  const logFile = path.join(userData, 'update.log');
  updater = new Updater({ currentVersion: app.getVersion(), packaged: app.isPackaged, logFile });
  // 前の起動で更新したなら、その結果を一度だけ知らせる
  const pending = store.settings.updatePending;
  if (pending && pending.to) {
    updateResult = { ok: app.getVersion() === pending.to, from: pending.from, to: pending.to, log: logFile };
    store.settings.updatePending = null;
    store.save();
  }
  updater.on('changed', () => {
    send('update:changed', updateStatus());
    maybeAutoUpdate();
  });
  updater.startAutoCheck();
  // 自動で更新する設定なら、タスクが終わって手が空いたときにも入れ替える
  setInterval(maybeAutoUpdate, 60000).unref?.();

  handle('update:status', () => updateStatus());
  handle('update:check', async () => {
    await updater.check();
    return updateStatus();
  });
  handle('update:install', () => installUpdate());
  handle('update:setAuto', (on) => {
    store.settings.autoUpdate = !!on;
    store.save();
    maybeAutoUpdate();
    return updateStatus();
  });
  handle('update:dismissResult', () => {
    updateResult = null;
    return updateStatus();
  });
  handle('update:openLog', () => shell.openPath(logFile));
}

app.on('window-all-closed', () => {
  // 常駐モードには画面が無い。画面の比較で撮るための見えないウィンドウを閉じただけで終わらないように
  if (HEADLESS) return;
  if (process.platform !== 'darwin') app.quit();
});

// 2つ目のアプリが起動されかけたとき（そちらはすぐ終わる）は、新しいウィンドウを作らず、今のウィンドウを前に出す
app.on('second-instance', (_e, _argv, _cwd, data) => {
  if (HEADLESS) {
    // 起動しかけた側（デスクトップ版）は、instance.json を見て自分で理由を出して終わる
    headlessLib.log(`もう1つの Worktree Kanban（${(data && data.mode) || '?'}）の起動を断りました`);
    return;
  }
  if (data && data.mode === 'headless') return; // 常駐モードを起動しかけた（そちらが理由を出して終わる）。ウィンドウは前に出さない
  if (!agents) return; // まだ起動の途中
  if (!win || win.isDestroyed()) {
    if (quitState === 'idle') createWindow();
    return;
  }
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
});

// 実行中・待機中のタスクがあるときは、終了してよいか確かめる。
// 終了するときは claude を止めて作業内容をブランチにコミットしてから終わる（次の起動で「再開」できる）
app.on('before-quit', (e) => {
  // 終了の確認中も含めて、ここからはスケジュールを発火させない（キャンセルされたら動かし直す）
  scheduler?.stop();
  if (quitState === 'done' || !agents) {
    terminals?.closeAll();
    agentVerify?.closeAll();
    slack?.stop();
    store?.flush();
    permServer?.close();
    reconnector?.cancel();
    remoteClient?.disconnect();
    sshTunnel?.close();
    remoteHost?.stop();
    stopMobile({ keepEnabled: true });
    clearApiDiscovery(app.getPath('userData'));
    apiServer?.stop();
    headlessLib.clearLockInfo(app.getPath('userData'));
    if (HEADLESS) headlessLib.log('終了しました');
    return;
  }
  e.preventDefault();
  if (quitState !== 'idle') return;
  const { running, queued } = agents.activeCount();
  const finish = async () => {
    quitState = 'stopping';
    try {
      await agents.shutdown();
    } catch {
      /* 終了は続ける */
    }
    try {
      reconnector?.cancel();
      remoteClient?.disconnect();
      sshTunnel?.close();
      await remoteHost?.stop();
      await stopMobile({ keepEnabled: true });
      clearApiDiscovery(app.getPath('userData'));
      await apiServer?.stop();
    } catch {
      /* */
    }
    quitState = 'done';
    app.quit();
  };
  // 常駐モードは聞く相手がいないので、そのまま止める（実行中のタスクはブランチにコミットし、次の起動で再開できる）
  if ((!running && !queued) || quittingForUpdate || HEADLESS) {
    if (HEADLESS && (running || queued)) headlessLib.log(`実行中 ${running} 件・待機中 ${queued} 件のタスクを中断して終了します（変更はタスクのブランチにコミットします）`);
    return finish();
  }
  quitState = 'confirming';
  const opts = {
    type: 'warning',
    buttons: [tr('中断して終了'), tr('キャンセル')],
    defaultId: 1,
    cancelId: 1,
    title: tr('実行中のタスクがあります'),
    message: running && queued ? tr('実行中 {running} 件・待機中 {queued} 件のタスクがあります。終了しますか？', { running, queued }) : running ? tr('実行中 {running} 件のタスクがあります。終了しますか？', { running }) : tr('待機中 {queued} 件のタスクがあります。終了しますか？', { queued }),
    detail: tr('終了すると、実行中のタスクは中断されます（それまでの変更はタスクのブランチにコミットします）。\n次にアプリを起動したとき、ボード上部の「すべて再開」やタスクの「再開」で、中断したところから続けられます。'),
  };
  const ask = win && !win.isDestroyed() ? dialog.showMessageBox(win, opts) : dialog.showMessageBox(opts);
  ask.then(
    ({ response }) => {
      if (response === 0) return finish();
      quitState = 'idle';
      scheduler?.start();
      if (!win || win.isDestroyed()) createWindow();
    },
    () => finish(),
  );
});
