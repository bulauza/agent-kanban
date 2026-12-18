// タスクの詳細を、別のウィンドウに切り出す（2画面目で差分・ブラウザ・チャットを大きく見ながら、1画面目でボードを見る）
// ウィンドウは1タスクに1つ。同じタスクをもう一度開こうとしたら、開いているウィンドウを前に出す。
// Electron に頼らない部分（置く場所・URL の作り方・どのタスクを出しているか）はここで決め、テストで確かめる

const { popoutQuery, parsePopout, mergePopoutCards, validId, POPOUT_PARAM } = require('../renderer/popout');
const DEFAULT_SIZE = { width: 1200, height: 860 };
const MIN_SIZE = { width: 720, height: 520 };
const CASCADE = 32; // 画面が1つのとき、メインのウィンドウ・前に開いたウィンドウから少しずつずらす

const center = (b) => ({ x: b.x + b.width / 2, y: b.y + b.height / 2 });
const contains = (b, p) => p.x >= b.x && p.x < b.x + b.width && p.y >= b.y && p.y < b.y + b.height;

// 別ウィンドウを置く場所。
// 画面が2つ以上あるときは、メインのウィンドウが無い画面（いちばん広いもの）の作業領域いっぱいに置く。
// 1つしかないときは、メインのウィンドウから少しずらして、画面に収まる大きさで置く（index: 開いている別ウィンドウの数）
function popoutBounds({ displays = [], mainBounds = null, index = 0 } = {}) {
  const areas = displays.map((d) => d && (d.workArea || d.bounds)).filter((a) => a && a.width > 0 && a.height > 0);
  if (!areas.length) return { ...DEFAULT_SIZE, center: true };
  const mainCenter = mainBounds ? center(mainBounds) : null;
  const mainArea = (mainCenter && areas.find((a) => contains(a, mainCenter))) || areas[0];
  const others = areas.filter((a) => a !== mainArea).sort((a, b) => b.width * b.height - a.width * a.height);
  if (others.length) {
    const a = others[0];
    // 2つ目以降の別ウィンドウは、同じ画面に少しずつずらして重ねる（下のウィンドウのタイトルが見えるように）
    const off = Math.min(index, 6) * CASCADE;
    return { x: a.x + off, y: a.y + off, width: Math.max(MIN_SIZE.width, a.width - off), height: Math.max(MIN_SIZE.height, a.height - off) };
  }
  const a = mainArea;
  const width = Math.max(Math.min(MIN_SIZE.width, a.width), Math.min(DEFAULT_SIZE.width, a.width - CASCADE * 2));
  const height = Math.max(Math.min(MIN_SIZE.height, a.height), Math.min(DEFAULT_SIZE.height, a.height - CASCADE * 2));
  const base = mainBounds || { x: a.x, y: a.y };
  const off = (Math.min(index, 6) + 1) * CASCADE;
  // 画面からはみ出すときは、収まるところまで戻す
  const x = Math.max(a.x, Math.min(base.x + off, a.x + a.width - width));
  const y = Math.max(a.y, Math.min(base.y + off, a.y + a.height - height));
  return { x: Math.round(x), y: Math.round(y), width: Math.round(width), height: Math.round(height) };
}

// 開いている別ウィンドウの一覧。create(cardId, bounds) が BrowserWindow（に似たもの）を返す
class PopoutWindows {
  constructor({ create, bounds = () => ({}), onChange = () => {} }) {
    this.create = create;
    this.bounds = bounds;
    this.onChange = onChange;
    this.items = new Map(); // webContents の id → { win, cardId }
  }

  alive(item) {
    return item && item.win && !item.win.isDestroyed();
  }

  list() {
    return [...this.items.values()].filter((x) => this.alive(x));
  }

  // 別ウィンドウで出しているタスクの ID（重なりなし）
  cardIds() {
    return [...new Set(this.list().map((x) => x.cardId))];
  }

  windows() {
    return this.list().map((x) => x.win);
  }

  byCard(cardId) {
    return this.list().find((x) => x.cardId === cardId) || null;
  }

  has(contents) {
    return !!contents && this.items.has(contents.id);
  }

  focus(win) {
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
  }

  // タスクを別のウィンドウで開く。もう開いていれば前に出すだけ
  open(cardId) {
    if (!validId(cardId)) throw new Error('bad card id');
    const found = this.byCard(cardId);
    if (found) {
      this.focus(found.win);
      return { opened: false, focused: true };
    }
    const win = this.create(cardId, popoutBounds({ ...this.bounds(), index: this.list().length }));
    const id = win.webContents.id;
    this.items.set(id, { win, cardId });
    win.on('closed', () => {
      this.items.delete(id);
      this.onChange(this.cardIds());
    });
    this.onChange(this.cardIds());
    return { opened: true, focused: false };
  }

  // 別ウィンドウの中で、ほかのタスク（サブタスクなど）を開いた
  setCard(contents, cardId) {
    const item = contents && this.items.get(contents.id);
    if (!item || !validId(cardId) || item.cardId === cardId) return false;
    item.cardId = cardId;
    this.onChange(this.cardIds());
    return true;
  }

  // 別ウィンドウを閉じる（メインのウィンドウに戻すとき）
  close(contents) {
    const item = contents && this.items.get(contents.id);
    if (!this.alive(item)) return null;
    const cardId = item.cardId;
    this.items.delete(contents.id);
    item.win.close();
    this.onChange(this.cardIds());
    return cardId;
  }

  closeAll() {
    for (const x of this.list()) x.win.close();
    this.items.clear();
  }
}

// 画面に送るボードに、別ウィンドウで出しているのに今のボードに無いタスク（ほかのリポジトリのタブのもの）を足す。
// メインのボードの列には混ぜないよう、cards ではなく popoutCards に入れる（別ウィンドウの画面が cards に足す）
function withPopoutCards(board, ids, cardsOf) {
  if (!board || !Array.isArray(board.cards) || !ids || !ids.length) return board;
  const have = new Set(board.cards.map((c) => c.id));
  const missing = ids.filter((id) => !have.has(id));
  if (!missing.length) return board;
  const extra = cardsOf(missing) || [];
  return extra.length ? { ...board, popoutCards: extra } : board;
}

module.exports = { POPOUT_PARAM, popoutQuery, parsePopout, popoutBounds, PopoutWindows, withPopoutCards, mergePopoutCards };
