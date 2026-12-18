'use strict';
// メニューバー（Windows ではタスクトレイ）に常駐するアイコンと、承認・質問にその場で答える小窓（本体のプロセス側）。
// 数え方・位置・アイコンの絵は src/tray-model.js、小窓の画面は renderer/tray.html・renderer/tray-view.js。
//
// 小窓は開くたびに作り、閉じたら（ほかをクリックしたら）壊す。隠したまま残すと、Windows・Linux で
// メインのウィンドウを閉じてもアプリが終わらなくなる（window-all-closed が来ない）ため。
const path = require('path');
const Model = require('./tray-model');
const Inbox = require('./inbox');
const { tr } = require('../renderer/i18n.js');

const POPUP = { width: 380, height: 540 };

class TrayController {
  /**
   * @param {object} o
   * @param {object} o.electron { Tray, Menu, BrowserWindow, nativeImage, screen }
   * @param {() => object[]} o.getCards 全部のリポジトリのカード
   * @param {(cardId?: string) => void} o.openMain メインのウィンドウを出す（cardId があればそのタスクを開く）
   * @param {() => void} o.quit アプリを終える
   * @param {string} [o.platform]
   */
  constructor(o) {
    this.e = o.electron;
    this.getCards = o.getCards;
    this.openMain = o.openMain;
    this.quit = o.quit;
    this.platform = o.platform || process.platform;
    this.tray = null;
    this.popup = null;
    this.popupClosedAt = 0;
    this.last = null; // 前に出した数（アイコンを替えるかどうか）
    this.images = new Map();
  }

  get enabled() {
    return !!this.tray;
  }

  setEnabled(on) {
    if (on && !this.tray) this.create();
    else if (!on && this.tray) this.destroy();
  }

  image(dot) {
    const mac = this.platform === 'darwin';
    const key = mac ? 'mac' : dot ? 'dot' : 'plain';
    if (!this.images.has(key)) {
      const size = 32;
      const img = this.e.nativeImage.createFromBitmap(Model.drawIcon(size, { template: mac, dot: !mac && dot }), { width: size, height: size, scaleFactor: 2 });
      if (mac) img.setTemplateImage(true);
      this.images.set(key, img);
    }
    return this.images.get(key);
  }

  create() {
    const { Tray } = this.e;
    this.tray = new Tray(this.image(false));
    this.last = null;
    this.tray.on('click', () => this.togglePopup());
    // Mac の右クリック・Windows の右クリックでメニュー（Linux はクリックでもメニューしか出せないことが多い）
    this.tray.on('right-click', () => this.tray && this.tray.popUpContextMenu(this.menu()));
    if (this.platform === 'linux') this.tray.setContextMenu(this.menu());
    this.update();
  }

  menu() {
    const items = [
      { label: tr('承認と質問を開く'), click: () => this.showPopup() },
      { label: tr('Worktree Kanban を開く'), click: () => this.openMain() },
      { type: 'separator' },
      { label: tr('Worktree Kanban を終了'), click: () => this.quit() },
    ];
    return this.e.Menu.buildFromTemplate(items);
  }

  destroy() {
    this.closePopup();
    if (this.tray) this.tray.destroy();
    this.tray = null;
    this.last = null;
  }

  /** ボードが変わったときに呼ぶ。数・アイコン・小窓の中身を新しくする */
  update() {
    if (!this.tray) return;
    const cards = this.getCards();
    const n = Model.counts(cards);
    const sig = `${n.running}/${n.waiting}`;
    if (sig !== (this.last && this.last.sig)) {
      if (this.platform === 'darwin') this.tray.setTitle(Model.title(n));
      else if (!this.last || !!this.last.waiting !== !!n.waiting) this.tray.setImage(this.image(n.waiting > 0));
      this.tray.setToolTip(Model.tooltip(n));
      this.last = { sig, ...n };
    }
    this.pushState(cards);
  }

  /** 小窓に送る中身 */
  state(cards = this.getCards()) {
    return { counts: Model.counts(cards), items: Model.popupItems(Inbox.collect(cards)) };
  }

  pushState(cards) {
    if (this.popup && !this.popup.isDestroyed()) this.popup.webContents.send('tray:changed', this.state(cards));
  }

  togglePopup() {
    if (this.popup && !this.popup.isDestroyed()) return this.closePopup();
    // アイコンを押すと、先に小窓のフォーカスが外れて閉じる。その直後のクリックでは開き直さない
    if (Date.now() - this.popupClosedAt < 300) return;
    this.showPopup();
  }

  showPopup() {
    if (!this.tray) return;
    if (this.popup && !this.popup.isDestroyed()) {
      this.popup.show();
      this.popup.focus();
      return;
    }
    const { BrowserWindow, screen } = this.e;
    const trayBounds = this.tray.getBounds ? this.tray.getBounds() : null;
    const cursor = screen.getCursorScreenPoint();
    const known = trayBounds && trayBounds.width > 0;
    const display = known ? screen.getDisplayMatching(trayBounds) : screen.getDisplayNearestPoint(cursor);
    const b = Model.popupBounds(trayBounds, POPUP, display.workArea, cursor);
    const w = new BrowserWindow({
      ...b,
      show: false,
      frame: false,
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      title: 'Worktree Kanban',
      // Mac はメニューバーのほかの小窓と同じすりガラス。ほかの OS は色で塗る（透かすと後ろが読みにくい）
      ...(this.platform === 'darwin' ? { vibrancy: 'popover', visualEffectState: 'active', backgroundColor: '#00000000', roundedCorners: true } : { backgroundColor: '#0d1022' }),
      webPreferences: {
        preload: path.join(__dirname, '..', 'preload-tray.js'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    });
    this.popup = w;
    const page = require('url').pathToFileURL(path.join(__dirname, '..', 'renderer', 'tray.html')).href;
    w.webContents.on('will-navigate', (e, url) => {
      if (url !== page) e.preventDefault();
    });
    w.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    w.once('ready-to-show', () => {
      if (w.isDestroyed()) return;
      w.show();
      w.focus();
    });
    w.on('blur', () => this.closePopup());
    w.on('closed', () => {
      if (this.popup === w) this.popup = null;
      this.popupClosedAt = Date.now();
    });
    w.loadFile(path.join(__dirname, '..', 'renderer', 'tray.html'));
  }

  closePopup() {
    const w = this.popup;
    this.popup = null;
    if (w && !w.isDestroyed()) {
      this.popupClosedAt = Date.now();
      w.close();
    }
  }

  /** 小窓の webContents かどうか（tray: の IPC をほかの画面から使わせない） */
  isPopup(webContents) {
    return !!(this.popup && !this.popup.isDestroyed() && this.popup.webContents === webContents);
  }
}

module.exports = { TrayController, POPUP };
