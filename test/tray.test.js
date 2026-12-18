// メニューバー（タスクトレイ）に常駐する小窓: 数え方・小窓の項目・回答の作り方・位置・アイコン・トレイの出し入れ・言葉
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');
const Model = require('../src/tray-model');
const { TrayController } = require('../src/tray');
const I18n = require('../renderer/i18n.js');

test.afterEach(() => I18n.setLanguage('ja'));

const q = (question, options = [], extra = {}) => ({ question, header: '', options: options.map((label) => ({ label, description: '' })), multiSelect: false, ...extra });

function sampleCards() {
  return [
    { id: 'a', title: 'A', repoPath: '/x/repo1', status: 'running', agent: 'claude', permissions: [{ id: 'p1', toolName: 'Bash', summary: 'npm test', at: 30 }] },
    { id: 'b', title: 'B', repoPath: 'C:\\work\\repo2', status: 'running', agent: 'codex', questions: [{ id: 'q1', questions: [q('どれ？', ['甲', '乙'])], at: 10 }] },
    { id: 'c', title: 'C', repoPath: '/x/repo1', status: 'review', specState: 'pending', specQuestions: [q('仕様？')], finishedAt: 20 },
    { id: 'd', title: 'D', repoPath: '/x/repo3', status: 'queued' },
    { id: 'e', title: 'E', repoPath: '/x/repo3', status: 'done' },
  ];
}

test('counts: 走っている数は実行中だけ、自分待ちは受信箱と同じ数え方（全部のリポジトリの承認・質問・仕様の確認）', () => {
  assert.deepStrictEqual(Model.counts(sampleCards()), { running: 2, waiting: 3 });
  assert.deepStrictEqual(Model.counts([]), { running: 0, waiting: 0 });
  assert.deepStrictEqual(Model.counts(null), { running: 0, waiting: 0 });
  // 仕様の確認は、レビュー待ち・エラーのときだけ数える（受信箱と同じ）
  const running = { id: 'x', status: 'running', specState: 'pending', specQuestions: [q('?')] };
  assert.strictEqual(Model.counts([running]).waiting, 0);
});

test('title: Mac のメニューバーの文字。0 のものは出さず、どちらも 0 なら空', () => {
  assert.strictEqual(Model.title({ running: 2, waiting: 3 }), '▶2 ●3');
  assert.strictEqual(Model.title({ running: 0, waiting: 1 }), '●1');
  assert.strictEqual(Model.title({ running: 4, waiting: 0 }), '▶4');
  assert.strictEqual(Model.title({ running: 0, waiting: 0 }), '');
});

test('tooltip: 数を言葉で出す（Windows・Linux はここで見る）。言語に合わせる', () => {
  assert.strictEqual(Model.tooltip({ running: 2, waiting: 3 }), 'Worktree Kanban — 実行中 2 件・自分待ち 3 件');
  I18n.setLanguage('en');
  assert.strictEqual(Model.tooltip({ running: 2, waiting: 3 }), 'Worktree Kanban — 2 running · 3 waiting on you');
});

test('popupItems: 古い順に並べ、タスク・リポジトリの名前と、答えるのに要るものだけを持つ', () => {
  const Inbox = require('../src/inbox');
  const items = Model.popupItems(Inbox.collect(sampleCards()));
  assert.deepStrictEqual(
    items.map((x) => [x.kind, x.cardId, x.repo]),
    [
      ['question', 'b', 'repo2'],
      ['spec', 'c', 'repo1'],
      ['permission', 'a', 'repo1'],
    ],
  );
  assert.deepStrictEqual(items[2], { key: 'p:p1', kind: 'permission', cardId: 'a', title: 'A', repo: 'repo1', repoPath: '/x/repo1', agent: 'claude', reqId: 'p1', toolName: 'Bash', summary: 'npm test' });
  assert.strictEqual(items[0].reqId, 'q1');
  assert.deepStrictEqual(items[0].questions[0].options.map((o) => o.label), ['甲', '乙']);
  assert.strictEqual(items[1].reqId, undefined);
  assert.deepStrictEqual(Model.popupItems(null), []);
  // 壊れた項目は落とす
  assert.deepStrictEqual(Model.popupItems([{ key: 'p:z', kind: 'permission' }]), []);
});

