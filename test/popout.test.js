// タスクの詳細を別のウィンドウで開く: renderer/popout.js（画面と本体で共通）と src/popout-windows.js（ウィンドウの管理）
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const I18n = require('../renderer/i18n');
require('../renderer/locales/popout');
const Popout = require('../renderer/popout');
const { PopoutWindows, popoutBounds, withPopoutCards } = require('../src/popout-windows');
const { isLocalChannel } = require('../src/remote');

const root = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

test.afterEach(() => I18n.setLanguage('ja'));

test('URL のクエリ: タスクの ID を入れて読み戻せる。おかしな ID は別ウィンドウにしない', () => {
  const q = Popout.popoutQuery('c_abc123');
  assert.deepStrictEqual(q, { popout: 'c_abc123' });
  assert.strictEqual(Popout.parsePopout(`?${new URLSearchParams(q)}`), 'c_abc123');
  assert.strictEqual(Popout.parsePopout(''), null);
  assert.strictEqual(Popout.parsePopout('?other=1'), null);
  assert.strictEqual(Popout.parsePopout('?popout='), null);
  assert.strictEqual(Popout.parsePopout('?popout=a%2Fb'), null);
  assert.throws(() => Popout.popoutQuery(''));
  assert.throws(() => Popout.popoutQuery('a b'));
});

test('popoutBounds: 画面が2つなら、メインのウィンドウが無い方の画面いっぱいに置く', () => {
  const left = { workArea: { x: 0, y: 25, width: 1440, height: 875 } };
  const right = { workArea: { x: 1440, y: 0, width: 2560, height: 1415 } };
  const mainOnLeft = { x: 100, y: 100, width: 1200, height: 700 };
  assert.deepStrictEqual(popoutBounds({ displays: [left, right], mainBounds: mainOnLeft }), { x: 1440, y: 0, width: 2560, height: 1415 });
  // メインが右の画面にあれば、左の画面に置く
  const mainOnRight = { x: 2000, y: 200, width: 1200, height: 800 };
  assert.deepStrictEqual(popoutBounds({ displays: [left, right], mainBounds: mainOnRight }), { x: 0, y: 25, width: 1440, height: 875 });
  // 2つ目のウィンドウは少しずらす
  const second = popoutBounds({ displays: [left, right], mainBounds: mainOnLeft, index: 1 });
  assert.strictEqual(second.x, 1440 + 32);
  assert.strictEqual(second.y, 32);
});

test('popoutBounds: 画面が1つなら、メインのウィンドウから少しずらして、画面に収める', () => {
  const only = { workArea: { x: 0, y: 25, width: 1440, height: 875 } };
  const b = popoutBounds({ displays: [only], mainBounds: { x: 0, y: 25, width: 1440, height: 875 } });
  assert.ok(b.x >= 0 && b.y >= 25, JSON.stringify(b));
  assert.ok(b.x + b.width <= 1440 && b.y + b.height <= 900, JSON.stringify(b));
  assert.ok(b.width >= 720 && b.height >= 520, JSON.stringify(b));
  // 画面が分からなければ、決まった大きさで真ん中に
  assert.deepStrictEqual(popoutBounds({ displays: [] }), { width: 1200, height: 860, center: true });
});

// BrowserWindow の代わり
let nextId = 1;
function fakeWin() {
  const w = new EventEmitter();
  w.webContents = { id: nextId++ };
  w.destroyed = false;
  w.focused = 0;
  w.isDestroyed = () => w.destroyed;
  w.isMinimized = () => false;
  w.restore = () => {};
  w.show = () => {};
  w.focus = () => (w.focused += 1);
  w.close = () => {
    if (w.destroyed) return;
    w.destroyed = true;
    w.emit('closed');
  };
  return w;
}

