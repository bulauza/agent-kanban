// 節目のお祝い（renderer/milestones.js）: 状態が前の値からどう変わったかで、お祝いを出すかを決める
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const M = require('../renderer/milestones');
const AgentSprite = require('../renderer/agent-sprite');
require('../renderer/locales/fx.js');
const I18n = require('../renderer/i18n.js');

const root = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');
const card = (id, o = {}) => ({ id, status: 'running', ...o });
const board = (...cards) => ({ settings: {}, cards });

test('Done に入った・エージェントが正常に終わったら done', () => {
  assert.deepEqual(M.diff(board(card('a', { status: 'review' })), board(card('a', { status: 'done' }))), [{ id: 'a', kind: 'done' }]);
  assert.deepEqual(M.diff(board(card('a')), board(card('a', { status: 'review' }))), [{ id: 'a', kind: 'done' }]);
  assert.deepEqual(M.diff(board(card('a', { status: 'queued' })), board(card('a', { status: 'review' }))), [{ id: 'a', kind: 'done' }]);
});

test('止まっても、質問・承認・回答待ち・中断・エラーのときは祝わない。チャットも祝わない', () => {
  const waits = [{ questions: [{ q: '?' }] }, { permissions: [{}] }, { awaitingReply: true }, { specState: 'pending' }, { interrupted: true }, { error: 'x' }];
  for (const w of waits) assert.deepEqual(M.diff(board(card('a')), board(card('a', { status: 'review', ...w }))), [], JSON.stringify(w));
  assert.deepEqual(M.diff(board(card('c', { kind: 'chat' })), board(card('c', { kind: 'chat', status: 'review' }))), []);
  assert.deepEqual(M.diff(board(card('c', { kind: 'chat', status: 'review' })), board(card('c', { kind: 'chat', status: 'done' }))), []);
});

test('マージした・PR がマージされた・PR を作ったら merged（Done に入ったのと同時でも merged の 1 つだけ）', () => {
  const r = { status: 'review' };
  assert.deepEqual(M.diff(board(card('a', r)), board(card('a', { ...r, mergedInto: ['main'] }))), [{ id: 'a', kind: 'merged' }]);
  assert.deepEqual(M.diff(board(card('a', { ...r, mergedInto: ['main'] })), board(card('a', { status: 'done', mergedInto: ['main', 'dev'] }))), [{ id: 'a', kind: 'merged' }]);
  assert.deepEqual(M.diff(board(card('a', { ...r, prUrl: 'u', prState: 'OPEN' })), board(card('a', { status: 'done', prUrl: 'u', prState: 'MERGED' }))), [{ id: 'a', kind: 'merged' }]);
  assert.deepEqual(M.diff(board(card('a', r)), board(card('a', { ...r, prUrl: 'u', prState: 'OPEN' }))), [{ id: 'a', kind: 'merged' }]);
  // PR を更新しただけ（URL が前からある）・同じ先にもう一度マージしただけでは出さない
  assert.deepEqual(M.diff(board(card('a', { ...r, prUrl: 'u' })), board(card('a', { ...r, prUrl: 'u' }))), []);
  assert.deepEqual(M.diff(board(card('a', { ...r, mergedInto: ['main'] })), board(card('a', { ...r, mergedInto: ['main'] }))), []);
});

test('サブタスクをレビューして通したら reviewPassed', () => {
  const k = (approved) => card('k', { status: 'review', subtaskOf: { id: 'p', approved } });
  assert.deepEqual(M.diff(board(k(false)), board(k(true))), [{ id: 'k', kind: 'reviewPassed' }]);
  assert.deepEqual(M.diff(board(k(true)), board(k(true))), []);
});

test('失敗した・コンフリクトしたら error（祝わない）', () => {
  assert.deepEqual(M.diff(board(card('a')), board(card('a', { status: 'failed' }))), [{ id: 'a', kind: 'error' }]);
  assert.deepEqual(M.diff(board(card('a', { status: 'review' })), board(card('a', { status: 'review', conflict: { target: 'main' } }))), [{ id: 'a', kind: 'error' }]);
  assert.deepEqual(M.diff(board(card('a', { status: 'failed' })), board(card('a', { status: 'failed' }))), []);
});

test('アプリを開いて読み込んだだけ・新しく出てきたカード・変わっていないカードからは出さない', () => {
  const done = board(card('a', { status: 'done', mergedInto: ['main'], prUrl: 'u', prState: 'MERGED' }), card('b', { status: 'failed' }));
  assert.deepEqual(M.diff(null, done), []);
  assert.deepEqual(M.diff(undefined, done), []);
  assert.deepEqual(M.diff({ settings: {} }, done), []);
  assert.deepEqual(M.diff(board(), done), []);
  assert.deepEqual(M.diff(done, done), []);
  assert.deepEqual(M.diff(done, null), []);
});

test('まとめる: いちばん大きな節目の 1 回にして、喜ぶのは祝う出来事のあったカード全部', () => {
  const s = M.summarize([{ id: 'a', kind: 'done' }, { id: 'b', kind: 'merged' }, { id: 'c', kind: 'done' }, { id: 'd', kind: 'error' }], new Map(), 1000);
  assert.equal(s.kind, 'merged');
  assert.equal(s.celebrate, 'merged');
  assert.equal(s.sound, 'merge');
  assert.deepEqual(s.ids, ['b']);
  assert.equal(s.anchor, 'b');
  assert.deepEqual(s.cheer, ['a', 'b', 'c']);
  const many = M.summarize([{ id: 'a', kind: 'done' }, { id: 'b', kind: 'done' }, { id: 'c', kind: 'done' }]);
  assert.equal(many.celebrate, 'done');
  assert.equal(many.sound, 'success');
  assert.equal(many.count, 3);
  assert.equal(many.anchor, null); // たくさんのときは、画面の真ん中から 1 回
  // 同じカードに done と merged が続けて届いても merged の 1 つ
  const same = M.summarize([{ id: 'a', kind: 'done' }, { id: 'a', kind: 'merged' }]);
  assert.deepEqual([same.kind, same.count, same.keys], ['merged', 1, ['a:merged']]);
});

