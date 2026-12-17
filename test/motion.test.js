// ふだんの操作の手ざわり（renderer/motion.js・motion.css と、renderer.js へのつなぎ込み）
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const Motion = require('../renderer/motion.js');
const I18n = require('../renderer/i18n.js');

const read = (rel) => fs.readFileSync(path.join(__dirname, '..', rel), 'utf8');
const src = read('renderer/renderer.js');
const css = read('renderer/motion.css');

test('動きの量: にぎやか 1・控えめ 半分・オフ 0（知らない値は控えめ）', () => {
  assert.strictEqual(Motion.scaleOf('lively'), 1);
  assert.strictEqual(Motion.scaleOf('subtle'), 0.5);
  assert.strictEqual(Motion.scaleOf('off'), 0);
  assert.strictEqual(Motion.scaleOf('???'), 0.5);
  assert.strictEqual(Motion.tiltOf('lively'), 3);
  assert.strictEqual(Motion.tiltOf('subtle'), 1.5);
  assert.strictEqual(Motion.tiltOf('off'), 0);
  assert.strictEqual(Motion.flipMsOf('off'), 0);
  assert.ok(Motion.flipMsOf('subtle') < Motion.flipMsOf('lively'));
});

test('FLIP: 前の位置へ戻す量。控えめは半分、オフや動かないときは null', () => {
  const a = { left: 100, top: 40 };
  const b = { left: 400, top: 140 };
  assert.deepStrictEqual(Motion.flipDelta(a, b, 1), { dx: -300, dy: -100 });
  assert.deepStrictEqual(Motion.flipDelta(a, b, 0.5), { dx: -150, dy: -50 });
  assert.strictEqual(Motion.flipDelta(a, b, 0), null);
  assert.strictEqual(Motion.flipDelta(a, { left: 100.4, top: 40.2 }, 1), null);
  assert.strictEqual(Motion.flipDelta(null, b, 1), null);
});

test('オフでは、位置を覚えず（FLIP しない）、写しのフェードも出さない', () => {
  global.Fx = { level: () => 'off' };
  try {
    // Motion はグローバルの Fx を読むので、読み込み直す
    delete require.cache[require.resolve('../renderer/motion.js')];
    const M = require('../renderer/motion.js');
    assert.strictEqual(M.snapshot({ querySelectorAll: () => assert.fail('オフでは測らない') }), null);
    assert.doesNotThrow(() => M.play({ querySelectorAll: () => assert.fail('オフでは動かさない') }, { ids: new Set(), rects: new Map(), colors: new Map() }));
    assert.doesNotThrow(() => M.fadeOut({ getBoundingClientRect: () => assert.fail('オフでは写さない'), ownerDocument: {} }));
  } finally {
    delete global.Fx;
  }
});

test('空の列のロボット: 色は変数から取り、読み上げには出さない', () => {
  const svg = Motion.robotSvg();
  assert.match(svg, /^<svg class="mo-robot"/);
  assert.match(svg, /aria-hidden="true"/);
  assert.match(svg, /class="mo-robot-eyes"/);
  assert.doesNotMatch(svg, /#[0-9a-f]{3,6}\b/i, '色を直に書かない（明るいテーマでもなじむように）');
});

test('空の列: 段階ごとに次にやることのひとことを出し、5言語にそろっている', () => {
  const body = src.match(/^function emptyColumnHtml\(col\) \{[\s\S]*?^\}\n/m)[0];
  assert.match(body, /Motion\.robotSvg\(\)/);
  const keys = [...body.matchAll(/tr\('([^']+)'\)/g)].map((m) => m[1]);
  assert.strictEqual(keys.length, 5);
  for (const k of keys) for (const lang of ['en', 'es', 'fr', 'zh']) assert.ok(I18n.has(k, lang), `${lang}: ${k}`);
  assert.match(src, /const empty = \(\) => \(withEmpty \? emptyColumnHtml\(col\) : ''\);/);
});

test('つなぎ込み: 描き直す前に位置を覚えて FLIP、ドラッグで持ち上げ、置いたら弾ませる', () => {
  const render = src.match(/^function renderBoard\(\) \{[\s\S]*?^\}\n/m)[0];
  assert.ok(render.indexOf('Motion.snapshot(boardEl)') < render.indexOf('boardEl.innerHTML = CycleView.chromeHtml'));
  assert.ok(render.indexOf('Motion.play(boardEl, motionBefore)') > render.indexOf('boardEl.innerHTML = CycleView.chromeHtml'));
  assert.match(src, /boardDragGrab = Motion\.liftCard\(e, el\);/);
  assert.match(src, /Motion\.expectLanding\(c\.id, boardDragFrom/);
  // 並べ替え・列の移動はそのまま
  assert.match(src, /if \(plan\.moveCol\) moveCardTo\(c, plan\.to, plan\.slot\);/);
});

test('効果音: 鳴らすのはドロップしたときの click だけ', () => {
  // 手ざわりの音（click）を鳴らすのは、ドロップのときだけ（設定画面の「試す」は、選んだ音を鳴らす。
  // 'error' は節目のお祝い、'achievement' は遊びの要素の音なので、ここでは数えない）
  const calls = [...src.matchAll(/Fx\.sound\('([^']*)'\)/g)].map((m) => m[1]);
  assert.deepStrictEqual(calls.filter((n) => n === 'click'), ['click', 'click']);
  assert.deepStrictEqual(calls.filter((n) => !['click', 'error', 'achievement'].includes(n)), []);
  const drop = src.slice(src.indexOf("$('board').addEventListener('drop'"), src.indexOf('async function moveCardTo'));
  assert.strictEqual((drop.match(/Fx\.sound\('click'\)/g) || []).length, 2);
});

test('CSS: data-fx と reduced-motion で動きの量（--m）を変え、オフでは動きを止める', () => {
  assert.match(css, /html\[data-fx='lively'\] \{ --m: 1; \}/);
  assert.match(css, /html\[data-fx='subtle'\] \{ --m: 0\.5; \}/);
  assert.match(css, /html\[data-fx='off'\] \{ --m: 0; \}/);
  assert.match(css, /@media \(prefers-reduced-motion: reduce\) \{ :root, html\[data-fx\] \{ --m: 0; \} \}/);
  assert.match(css, /html\[data-fx='off'\] \.card\.mo-land/);
  for (const sel of ['.card.mo-lifted', '.column.drop', '.card.mo-land', '.badge.b-running', ':focus-visible', '.modal:not(.hidden)', '.toast:not(.hidden)', '.mo-robot-body'])
    assert.ok(css.includes(sel), sel);
  const html = read('renderer/index.html');
  assert.match(html, /href="motion\.css"/);
  assert.ok(html.indexOf('src="fx.js"') < html.indexOf('src="motion.js"'), 'fx.js のあとに読む');
  assert.ok(html.indexOf('src="motion.js"') < html.indexOf('src="renderer.js"'));
});