test('answersFrom: デスクトップの回答フォームと同じ決まり（その他・自由入力・複数選択は「, 」でつなぐ）', () => {
  const qs = [q('一つ', ['甲', '乙']), q('複数', ['A', 'B'], { multiSelect: true }), q('自由'), q('その他', ['甲'])];
  const a = Model.answersFrom(qs, [{ selected: ['乙'] }, { selected: ['A', 'B'], other: 'C' }, { other: ' 書いた ' }, { selected: ['__other__'], other: '別の' }]);
  assert.deepStrictEqual(a, { 一つ: '乙', 複数: 'A, B, C', 自由: '書いた', その他: '別の' });
  // 選んだうえで「その他」の欄に書いても、1つだけ選ぶ質問では選んだほうを使う
  assert.deepStrictEqual(Model.answersFrom([q('一つ', ['甲'])], [{ selected: ['甲'], other: 'x' }]), { 一つ: '甲' });
  assert.strictEqual(Model.missingAnswer(qs, a), null);
  assert.strictEqual(Model.missingAnswer(qs, { ...a, 自由: ' ' }).question, '自由');
});

test('popupBounds: アイコンの真下（下にトレイがあれば真上）に置き、画面からはみ出さない', () => {
  const size = { width: 360, height: 480 };
  // Mac: 上のメニューバー
  assert.deepStrictEqual(Model.popupBounds({ x: 1000, y: 0, width: 24, height: 24 }, size, { x: 0, y: 25, width: 1440, height: 875 }), { x: 832, y: 28, width: 360, height: 480 });
  // 右端のアイコンは、画面の中に寄せる
  assert.strictEqual(Model.popupBounds({ x: 1420, y: 0, width: 24, height: 24 }, size, { x: 0, y: 25, width: 1440, height: 875 }).x, 1080);
  // Windows: 下のタスクバー
  assert.deepStrictEqual(Model.popupBounds({ x: 1700, y: 1040, width: 24, height: 40 }, size, { x: 0, y: 0, width: 1920, height: 1040 }), { x: 1532, y: 556, width: 360, height: 480 });
  // アイコンの位置が分からない（Linux など）ときは、マウスの位置に合わせる
  assert.deepStrictEqual(Model.popupBounds({ x: 0, y: 0, width: 0, height: 0 }, size, { x: 0, y: 0, width: 1920, height: 1080 }, { x: 1900, y: 10 }), { x: 1560, y: 14, width: 360, height: 480 });
  assert.deepStrictEqual(Model.popupBounds(null, size, { x: 0, y: 0, width: 1920, height: 1080 }, { x: 100, y: 1070 }), { x: 0, y: 586, width: 360, height: 480 });
});

test('drawIcon: Mac 用は黒だけ（テンプレート）。印を付けると右上に赤い丸が入る', () => {
  const px = (buf, size, x, y) => {
    const i = (y * size + x) * 4;
    return [buf[i + 2], buf[i + 1], buf[i], buf[i + 3]]; // R,G,B,A
  };
  const mac = Model.drawIcon(32, { template: true });
  assert.strictEqual(mac.length, 32 * 32 * 4);
  assert.deepStrictEqual(px(mac, 32, 5, 20), [0, 0, 0, 255]); // 1列目
  assert.deepStrictEqual(px(mac, 32, 0, 0), [0, 0, 0, 0]); // 透明
  for (let i = 0; i < mac.length; i += 4) assert.ok(mac[i + 3] === 0 || (mac[i] === 0 && mac[i + 1] === 0 && mac[i + 2] === 0));
  const plain = Model.drawIcon(32, {});
  const dot = Model.drawIcon(32, { dot: true });
  assert.deepStrictEqual(px(plain, 32, 25, 7), [79, 124, 255, 255]);
  assert.deepStrictEqual(px(dot, 32, 25, 7), [255, 77, 79, 255]);
  assert.deepStrictEqual(px(dot, 32, 5, 20), [79, 124, 255, 255]); // 印から離れた所は同じ
});