function manager() {
  const made = [];
  const changes = [];
  const m = new PopoutWindows({
    create: (cardId, bounds) => {
      const w = fakeWin();
      made.push({ w, cardId, bounds });
      return w;
    },
    bounds: () => ({ displays: [{ workArea: { x: 0, y: 0, width: 1000, height: 800 } }] }),
    onChange: (ids) => changes.push(ids),
  });
  return { m, made, changes };
}

test('PopoutWindows: 同じタスクをもう一度開くと、新しく作らずに前に出す', () => {
  const { m, made, changes } = manager();
  assert.deepStrictEqual(m.open('a'), { opened: true, focused: false });
  assert.deepStrictEqual(m.open('a'), { opened: false, focused: true });
  assert.strictEqual(made.length, 1);
  assert.strictEqual(made[0].w.focused, 1);
  assert.deepStrictEqual(m.open('b'), { opened: true, focused: false });
  assert.deepStrictEqual(m.cardIds(), ['a', 'b']);
  assert.deepStrictEqual(changes.at(-1), ['a', 'b']);
  assert.strictEqual(m.windows().length, 2);
  assert.ok(m.has(made[0].w.webContents));
  assert.ok(!m.has({ id: 9999 }));
  assert.throws(() => m.open(''));
});

test('PopoutWindows: ウィンドウを閉じると一覧から外れ、中で別のタスクを開くと出しているタスクが替わる', () => {
  const { m, made, changes } = manager();
  m.open('a');
  m.open('b');
  made[0].w.close(); // ✕ やOSの閉じるボタン
  assert.deepStrictEqual(m.cardIds(), ['b']);
  assert.deepStrictEqual(changes.at(-1), ['b']);
  assert.strictEqual(m.setCard(made[1].w.webContents, 'b2'), true);
  assert.deepStrictEqual(m.cardIds(), ['b2']);
  assert.strictEqual(m.setCard(made[1].w.webContents, 'b2'), false); // 同じなら知らせない
  assert.strictEqual(m.setCard({ id: 9999 }, 'x'), false);
  // メインに戻す: 閉じて、出していたタスクの ID を返す
  assert.strictEqual(m.close(made[1].w.webContents), 'b2');
  assert.deepStrictEqual(m.cardIds(), []);
  assert.strictEqual(m.close(made[1].w.webContents), null);
  // 閉じたあとはもう一度開ける
  m.open('a');
  assert.strictEqual(made.length, 3);
});

test('PopoutWindows: closeAll ですべて閉じる', () => {
  const { m, made } = manager();
  m.open('a');
  m.open('b');
  m.closeAll();
  assert.ok(made.every((x) => x.w.destroyed));
  assert.deepStrictEqual(m.cardIds(), []);
});

test('ほかのリポジトリのタスク: 本体は popoutCards に入れ、別ウィンドウの画面だけが cards に足す', () => {
  const board = { cards: [{ id: 'a', title: 'A' }] };
  let asked = null;
  const cardsOf = (ids) => {
    asked = ids;
    return ids.map((id) => ({ id, title: id.toUpperCase() }));
  };
  // 今のボードにあるものは足さない
  assert.strictEqual(withPopoutCards(board, ['a'], cardsOf), board);
  assert.strictEqual(withPopoutCards(board, [], cardsOf), board);
  const out = withPopoutCards(board, ['a', 'x'], cardsOf);
  assert.deepStrictEqual(asked, ['x']);
  assert.deepStrictEqual(out.cards, board.cards, 'メインのボードの列には混ぜない');
  assert.deepStrictEqual(out.popoutCards, [{ id: 'x', title: 'X' }]);
  // 破棄して無くなったタスクは足さない（別ウィンドウはカードが無いので閉じる）
  assert.strictEqual(withPopoutCards(board, ['gone'], () => []), board);
  const merged = Popout.mergePopoutCards(out);
  assert.deepStrictEqual(merged.cards.map((c) => c.id), ['a', 'x']);
  assert.strictEqual(Popout.mergePopoutCards(board), board);
});

