// 新しいタスクの指示の点検（renderer/prompt-lint.js）: 足りない点の指摘と、似たタスクから書き足す案
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const P = require('../renderer/prompt-lint');
const I18n = require('../renderer/i18n');
require('../renderer/locales/board');

const ids = (xs) => xs.map((x) => x.id);

test('書き始めたばかりの短い指示には、何も言わない', () => {
  assert.deepStrictEqual(P.check(''), []);
  assert.deepStrictEqual(P.check('バグを直す'), []);
});

test('完了の条件と対象が無ければ、両方を指摘する', () => {
  assert.deepStrictEqual(ids(P.check('バグを直してください。よろしくお願いします')), ['done', 'target']);
});

test('ファイル・関数・画面の場所や、テスト・完了の条件が書いてあれば、指摘しない', () => {
  assert.deepStrictEqual(P.check('src/agent.js の similarDoneTasks を速くする。npm test が通れば完了'), []);
  assert.deepStrictEqual(P.check('`parseDiff` が空の差分で落ちないようにして、テストを足してください'), []);
  assert.deepStrictEqual(ids(P.check('ログイン画面にパスワード表示ボタンを付けてください')), ['done'], '画面の場所は書いてある');
  assert.deepStrictEqual(ids(P.check('Make the login faster somehow, it is too slow')), ['done', 'target', 'vague']);
  assert.deepStrictEqual(P.check('- [ ] README.md の誤字を直す\n- [ ] リンク切れが無いこと'), []);
});

test('あいまいな言葉を、その言葉と一緒に指摘する', () => {
  const r = P.check('ログイン画面をいい感じに直して、テストが通ること');
  assert.deepStrictEqual(r, [{ id: 'vague', words: ['いい感じ'] }]);
});

const pool = [
  { id: 'a', title: 'ログイン画面のパスワード表示', prompt: 'ログイン画面にパスワード表示ボタンを付ける\n- renderer/login.js を直す\n- npm test が通ること\n## メモ\nhttps://example.com/x' },
  { id: 'b', title: 'ダークモード対応', prompt: '画面をダークモードにする\n- styles.css の色を変える\n- 目で見て確かめること' },
  { id: 'c', title: 'Node.js を上げる', prompt: 'package.json の engines を 22 にする\n- CI が通ること' },
];

test('足りない点を埋められる行を、似た過去のタスクの指示から出す（似ていないタスク・見出し・URL は使わない）', () => {
  const r = P.suggest('ログイン画面のパスワード表示ボタンを直してほしいです', pool);
  assert.deepStrictEqual(r, [{ card: { id: 'a', title: 'ログイン画面のパスワード表示' }, lines: [{ text: 'npm test が通ること', kind: 'done' }] }]);
});

test('対象が足りなければ、ファイルやコードの名前を含む行を出す。書いてある行は出さない', () => {
  const text = 'ログインのパスワード表示を直してほしいです。npm test が通ること';
  assert.deepStrictEqual(ids(P.check(text)), ['target']);
  const r = P.suggest(text, pool);
  assert.deepStrictEqual(r[0].lines, [{ text: 'renderer/login.js を直す', kind: 'target' }]);
});

test('書きかけの短い指示でも、似たタスクが1つだけでも、案を出す', () => {
  const r = P.suggest('ログイン画面のパスワード表示をいい感じに直して', [pool[0]]);
  assert.deepStrictEqual(r.map((x) => x.card.id), ['a']);
  assert.deepStrictEqual(r[0].lines.map((l) => l.kind), ['done']);
});

test('足りない点が無い・似たタスクが無いときは、案を出さない', () => {
  assert.deepStrictEqual(P.suggest('renderer/login.js のパスワード表示を直す。npm test が通ること', pool), []);
  assert.deepStrictEqual(P.suggest('まったく関係のない作業をしてほしいです', pool), []);
  assert.deepStrictEqual(P.suggest('ログイン画面のパスワード表示ボタンを直してほしいです', []), []);
});

test('多くのタスクにある決まり文句の行は、案に使わない', () => {
  const common = '- テストがあれば実行して確かめてください';
  const many = [
    { id: '1', title: 'ログイン画面のパスワード表示', prompt: `ログイン画面にパスワード表示ボタンを付ける\n${common}` },
    { id: '2', title: 'ダークモード', prompt: `画面をダークにする\n${common}` },
    { id: '3', title: '通知の音', prompt: `通知の音を変える\n${common}` },
    { id: '4', title: 'ログの保存期間', prompt: `古いログを消す\n${common}` },
  ];
  assert.deepStrictEqual(P.suggest('ログイン画面のパスワード表示ボタンを直してほしいです', many), []);
});

test('書き足すと、箇条書きの1行として最後に足す', () => {
  assert.strictEqual(P.appendLine('直してください\n\n', 'npm test が通ること'), '直してください\n- npm test が通ること\n');
  assert.strictEqual(P.appendLine('', 'x'), '- x\n');
});

test('点検の文言は4言語に訳され、画面はスクリプトを読み込んでいる', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'renderer.js'), 'utf8');
  const part = src.slice(src.indexOf('const PROMPT_LINT_DELAY'), src.indexOf('// カードのコードのホスト'));
  const keys = [...part.matchAll(/\btr\('((?:\\.|[^'\\])*)'/g)].map((m) => m[1]);
  assert.ok(keys.length >= 8);
  for (const k of keys) for (const lang of ['en', 'es', 'fr', 'zh']) assert.ok(I18n.has(k, lang), `${lang}: ${k}`);
  const html = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'index.html'), 'utf8');
  assert.ok(html.indexOf('../src/similar.js') < html.indexOf('prompt-lint.js') && html.indexOf('prompt-lint.js') < html.indexOf('renderer.js'));
});