// ---- トレイの出し入れ（Electron の代わりの偽物で確かめる） ----
function fakeElectron() {
  const log = [];
  class Tray {
    constructor(img) {
      this.img = img;
      this.handlers = {};
      this.destroyed = false;
      log.push(['new', img.key]);
    }
    on(ev, fn) {
      this.handlers[ev] = fn;
    }
    setTitle(t) {
      log.push(['title', t]);
    }
    setToolTip(t) {
      log.push(['tooltip', t]);
    }
    setImage(img) {
      log.push(['image', img.key]);
    }
    setContextMenu() {}
    popUpContextMenu() {}
    getBounds() {
      return { x: 0, y: 0, width: 0, height: 0 };
    }
    destroy() {
      this.destroyed = true;
      log.push(['destroy']);
    }
  }
  let n = 0;
  const nativeImage = {
    createFromBitmap: (buf, o) => ({ key: `img${++n}`, buf, o, setTemplateImage(v) { this.template = v; } }),
  };
  return { log, electron: { Tray, Menu: { buildFromTemplate: (t) => t }, BrowserWindow: class {}, nativeImage, screen: {} } };
}

test('TrayController (Mac): 出すと数を文字で出し、変わったときだけ書き直す。オフにすると消す', () => {
  const { log, electron } = fakeElectron();
  let cards = sampleCards();
  const t = new TrayController({ electron, getCards: () => cards, openMain() {}, quit() {}, platform: 'darwin' });
  assert.strictEqual(t.enabled, false);
  t.setEnabled(true);
  assert.strictEqual(t.enabled, true);
  assert.ok(log.some((x) => x[0] === 'title' && x[1] === '▶2 ●3'));
  assert.ok(t.tray.img.template, 'Mac はテンプレート画像');
  const before = log.length;
  t.update();
  assert.strictEqual(log.length, before, '数が同じなら書き直さない');
  cards = cards.filter((c) => c.id !== 'a');
  t.update();
  assert.deepStrictEqual(log.slice(before).find((x) => x[0] === 'title'), ['title', '▶1 ●2']);
  t.setEnabled(true); // 2回目は何もしない
  assert.strictEqual(log.filter((x) => x[0] === 'new').length, 1);
  t.setEnabled(false);
  assert.strictEqual(t.enabled, false);
  assert.deepStrictEqual(log[log.length - 1], ['destroy']);
  t.update(); // 消したあとは何もしない
});

test('TrayController (Windows・Linux): 自分待ちがあるときは印付きのアイコンにし、数はツールチップに出す', () => {
  const { log, electron } = fakeElectron();
  let cards = [{ id: 'a', status: 'running' }];
  const t = new TrayController({ electron, getCards: () => cards, openMain() {}, quit() {}, platform: 'win32' });
  t.setEnabled(true);
  assert.ok(!log.some((x) => x[0] === 'title'));
  assert.ok(log.some((x) => x[0] === 'tooltip' && x[1].includes('実行中 1 件・自分待ち 0 件')));
  const images = () => log.filter((x) => x[0] === 'image').map((x) => x[1]);
  const plain = images()[0];
  cards = sampleCards();
  t.update();
  const marked = images()[images().length - 1];
  assert.notStrictEqual(marked, plain);
  cards = [];
  t.update();
  assert.strictEqual(images()[images().length - 1], plain, '印の無いアイコンに戻す');
});