test('ボタン・印・題名の言葉は5つの言語で出る', () => {
  const icon = (n) => `<i>${n}</i>`;
  for (const lang of ['ja', 'en', 'es', 'fr', 'zh']) {
    I18n.setLanguage(lang);
    for (const html of [Popout.titleButtonHtml(false, icon), Popout.titleButtonHtml(true, icon), Popout.cardMarkHtml(icon)]) {
      assert.doesNotMatch(html, lang === 'ja' ? /^$/ : /[぀-ヿ]/, `${lang}: ${html}`);
    }
    assert.ok(Popout.closeTitle(true));
  }
  I18n.setLanguage('ja');
  assert.match(Popout.titleButtonHtml(false, icon), /id="popoutDetail"[^>]*><i>popout<\/i>/);
  assert.match(Popout.titleButtonHtml(true, icon), /<i>popin<\/i>/);
  assert.strictEqual(Popout.windowTitle({ title: '直す' }), '直す — Worktree Kanban');
  const src = read('renderer/popout.js');
  const keys = [...src.matchAll(/\btr\('([^']+)'\)/g)].map((m) => m[1]);
  assert.ok(keys.length >= 6);
  for (const key of keys) for (const lang of ['en', 'es', 'fr', 'zh']) assert.ok(I18n.has(key, lang), `${lang}: ${key}`);
});

test('つなぎ: 本体・preload・画面が別ウィンドウを扱う', () => {
  const main = read('main.js');
  // ボード・ログなどは別ウィンドウにも送り、カードを開く知らせはメインだけに送る
  assert.match(main, /function send\(channel, payload\) \{\s*sendMain\(channel, payload\);[\s\S]*?popouts\.windows\(\)/);
  assert.match(main, /ipcMain\.handle\('popout:open'/);
  assert.match(main, /ipcMain\.handle\(\s*'popout:close'/);
  // 別ウィンドウも、内蔵ブラウザの <webview> を同じように縛る
  assert.match(main, /const popouts = new PopoutLib\.PopoutWindows\(\{[\s\S]*?guardAppContents\(w\.webContents\)/);
  // Windows・Linux でメインのウィンドウを閉じたら、別ウィンドウも閉じる（アプリが終わる）
  assert.match(main, /popouts\.closeAll\(\)/);
  // 遠隔操作中も、このマシンのウィンドウで開く
  assert.strictEqual(isLocalChannel('popout:open'), true);
  const preload = read('preload.js');
  for (const name of ['openPopout', 'popouts', 'setPopoutCard', 'closePopout', 'onPopouts', 'onPopoutBack']) assert.ok(preload.includes(`${name}:`), name);
  // メインに戻すときは、タスクのリポジトリも渡す（ほかのタブのタスクなら、画面がタブを切り替えて開く）
  assert.match(main, /sendMain\('popout:back', \{ id, repoPath: c \? c\.repoPath : '' \}\)/);
  const html = read('renderer/index.html');
  assert.ok(html.indexOf('locales/popout.js') < html.indexOf('popout.js"></script>\n    <script src="renderer.js'));
  assert.ok(html.indexOf('"popout.js"') < html.indexOf('"renderer.js"'));
  const r = read('renderer/renderer.js');
  assert.match(r, /const POPOUT_ID = Popout\.parsePopout\(location\.search\);/);
  // 別ウィンドウではボードを描かず、お祝いの演出も出さない
  assert.match(r, /if \(POPOUT_ID\) return; \/\/ 別ウィンドウにはボードを出さない/);
  assert.match(r, /if \(POPOUT_ID\) milestoneFx\.push = playFx\.push = \(\) => \{\};/);
  // 起動したら、そのタスクの詳細だけを開く
  assert.match(r, /if \(POPOUT_ID\) \{\s*if \(card\(POPOUT_ID\)\) select\(POPOUT_ID\);/);
  const css = read('renderer/styles.css');
  assert.match(css, /body\.popout \.topbar/);
});
