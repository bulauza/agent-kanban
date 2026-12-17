// リポジトリの「学んだこと」メモ（.worktree-kanban/notes.md）: 完了・差し戻しで提案してもらい、承認したものを足して次のタスクに渡す
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { Store } = require('../src/store');
const { AgentManager } = require('../src/agent');
const Learnings = require('../src/learnings');

const FAKE_CLAUDE = path.join(__dirname, 'fake-claude.js');

function setup(extra = {}) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'worktree-kanban-learn-'));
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
  return { tmp, repo, store, agents, g };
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

test('learnings: 返事から箇条書きを取り出す（「なし」・前置き・重なりは使わない、3件まで）', () => {
  assert.deepStrictEqual(Learnings.parseLearnings('なし'), []);
  assert.deepStrictEqual(Learnings.parseLearnings('- なし'), []);
  const text = ['次のとおりです。', '- テストは npm run test:unit で動かす', '* e2e は遅いので使わない', '- テストは npm run test:unit で動かす。', '1. 文言は locales にも足す', '- 4件目'].join('\n');
  assert.deepStrictEqual(Learnings.parseLearnings(text), ['テストは npm run test:unit で動かす', 'e2e は遅いので使わない', '文言は locales にも足す']);
  const long = Learnings.parseLearnings(`- ${'あ'.repeat(500)}`)[0];
  assert.strictEqual(long.length, Learnings.MAX_ITEM_CHARS);
});

test('learnings: notes.md に足す（なければ見出し付きで作る。同じことは足さない）と、指示に添える', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'worktree-kanban-notes-'));
  assert.strictEqual(Learnings.readNotes(dir), '');
  assert.strictEqual(Learnings.withNotes('指示', ''), '指示');
  assert.deepStrictEqual(Learnings.appendNotes(dir, ['テストは npm test', '  - lint も通す  ']), ['テストは npm test', 'lint も通す']);
  assert.deepStrictEqual(Learnings.appendNotes(dir, ['テストは npm test。', '型は tsc で確かめる']), ['型は tsc で確かめる']);
  const text = fs.readFileSync(path.join(dir, '.worktree-kanban', 'notes.md'), 'utf8');
  assert.match(text, /^# このリポジトリで学んだこと\n/);
  assert.match(text, /\n\n- テストは npm test\n- lint も通す\n- 型は tsc で確かめる\n$/);
  assert.deepStrictEqual(Learnings.noteItems(text), ['テストは npm test', 'lint も通す', '型は tsc で確かめる']);
  const p = Learnings.withNotes('元の指示', text);
  assert.match(p, /^## このリポジトリで学んだこと（\.worktree-kanban\/notes\.md）/);
  assert.match(p, /- lint も通す/);
  assert.ok(p.endsWith('元の指示'));
});

test('差し戻すと提案が出て、承認すると notes.md に足し、次のタスクの最初の指示に添える', async (t) => {
  process.env.FAKE_LEARN = '- テストは npm run test:unit で動かす\n- 画面の文言は locales にも足す';
  t.after(() => delete process.env.FAKE_LEARN);
  const { agents, store, repo } = setup();
  const [c] = agents.createTask({ title: '作業', prompt: '作業をする', agent: 'claude' });
  agents.start(c.id);
  await waitFor(() => c.status === 'review');
  assert.ok(!c.learnings, '最初のレビュー待ちでは提案しない');
  agents.send(c.id, 'テストが通っていません。npm run test:unit で確かめてください');
  await waitFor(() => (c.learnings || []).length === 2 && c.status === 'review');
  assert.deepStrictEqual(c.learnings.map((x) => [x.text, x.reason, x.state]), [
    ['テストは npm run test:unit で動かす', 'sendback', 'pending'],
    ['画面の文言は locales にも足す', 'sendback', 'pending'],
  ]);
  assert.ok(store.notifications.some((n) => n.cardId === c.id && n.kind === 'learn'));
  // 1件は文を直して承認、1件は見送る
  const [a, b] = c.learnings;
  const r = agents.settleLearnings(c.id, [a.id], { texts: { [a.id]: 'テストは npm run test:unit（e2e は使わない）' } });
  assert.deepStrictEqual(r.added, ['テストは npm run test:unit（e2e は使わない）']);
  agents.settleLearnings(c.id, [b.id], { approve: false });
  assert.deepStrictEqual(c.learnings.map((x) => x.state), ['added', 'dismissed']);
  assert.throws(() => agents.settleLearnings(c.id), /承認待ちの提案がありません/);
  const notes = fs.readFileSync(path.join(repo, '.worktree-kanban', 'notes.md'), 'utf8');
  assert.match(notes, /- テストは npm run test:unit（e2e は使わない）\n$/);
  assert.doesNotMatch(notes, /locales/);
  // 次のタスクの最初の指示に添える（設定で切ったら添えない）
  const [next] = agents.createTask({ title: '次の作業', prompt: '次の作業をする', agent: 'claude' });
  assert.match(agents.firstPrompt(next), /このリポジトリで学んだこと[\s\S]*e2e は使わない[\s\S]*次の作業をする/);
  store.setRepoSettings(repo, { learnNotes: false });
  assert.doesNotMatch(agents.firstPrompt(next), /このリポジトリで学んだこと/);
});

test('完了したときも提案してもらう。「なし」なら何も出さず、設定で切れば頼まない', async () => {
  const { agents, store, repo } = setup();
  const [c] = agents.createTask({ title: '作業', prompt: '作業をする', agent: 'claude' });
  agents.start(c.id);
  await waitFor(() => c.status === 'review');
  // 「なし」の返事: 提案は出ない
  assert.deepStrictEqual(await agents.proposeLearnings(c, 'done'), []);
  assert.ok(!c.learnings);
  process.env.FAKE_LEARN = '- マージ前に npm run lint を通す';
  try {
    assert.deepStrictEqual(await agents.proposeLearnings(c, 'done'), ['マージ前に npm run lint を通す']);
    // すでに出ている提案と同じことは、もう一度は出さない
    assert.deepStrictEqual(await agents.proposeLearnings(c, 'done'), []);
    store.setRepoSettings(repo, { learnNotes: false });
    assert.deepStrictEqual(await agents.proposeLearnings(c, 'done'), []);
  } finally {
    delete process.env.FAKE_LEARN;
  }
  assert.strictEqual(c.learnings.length, 1);
  assert.strictEqual(c.learnings[0].reason, 'done');
});