test('TrayController: 小窓の中身と、小窓の webContents だけを受け付ける', () => {
  const { electron } = fakeElectron();
  const t = new TrayController({ electron, getCards: sampleCards, openMain() {}, quit() {}, platform: 'darwin' });
  t.setEnabled(true);
  const st = t.state();
  assert.deepStrictEqual(st.counts, { running: 2, waiting: 3 });
  assert.strictEqual(st.items.length, 3);
  const wc = {};
  assert.strictEqual(t.isPopup(wc), false);
  t.popup = { isDestroyed: () => false, webContents: wc, close() {} };
  assert.strictEqual(t.isPopup(wc), true);
  assert.strictEqual(t.isPopup({}), false);
  t.closePopup();
  assert.strictEqual(t.isPopup(wc), false);
});

// ---- 本体とのつなぎ・画面 ----
test('main.js: 常駐モードではトレイを出さない。小窓の操作は小窓からだけ受け、受信箱と同じ処理に渡す', () => {
  const main = read('main.js');
  const body = main.slice(main.indexOf('function setupTray()'), main.indexOf('// ---- 常駐モード（--headless） ----'));
  assert.match(body, /^function setupTray\(\) \{\n {2}if \(HEADLESS\) return;/);
  assert.match(body, /store\.settings\.trayEnabled !== false/);
  assert.match(body, /tray\.isPopup\(e\.sender\)/);
  for (const ch of ['card:permission', 'card:answer', 'card:send']) assert.ok(body.includes(`localHandlers.get('${ch}')`), ch);
  // ボードが変わるたびに数を更新する
  const notify = main.slice(main.indexOf('function notifyBoard()'), main.indexOf('function notifyRemoteOnly()'));
  assert.match(notify, /tray\?\.update\(\)/);
  // ウィンドウを閉じたときの動きは変えない（window-all-closed はそのまま）
  assert.match(main, /app\.on\('window-all-closed', \(\) => \{\n[^\n]*\n {2}if \(HEADLESS\) return;\n {2}if \(process\.platform !== 'darwin'\) app\.quit\(\);\n\}\);/);
  // tray: は遠隔操作中もこのマシンで扱う
  const { isLocalChannel } = require('../src/remote');
  assert.strictEqual(isLocalChannel('tray:setEnabled'), true);
  assert.strictEqual(isLocalChannel('tray:status'), true);
});

test('小窓の画面: スクリプトは外のファイルだけ（CSP）で、使う部品を先に読む。パッケージにプリロードを入れる', () => {
  const html = read('renderer/tray.html');
  assert.match(html, /script-src 'self'/);
  assert.ok(!/<script>(?!<)/.test(html), 'インラインのスクリプトがない');
  const order = [...html.matchAll(/<script src="([^"]+)"/g)].map((m) => m[1]);
  assert.deepStrictEqual(order, ['i18n.js', 'locales/inbox.js', 'locales/tray.js', 'icons.js', '../src/inbox.js', '../src/tray-model.js', '../mobile/assets/board-model.js', 'tray-view.js']);
  const view = read('renderer/tray-view.js');
  assert.ok(!/innerHTML/.test(view), '題名・コマンドを HTML として扱わない');
  const pkg = require('../package.json');
  for (const files of [pkg.build.files, pkg.build.mac.files, pkg.build.win.files, pkg.build.linux.files]) if (files) assert.ok(files.includes('preload-tray.js'));
  const preload = read('preload-tray.js');
  for (const ch of ['tray:state', 'tray:permission', 'tray:answer', 'tray:spec', 'tray:openMain']) assert.ok(preload.includes(`'${ch}'`), ch);
});

test('小窓の画面を読み込むと、数と項目を並べ、答えると受信箱と同じ形で送る', async () => {
  // とても小さな DOM の代わり
  class Node {
    constructor(tag) {
      this.tagName = String(tag).toUpperCase();
      this.children = [];
      this.dataset = {};
      this.textContent = '';
      this.value = '';
      this.checked = false;
      this.classList = { set: new Set(), add: (c) => this.classList.set.add(c), remove: (c) => this.classList.set.delete(c), toggle: (c, on) => (on ? this.classList.set.add(c) : this.classList.set.delete(c)) };
    }
    set className(v) {
      String(v).split(/\s+/).filter(Boolean).forEach((c) => this.classList.add(c));
    }
    append(...ns) {
      this.children.push(...ns);
    }
    prepend(...ns) {
      this.children.unshift(...ns);
    }
    replaceChildren(...ns) {
      this.children = ns;
    }
    all() {
      return [this, ...this.children.flatMap((c) => (c.all ? c.all() : []))];
    }
  }
  const ids = {};
  for (const id of ['trRunning', 'trWaiting', 'trRunStat', 'trWaitStat', 'trRunLabel', 'trWaitLabel', 'trSub', 'trLogo', 'trList', 'trEmpty', 'trEmptyIcon', 'trEmptyTitle', 'trEmptyText', 'trOpenMain', 'trToast']) ids[id] = new Node('div');
  const calls = [];
  let pushState = null;
  const cards = sampleCards();
  const st = new TrayController({ electron: fakeElectron().electron, getCards: () => cards, openMain() {}, quit() {}, platform: 'darwin' }).state();
  const sandbox = {
    document: {
      getElementById: (id) => ids[id],
      createElement: (t) => new Node(t),
      createTextNode: (t) => ({ textContent: t }),
      addEventListener() {},
      documentElement: {},
    },
    api: {
      language: 'ja',
      state: async () => st,
      onState: (cb) => (pushState = cb),
      answerPermission: async (...a) => calls.push(['perm', ...a]),
      answerQuestion: async (...a) => calls.push(['answer', ...a]),
      sendSpec: async (...a) => calls.push(['spec', ...a]),
      openMain: async (...a) => calls.push(['open', ...a]),
      close: async () => {},
    },
    setTimeout,
    clearTimeout,
  };
  sandbox.globalThis = sandbox;
  sandbox.self = sandbox;
  vm.createContext(sandbox);
  for (const f of ['renderer/i18n.js', 'renderer/locales/inbox.js', 'renderer/locales/tray.js', 'renderer/icons.js', 'src/inbox.js', 'src/tray-model.js', 'mobile/assets/board-model.js', 'renderer/tray-view.js']) vm.runInContext(read(f), sandbox, { filename: f });
  await new Promise((r) => setImmediate(r));
  assert.strictEqual(ids.trRunning.textContent, '2');
  assert.strictEqual(ids.trWaiting.textContent, '3');
  assert.strictEqual(ids.trWaitLabel.textContent, '自分待ち');
  assert.ok(ids.trWaitStat.classList.set.has('on'), '自分待ちがあると目立たせる');
  const list = ids.trList.children;
  assert.deepStrictEqual(list.map((n) => n.dataset.key), ['q:q1', 's:c', 'p:p1']);
  const buttons = (n) => n.all().filter((x) => x.tagName === 'BUTTON');
  const byText = (n, t) => buttons(n).find((b) => b.textContent === t);

  // 承認: 許可
  await byText(list[2], '許可').onclick();
  assert.ok(list[2].classList.set.has('leaving'), '縮めて消す');
  await new Promise((r) => setTimeout(r, 260));
  assert.deepStrictEqual(calls.pop(), ['perm', 'a', 'p1', 'allow', '']);
  assert.deepStrictEqual(ids.trList.children.map((n) => n.dataset.key), ['q:q1', 's:c'], '片付けたものは先に消す');

  // 質問: 答えないと送らない。選ぶと card:answer と同じ形で送る
  await byText(list[0], '回答する').onclick();
  assert.strictEqual(calls.length, 0);
  assert.match(ids.trToast.textContent, /「どれ？」にまだ答えていません/);
  const radio = list[0].all().find((x) => x.tagName === 'INPUT' && x.value === '乙');
  radio.checked = true;
  await byText(list[0], '回答する').onclick();
  assert.strictEqual(JSON.stringify(calls.pop()), JSON.stringify(['answer', 'b', 'q1', { 'どれ？': '乙' }])); // 小窓の中で作ったものなので JSON で比べる

  // 仕様の確認: おまかせで進める（文章はスマホ・デスクトップと同じ形）
  await byText(list[1], 'おまかせで進める').onclick();
  const [kind, id, msg] = calls.pop();
  assert.strictEqual(kind, 'spec');
  assert.strictEqual(id, 'c');
  assert.strictEqual(msg, '仕様の質問への答えです。\n\n1. 仕様？\n   → おまかせ（妥当な案で決めてください）');

  // メインで開く
  await byText(list[1], 'メインで開く').onclick();
  assert.deepStrictEqual(calls.pop(), ['open', 'c']);

  // 本体から新しい中身が来たら、数を書き直し、0 件なら「待っているものはありません」
  pushState({ counts: { running: 0, waiting: 0 }, items: [] });
  assert.strictEqual(ids.trWaiting.textContent, '0');
  assert.ok(!ids.trWaitStat.classList.set.has('on'));
  assert.ok(!ids.trEmpty.classList.set.has('hidden'));
  assert.strictEqual(ids.trEmptyTitle.textContent, 'すべて片付きました');
});

test('言葉: 小窓・トレイ・設定の文言は、小窓が読む辞書だけで4言語とも訳がある。ほかの辞書の訳は上書きしない', () => {
  const ctx = {};
  ctx.globalThis = ctx;
  vm.createContext(ctx);
  for (const f of ['renderer/i18n.js', 'renderer/locales/inbox.js', 'renderer/locales/tray.js']) vm.runInContext(read(f), ctx);
  const keys = new Set();
  const take = (src) => {
    const re = /\btr\(\s*('(?:\\'|[^'])*')/g;
    let m;
    while ((m = re.exec(src))) keys.add(Function(`"use strict"; return ${m[1]};`)());
  };
  for (const f of ['renderer/tray-view.js', 'src/tray-model.js', 'src/tray.js']) take(read(f));
  const bm = read('mobile/assets/board-model.js');
  take(bm.slice(bm.indexOf('function specAnswerMessage'), bm.indexOf('function enabledAgents')));
  const r = read('renderer/renderer.js');
  take(r.slice(r.indexOf('async function bindTraySetting()'), r.indexOf('// ---- アプリの更新 ----')));
  take(r.slice(r.indexOf('id="sTrayBox"'), r.indexOf('\n', r.indexOf('id="sTrayBox"'))));
  const main = read('main.js');
  take(main.slice(main.indexOf("handle('tray:status'"), main.indexOf("handle('tray:status'") + 800));
  assert.ok(keys.size >= 25, `キーが少なすぎます: ${keys.size}`);
  const missing = [];
  for (const k of keys) for (const l of ['en', 'es', 'fr', 'zh']) if (!ctx.I18n.has(k, l)) missing.push(`${l}: ${k}`);
  assert.deepStrictEqual(missing, []);
  // 全部の辞書を読む本体・メインの画面では、tray.js を足してもほかの画面の訳が変わらない
  const load = (withTray) => {
    const c = {};
    c.globalThis = c;
    vm.createContext(c);
    vm.runInContext(read('renderer/i18n.js'), c);
    for (const f of fs.readdirSync(path.join(root, 'renderer/locales')).sort()) if (withTray || f !== 'tray.js') vm.runInContext(read(`renderer/locales/${f}`), c);
    return c.I18n;
  };
  const without = load(false);
  const withTray = load(true);
  for (const k of keys)
    for (const l of ['en', 'es', 'fr', 'zh']) {
      if (!without.has(k, l)) continue;
      without.setLanguage(l);
      withTray.setLanguage(l);
      assert.strictEqual(withTray.tr(k), without.tr(k), `${l}: ${k}`);
    }
  I18n.setLanguage('en');
  assert.strictEqual(I18n.tr('Worktree Kanban を終了'), 'Quit Worktree Kanban');
});
