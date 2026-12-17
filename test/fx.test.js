// 演出の土台（renderer/fx.js）: 設定の既定値と、演出の強さの決まり方（OS の reduced-motion を含む）
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');
const Fx = require('../renderer/fx');
const { DEFAULT_SETTINGS } = require('../src/store');
const I18n = require('../renderer/i18n.js');

// ブラウザと同じように <script> として読み込む（matchMedia・document・AudioContext は作り物）
function loadInBrowser({ reduced = false, audio = true } = {}) {
  const listeners = [];
  const mq = { matches: reduced, addEventListener: (ev, fn) => listeners.push(fn) };
  const appended = [];
  const el = () => {
    const classes = new Set();
    const node = {
      style: { setProperty() {} },
      dataset: {},
      setAttribute() {},
      addEventListener() {},
      getContext: () => null,
      remove() {
        node.removed = true;
      },
      classList: { add: (c) => classes.add(c), remove: (c) => classes.delete(c), contains: (c) => classes.has(c) },
      getBoundingClientRect: () => ({ left: 10, top: 20, width: 100, height: 40 }),
      offsetWidth: 100,
    };
    return node;
  };
  const document = { documentElement: { dataset: {} }, body: { appendChild: (n) => appended.push(n) }, createElement: el };
  const notes = [];
  class FakeAudio {
    constructor() {
      this.currentTime = 0;
      this.state = 'running';
      this.destination = {};
    }
    createGain() {
      return { gain: { value: 0, setValueAtTime() {}, exponentialRampToValueAtTime() {} }, connect() {}, disconnect() {} };
    }
    createOscillator() {
      const o = { type: '', frequency: { setValueAtTime: (f) => notes.push(f) }, connect() {}, start() {}, stop() {} };
      return o;
    }
  }
  const win = {
    matchMedia: (q) => {
      assert.equal(q, '(prefers-reduced-motion: reduce)');
      return mq;
    },
    document,
    innerWidth: 800,
    innerHeight: 600,
    setTimeout: () => 0,
    requestAnimationFrame: () => 0,
    ...(audio ? { AudioContext: FakeAudio } : {}),
  };
  win.self = win;
  vm.runInNewContext(read('renderer/fx.js'), win);
  const change = (v) => {
    mq.matches = v;
    for (const fn of listeners) fn();
  };
  return { fx: win.fx, Fx: win.Fx, document, appended, notes, change, el };
}

test('設定の既定値は、演出の強さが「控えめ」、効果音が「オフ」', () => {
  assert.equal(DEFAULT_SETTINGS.fxLevel, 'subtle');
  assert.equal(DEFAULT_SETTINGS.fxSound, false);
  assert.deepEqual(Fx.DEFAULTS, { fxLevel: 'subtle', fxSound: false });
});

test('知らない値は既定に直す', () => {
  for (const v of ['lively', 'subtle', 'off']) assert.equal(Fx.cleanLevel(v), v);
  for (const v of [undefined, null, '', 'loud', 1]) assert.equal(Fx.cleanLevel(v), 'subtle');
  assert.equal(Fx.cleanSound(true), true);
  for (const v of [false, undefined, 'true', 1]) assert.equal(Fx.cleanSound(v), false);
});

test('演出の強さは設定どおり。reduced-motion が有効ならいつもオフ', () => {
  assert.equal(Fx.resolveLevel('lively', false), 'lively');
  assert.equal(Fx.resolveLevel('subtle', false), 'subtle');
  assert.equal(Fx.resolveLevel('off', false), 'off');
  assert.equal(Fx.resolveLevel(undefined, false), 'subtle');
  for (const v of ['lively', 'subtle', 'off', undefined]) assert.equal(Fx.resolveLevel(v, true), 'off');
});

test('ブラウザでは level() と data-fx が設定と OS の reduced-motion に従い、OS の変更にも付いていく', () => {
  const b = loadInBrowser();
  assert.equal(b.fx, b.Fx);
  assert.equal(b.fx.configure({}), 'subtle');
  assert.equal(b.document.documentElement.dataset.fx, 'subtle');
  b.fx.configure({ fxLevel: 'lively' });
  assert.equal(b.fx.level(), 'lively');
  assert.equal(b.document.documentElement.dataset.fx, 'lively');
  b.change(true);
  assert.equal(b.fx.level(), 'off');
  assert.equal(b.document.documentElement.dataset.fx, 'off');
  b.change(false);
  assert.equal(b.document.documentElement.dataset.fx, 'lively');

  const r = loadInBrowser({ reduced: true });
  assert.equal(r.fx.configure({ fxLevel: 'lively' }), 'off');
  assert.equal(r.document.documentElement.dataset.fx, 'off');
});