test('まとめる: 失敗だけのときは祝わず、error の音だけ', () => {
  const s = M.summarize([{ id: 'a', kind: 'error' }, { id: 'b', kind: 'error' }]);
  assert.equal(s.celebrate, null);
  assert.equal(s.sound, 'error');
  assert.deepEqual(s.cheer, []);
  assert.equal(M.summarize([]), null);
  assert.equal(M.summarize([{ id: 'a', kind: 'nope' }]), null);
});

test('まとめる: 少し前に出した同じ節目は二重に出さない（マージ直後の Done も出さない）', () => {
  const recent = new Map([['a:merged', 1000]]);
  assert.equal(M.summarize([{ id: 'a', kind: 'merged' }], recent, 2000), null);
  assert.equal(M.summarize([{ id: 'a', kind: 'done' }], recent, 2000), null);
  assert.equal(M.summarize([{ id: 'a', kind: 'merged' }], recent, 1000 + M.COOLDOWN_MS).kind, 'merged');
});

test('集める: 続けて届いた変更をまとめて 1 回だけ出し、同じ出来事はもう出さない', () => {
  const fired = [];
  let timer = null;
  let t = 0;
  const c = M.collector((s) => fired.push(s), { now: () => t, setTimer: (fn) => (timer = fn) });
  const b0 = board(card('a'), card('b'), card('c', { status: 'review' }));
  const b1 = board(card('a', { status: 'review' }), card('b'), card('c', { status: 'review' }));
  const b2 = board(card('a', { status: 'review' }), card('b', { status: 'review' }), card('c', { status: 'review', mergedInto: ['main'] }));
  const b3 = board(card('a', { status: 'review' }), card('b', { status: 'review' }), card('c', { status: 'done', mergedInto: ['main'] }));
  assert.equal(c.push(null, b0), 0); // 開いたときの読み込み
  c.push(b0, b1);
  c.push(b1, b2);
  assert.equal(fired.length, 0);
  timer();
  assert.equal(fired.length, 1);
  assert.equal(fired[0].kind, 'merged');
  assert.deepEqual(fired[0].cheer.sort(), ['a', 'b', 'c']);
  // マージのあとに Done に入っても、もう一度は出さない
  t = 1000;
  c.push(b2, b3);
  timer();
  assert.equal(fired.length, 1);
  // 同じボードがもう一度届いても出さない
  c.push(b3, b3);
  assert.equal(fired.length, 1);
});

test('喜ぶ動き: 跳ねてから手を振り、決まったコマで終わる', () => {
  const poses = Array.from({ length: AgentSprite.CHEER_FRAMES }, (_, k) => AgentSprite.cheerPose(k));
  assert.ok(poses.every((p) => p && p.wave));
  assert.ok(Math.max(...poses.map((p) => p.dy)) >= 4, '大きく跳ねる');
  assert.equal(poses[0].dy, 0);
  assert.equal(poses.at(-1).dy, 0); // 最後は着地している
  assert.ok(poses.some((p) => p.land));
  assert.equal(AgentSprite.cheerPose(AgentSprite.CHEER_FRAMES), null);
  assert.equal(AgentSprite.cheerPose(-1), null);
  assert.equal(AgentSprite.cheer(''), false);
  assert.equal(AgentSprite.cheer('x'), true);
});

test('喜ぶ動き: どのキャラクターも、手を振るポーズを描ける', () => {
  const th = { ok: '#0f0', err: '#f00', warn: '#ff0', run: '#0ff', accent: '#00f', text: '#fff', muted: '#888', line: '#333', panel: '#111' };
  for (const kind of AgentSprite.CHARACTER_KINDS) {
    const frames = [0, 2].map((f) => {
      const px = [];
      AgentSprite.drawCharacter((x, y, w, h, c) => px.push([x, y, w, h, c]), 0, 0, kind, '#d97757', 'done', f, th, { wave: true });
      return JSON.stringify(px);
    });
    assert.notEqual(frames[0], frames[1], `${kind}: 手が交互に動く`);
  }
});

test('つなぎ: index.html で読み込み、ボードの変化を渡し、トーストの言葉は 5 言語ある', () => {
  const html = read('renderer/index.html');
  assert.ok(html.indexOf('milestones.js') > html.indexOf('fx.js'));
  assert.ok(html.indexOf('milestones.js') < html.indexOf('renderer.js'));
  const r = read('renderer/renderer.js');
  // 前のボードを覚えてから差し替え、描き直したあとでくらべる（あいだに地図のお知らせなどが入ってもよい）
  const onBoard = r.slice(r.indexOf('api.onBoard((board) => {'), r.indexOf('milestoneFx.push(before, board)'));
  assert.match(onBoard, /^api\.onBoard\(\(board\) => \{\s*const before = state\.board;[\s\S]*\n  state\.board = board;[\s\S]*renderBoard\(\);\s*$/);
  assert.match(r, /Fx\.sound\('error'\)/);
  assert.match(r, /AgentSprite\.cheer\(id\)/);
  for (const key of ['マージしました！', '{n} 件をマージしました！', 'レビューを通過しました！', '{n} 件のレビューを通過しました！']) {
    assert.ok(r.includes(`'${key}'`), key);
    for (const lang of ['en', 'es', 'fr', 'zh']) assert.ok(I18n.has(key, lang), `${lang}: ${key}`);
  }
});
