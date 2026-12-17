// 完了の条件のチェックリスト: 始めるときに書き出してもらい、終わるときに満たした／未確認と根拠を付けてもらう
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { Store } = require('../src/store');
const { AgentManager } = require('../src/agent');
const DoneChecklist = require('../src/done-checklist');

const FAKE_CLAUDE = path.join(__dirname, 'fake-claude.js');

function setup(extra = {}) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'worktree-kanban-checklist-'));
  const repo = path.join(tmp, 'repo');
  fs.mkdirSync(repo);
  const g = (...a) => execFileSync('git', a, { cwd: repo }).toString();
  g('init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(repo, 'README.md'), 'hello\n');
  g('add', '.');
  g('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'init');
  const bin = path.join(tmp, 'claude');
  fs.writeFileSync(bin, `#!/bin/sh\nexec "${process.execPath}" "${FAKE_CLAUDE}" "$@"\n`, { mode: 0o755 });
  const store = new Store(path.join(tmp, 'data', 'board.json'));
  Object.assign(store.settings, { repoPath: repo, claudePath: bin, maxParallel: 3, permissionMode: 'bypassPermissions', specCheck: false, ...extra });
  const agents = new AgentManager(store, { mcpScript: path.join(__dirname, '..', 'src', 'permission-mcp.js'), mcpDir: path.join(tmp, 'data', 'mcp'), nodeBin: process.execPath });
  return { tmp, repo, store, agents };
}

function waitFor(pred, ms = 20000) {
  return new Promise((resolve, reject) => {
    const t0 = Date.now();
    const iv = setInterval(() => {
      const v = pred();
      if (v) {
        clearInterval(iv);
        resolve(v);
      } else if (Date.now() - t0 > ms) {
        clearInterval(iv);
        reject(new Error('timeout'));
      }
    }, 20);
  });
}

test('done-checklist: ブロックを読み取り、本文から消す（最後に読めたものを使う）', () => {
  const raw = [
    '書き出しました。',
    '',
    '```done-checklist',
    '[{"item": "- 古いもの", "status": "todo"}]',
    '```',
    '本文の続き',
    '```done-checklist',
    JSON.stringify([
      { item: '1. 保存できる', status: 'met', evidence: 'test/save.test.js の「保存できる」' },
      { item: 'テストが通る', status: '満たした', evidence: ['npm test', '120 件'] },
      { item: '画面が崩れない', status: 'unverified', evidence: '比較を動かせなかった' },
      { item: '根拠のない満たした', status: 'met' },
      { item: 'まだ', status: 'todo' },
      { item: '保存できる', status: 'met', evidence: '重なり' },
      { item: '完了の条件（1文で、確かめられる形に）', status: 'todo' },
    ]),
    '```',
  ].join('\n');
  const { text, items } = DoneChecklist.extractChecklist(raw);
  assert.strictEqual(text, '書き出しました。\n\n本文の続き');
  assert.deepStrictEqual(items, [
    { text: '保存できる', status: 'met', evidence: 'test/save.test.js の「保存できる」' },
    { text: 'テストが通る', status: 'met', evidence: 'npm test / 120 件' },
    { text: '画面が崩れない', status: 'unverified', evidence: '比較を動かせなかった' },
    { text: '根拠のない満たした', status: 'unverified', evidence: '' },
    { text: 'まだ', status: 'todo', evidence: '' },
  ]);
  assert.strictEqual(DoneChecklist.isFinal(items), false);
  assert.strictEqual(DoneChecklist.isFinal(items.slice(0, 4)), true);
  assert.deepStrictEqual(DoneChecklist.summary(DoneChecklist.nextChecklist(null, items, 5)), { total: 5, met: 2, unverified: 2, todo: 1, final: false });
  // 読めないブロックは消すだけ。ブロックがなければそのまま
  assert.deepStrictEqual(DoneChecklist.extractChecklist('a\n```done-checklist\n{壊れた\n```'), { text: 'a', items: null });
  assert.deepStrictEqual(DoneChecklist.extractChecklist('そのまま'), { text: 'そのまま', items: null });
  // オブジェクトで包んだ形・文字列の配列も読む
  assert.deepStrictEqual(DoneChecklist.parseChecklist('{"items": ["A", "B"]}').map((x) => [x.text, x.status]), [['A', 'todo'], ['B', 'todo']]);
  // 始めた時刻は付け直しても変えない
  const first = DoneChecklist.nextChecklist(null, [{ text: 'A', status: 'todo', evidence: '' }], 10);
  const later = DoneChecklist.nextChecklist(first, [{ text: 'A', status: 'met', evidence: 'x' }], 20);
  assert.deepStrictEqual([later.startedAt, later.at, later.final], [10, 20, true]);
});

test('最初の指示と追加指示に、チェックリストのルールを添える（会話には添えない）', () => {
  const { agents } = setup();
  const [c] = agents.createTask({ title: '作業', prompt: '作業をする', agent: 'claude' });
  const p = agents.firstPrompt(c);
  assert.match(p, /## 完了の条件のチェックリスト/);
  assert.match(p, /```done-checklist/);
  assert.match(p, /依頼の点検で足した条件/);
  assert.match(p, /テストの名前[\s\S]*画面[\s\S]*差分の場所/);
  const follow = DoneChecklist.followNote({ items: [{ text: '保存できる', status: 'met', evidence: 'x' }] });
  assert.match(follow, /今のチェックリストです。\n- 保存できる/);
  assert.match(DoneChecklist.followNote(null), /3〜7 項目/);
  const chat = agents.createChat({ message: 'こんにちは' });
  assert.doesNotMatch(agents.firstPrompt(chat), /完了の条件のチェックリスト/);
});

test('返事のブロックからカードにチェックリストを載せ、画面には出さない', async () => {
  const { agents } = setup();
  const [c] = agents.createTask({ title: '作業', prompt: '保存ボタンを直す [checklist]', agent: 'claude' });
  agents.start(c.id);
  await waitFor(() => c.status === 'review');
  const cl = c.doneChecklist;
  assert.ok(cl, 'チェックリストが載る');
  assert.strictEqual(cl.final, true);
  assert.deepStrictEqual(cl.items.map((x) => [x.text, x.status]), [
    ['ボタンを押すと保存される', 'met'],
    ['既存のテストがすべて通る', 'met'],
    ['スマホの画面でも崩れない', 'unverified'],
  ]);
  assert.strictEqual(cl.items[0].evidence, 'test/save.test.js の「保存できる」');
  const texts = c.logs.filter((l) => l.kind === 'text').map((l) => l.text);
  // 返事の本文は残し、ブロックは画面に出さない
  assert.ok(texts.includes('直しました。'), texts.join('\n---\n').slice(-300));
  const logs = c.logs.map((l) => l.text).join('\n');
  assert.match(logs, /完了の条件: 満たした 2 \/ 未確認 1（全 3 項目）/);
});