test('お祝い: オフなら何も出さず、控えめなら光と弾み、にぎやかなら canvas を出す', () => {
  const b = loadInBrowser();
  const anchor = b.el();
  b.fx.configure({ fxLevel: 'off' });
  assert.equal(b.fx.celebrate('done', anchor), null);
  assert.equal(b.appended.length, 0);

  b.fx.configure({ fxLevel: 'subtle' });
  const glow = b.fx.celebrate('merged', anchor);
  assert.ok(glow);
  assert.equal(b.appended.length, 1);
  assert.ok(anchor.classList.contains('fx-pop'));

  b.fx.configure({ fxLevel: 'lively' });
  // canvas の 2D が使えなくても、落ちずに片付ける
  assert.equal(b.fx.celebrate('achievement', null), null);
  assert.ok(b.appended.at(-1).removed);

  // 試すボタン用に強さを渡せる。reduced-motion は守る
  b.fx.configure({ fxLevel: 'off' });
  assert.ok(b.fx.celebrate('reviewPassed', anchor, { level: 'subtle' }));
  b.change(true);
  assert.equal(b.fx.celebrate('reviewPassed', anchor, { level: 'lively' }), null);
});

test('効果音: オフなら鳴らさず、オンなら WebAudio で合成する', () => {
  const b = loadInBrowser();
  b.fx.configure({});
  assert.equal(b.fx.sound('success'), false);
  assert.equal(b.notes.length, 0);
  b.fx.configure({ fxSound: true });
  for (const n of Fx.SOUNDS) assert.equal(b.fx.sound(n), true, n);
  assert.ok(b.notes.length >= Fx.SOUNDS.length);
  assert.equal(b.fx.sound('unknown'), false);
  // 試すボタン用に、設定の代わりの値を渡せる
  b.fx.configure({ fxSound: false });
  assert.equal(b.fx.sound('click', { enabled: true }), true);
  // AudioContext がなくても落ちない
  const n = loadInBrowser({ audio: false });
  n.fx.configure({ fxSound: true });
  assert.equal(n.fx.sound('success'), false);
});

test('お祝いの種類ごとに合わせる音がある', () => {
  for (const k of Fx.KINDS) assert.ok(Fx.SOUNDS.includes(Fx.SOUND_OF[k]), k);
});

test('設定の保存: main.js は fxLevel・fxSound を受け取り、値を整える', () => {
  const main = read('main.js');
  const allowed = main.slice(main.indexOf("handle('settings:update'"));
  assert.match(allowed, /'fxLevel', 'fxSound'/);
  assert.match(allowed, /fxLevel: require\('\.\/renderer\/fx'\)\.cleanLevel\(patch\.fxLevel\)/);
  assert.match(allowed, /fxSound: require\('\.\/renderer\/fx'\)\.cleanSound\(patch\.fxSound\)/);
});

test('画面: fx.js と fx.css を読み込み、ボードを描くたびに data-fx を付け直す。設定画面に試すボタンがある', () => {
  const html = read('renderer/index.html');
  const order = [...html.matchAll(/<script src="([^"]+)"/g)].map((m) => m[1]);
  assert.ok(order.includes('fx.js') && order.includes('locales/fx.js'));
  assert.ok(order.indexOf('fx.js') < order.indexOf('renderer.js'));
  assert.match(html, /href="fx\.css"/);
  const src = read('renderer/renderer.js');
  const board = src.slice(src.indexOf('function renderBoard()'), src.indexOf('function renderBoard()') + 200);
  assert.match(board, /Fx\.configure\(settings\)/);
  assert.match(src, /id="sFxLevel"/);
  assert.match(src, /id="sFxSound"/);
  assert.match(src, /data-fx-kind=/);
  assert.match(src, /data-fx-sound=/);
  assert.match(src, /fxLevel: \$\('sFxLevel'\)\.value/);
  assert.match(src, /fxSound: \$\('sFxSound'\)\.checked/);
});

test('設定の演出の欄の文言は4言語に訳がある', () => {
  const src = read('renderer/renderer.js');
  const part = src.slice(src.indexOf('const fxLevels = '), src.indexOf('const sections = {')) + src.slice(src.indexOf('function bindFxSettings('), src.indexOf('function renderSettingsView('));
  const keys = [...part.matchAll(/\btr\(\s*'((?:\\'|[^'])*)'/g)].map((m) => m[1]);
  assert.ok(keys.length >= 15, `キーが少なすぎます: ${keys.length}`);
  const missing = [];
  for (const k of keys) for (const lang of ['en', 'es', 'fr', 'zh']) if (!I18n.has(k, lang)) missing.push(`${lang}: ${k}`);
  assert.deepEqual(missing, []);
});
