// 始める前の見積もり（前に完了した似たタスクから、時間・金額・差し戻し率）
const test = require('node:test');
const assert = require('node:assert');
const Estimate = require('../src/estimate');

const done = (id, title, prompt, extra = {}) => ({ id, title, prompt, status: 'done', repoPath: '/r', ...extra });

const POOL = [
  done('a', 'ログイン画面にパスワード表示ボタンを追加', 'ログイン画面のパスワード欄に表示・非表示を切り替えるボタンを付ける', { runMs: 12 * 60000, costUsd: 0.7, sendBacks: 0 }),
  done('b', 'ログイン画面のパスワード表示ボタンを直す', 'ログイン画面のパスワード欄の表示ボタンが押せないのを直す', { runMs: 16 * 60000, costUsd: 0.9, sendBacks: 1 }),
  done('c', 'ログイン画面のパスワード表示ボタンの色', 'ログイン画面のパスワード欄の表示ボタンの色を変える', { runMs: 200 * 60000, costUsd: 0.8 }),
  done('x', 'README の誤字を直す', 'README.md の英語の誤字を直してください'),
];

test('似た完了タスクの中央値から、時間・金額・差し戻し率を出す', () => {
  const e = Estimate.estimateTask({ title: 'ログイン画面のパスワード表示ボタン', prompt: 'ログイン画面のパスワード欄に表示ボタンを付ける' }, POOL, { repoPath: '/r' });
  assert.ok(e);
  assert.strictEqual(e.count, 3);
  assert.ok(!e.similar.some((s) => s.id === 'x'));
  assert.strictEqual(e.minutes, 15); // 12・16・200 の真ん中（外れた 200 分には引っぱられない）
  assert.strictEqual(e.usd, 0.8);
  assert.strictEqual(e.sendBackRate, 0.5); // 数えている2件のうち1件
  assert.strictEqual(e.sendBackCounted, 2);
  assert.strictEqual(e.suggestSplit, false);
  assert.strictEqual(e.suggestStrongerModel, true); // 差し戻しが半分
});

test('似たタスクが無い・指示が短い・完了していない・別のリポジトリ・会話は数えない', () => {
  assert.strictEqual(Estimate.estimateTask({ title: 'まったく関係のない作業', prompt: 'データベースのバックアップを取る仕組みを作る' }, POOL, { repoPath: '/r' }), null);
  assert.strictEqual(Estimate.estimateTask({ title: 'ログイン', prompt: '' }, POOL, { repoPath: '/r' }), null);
  const draft = { title: 'ログイン画面のパスワード表示ボタン', prompt: 'ログイン画面のパスワード欄に表示ボタンを付ける' };
  assert.strictEqual(Estimate.estimateTask(draft, POOL, { repoPath: '/other' }), null);
  assert.strictEqual(Estimate.estimateTask(draft, POOL.map((c) => ({ ...c, status: 'review' })), { repoPath: '/r' }), null);
  assert.strictEqual(Estimate.estimateTask(draft, POOL.map((c) => ({ ...c, kind: 'chat' })), { repoPath: '/r' }), null);
});

test('大きいときはサブタスクに分ける・強いモデルを勧める。差し戻しを数えていなければ率は出さない', () => {
  const e = Estimate.estimateFrom([{ id: 'a', title: 'A', runMs: 90 * 60000, costUsd: 4.2 }, { id: 'b', title: 'B', runMs: 70 * 60000 }]);
  assert.strictEqual(e.minutes, 80);
  assert.strictEqual(e.usd, 4.2);
  assert.strictEqual(e.sendBackRate, null);
  assert.strictEqual(e.suggestSplit, true);
  assert.strictEqual(e.suggestStrongerModel, true);
  // 差し戻しが1件だけでは「多い」とは言わない
  assert.strictEqual(Estimate.estimateFrom([{ id: 'a', title: 'A', runMs: 60000, sendBacks: 2 }]).suggestStrongerModel, false);
  assert.strictEqual(Estimate.estimateFrom([]), null);
});

test('きりのよい数に丸める', () => {
  assert.deepStrictEqual([0.2, 3.4, 12, 47, 61, 125].map(Estimate.roundMinutes), [1, 3, 10, 45, 60, 130]);
  assert.deepStrictEqual([0.004, 0.834, 2.46, 13.6].map(Estimate.roundUsd), [0.01, 0.83, 2.5, 14]);
  assert.strictEqual(Estimate.roundMinutes(0), null);
  assert.strictEqual(Estimate.median([0, 3, 1]), 2);
});
