// 人が worktree を直接直したところを見つけて、次の追加指示でエージェントに伝える（src/human-edits.js と AgentManager）
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const HumanEdits = require('../src/human-edits');
const { Store } = require('../src/store');
const { AgentManager } = require('../src/agent');

const FAKE = path.join(__dirname, 'fake-claude.js');

function repo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wtk-human-'));
  const g = (...a) => execFileSync('git', a, { cwd: dir }).toString();
  g('init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(dir, 'a.txt'), 'one\ntwo\nthree\n');
  fs.writeFileSync(path.join(dir, '.gitignore'), 'ignored/\n');
  g('add', '.');
  g('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'init');
  return { dir, g };
}

test('記録した時点からの変更（変更・追加・削除・未追跡）を見つけ、本物の index は変えない', async () => {
  const { dir, g } = repo();
  const base = await HumanEdits.snapshot(dir);
  assert.match(base.tree, /^[0-9a-f]{40,64}$/);
  assert.deepStrictEqual((await HumanEdits.diffSince(dir, base)).edits, null, '変わっていなければ null');
  fs.writeFileSync(path.join(dir, 'a.txt'), 'one\nTWO\nthree\n');
  fs.writeFileSync(path.join(dir, 'new.txt'), 'new\n');
  fs.mkdirSync(path.join(dir, 'ignored'));
  fs.writeFileSync(path.join(dir, 'ignored', 'x.txt'), 'x\n');
  fs.unlinkSync(path.join(dir, '.gitignore'));
  fs.writeFileSync(path.join(dir, '.gitignore'), 'ignored/\n'); // 同じ中身に戻した: 変更なし
  const { edits, now } = await HumanEdits.diffSince(dir, base);
  assert.deepStrictEqual(edits.files, [{ status: 'M', path: 'a.txt' }, { status: 'A', path: 'new.txt' }]);
  assert.match(edits.patch, /-two\n\+TWO/);
  assert.ok(!edits.truncated);
  assert.notStrictEqual(now.tree, base.tree);
  assert.strictEqual(g('status', '--porcelain'), ' M a.txt\n?? new.txt\n', '本物の index は変えない');
  assert.deepStrictEqual(fs.readdirSync(path.join(dir, '.git')).filter((f) => f.startsWith('wtk-human-')), [], '一時的な index は消す');
});

test('人がマージしたときは、取り込んだ変更を混ぜず、コミットしていない直しだけを伝える', async () => {
  const { dir, g } = repo();
  g('checkout', '-q', '-b', 'other');
  fs.writeFileSync(path.join(dir, 'b.txt'), 'from other\n');
  g('add', '.');
  g('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'other');
  g('checkout', '-q', 'main');
  fs.writeFileSync(path.join(dir, 'c.txt'), 'main side\n');
  g('add', '.');
  g('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'main');
  const base = await HumanEdits.snapshot(dir);
  g('-c', 'user.name=t', '-c', 'user.email=t@t', 'merge', '-q', '--no-edit', 'other');
  assert.strictEqual((await HumanEdits.diffSince(dir, base)).edits, null);
  fs.writeFileSync(path.join(dir, 'a.txt'), 'edited\n');
  assert.deepStrictEqual((await HumanEdits.diffSince(dir, base)).edits.files, [{ status: 'M', path: 'a.txt' }]);
});

test('取っておいた直しと新しい直しをまとめ、長い差分は切る', () => {
  const a = { files: [{ status: 'A', path: 'x' }], patch: 'p1\n', truncated: false };
  const b = { files: [{ status: 'M', path: 'x' }, { status: 'D', path: 'y' }], patch: 'p2\n', truncated: false };
  const m = HumanEdits.mergeHeld(a, b);
  assert.deepStrictEqual(m.files, [{ path: 'x', status: 'A' }, { status: 'D', path: 'y' }]);
  assert.strictEqual(m.patch, 'p1\np2\n');
  assert.strictEqual(HumanEdits.mergeHeld(null, b), b);
  assert.strictEqual(HumanEdits.mergeHeld(a, null), a);
  const big = HumanEdits.mergeHeld(a, { files: [], patch: 'z'.repeat(HumanEdits.MAX_PATCH), truncated: false });
  assert.strictEqual(big.patch.length, HumanEdits.MAX_PATCH);
  assert.ok(big.truncated);
});

test('エージェントへの文: ファイルと差分を伝え、上書きしないように頼む', () => {
  const text = HumanEdits.noteText({ files: [{ status: 'M', path: 'src/a.js' }], patch: 'diff --git a/src/a.js b/src/a.js\n-x\n+y\n', truncated: false });
  assert.match(text, /人がこのタスクの worktree を直接直しました/);
  assert.match(text, /- src\/a\.js（変更）/);
  assert.match(text, /```diff\ndiff --git a\/src\/a\.js b\/src\/a\.js\n-x\n\+y\n```/);
  assert.match(text, /元に戻したり書き換えたりせず/);
  assert.ok(text.endsWith('---\n\n'));
  // 差分に ``` があれば、囲みを変える
  assert.match(HumanEdits.noteText({ files: [{ status: 'M', path: 'r.md' }], patch: '+```js\n', truncated: true }), /~~~~diff[\s\S]*~~~~\n（差分が長いので途中までです/);
  assert.strictEqual(HumanEdits.noteText(null), '');
});

function waitFor(pred, ms = 10000) {
  return new Promise((resolve, reject) => {
    const t0 = Date.now();
    const iv = setInterval(() => {
      if (pred()) {
        clearInterval(iv);
        resolve();
      } else if (Date.now() - t0 > ms) {
        clearInterval(iv);
        reject(new Error('timeout'));
      }
    }, 20);
  });
}

function setupAgents() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wtk-human-agent-'));
  const dir = path.join(tmp, 'repo');
  fs.mkdirSync(dir);
  const g = (...a) => execFileSync('git', a, { cwd: dir }).toString();
  g('init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(dir, 'README.md'), 'hello\n');
  g('add', '.');
  g('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'init');
  const fakeBin = path.join(tmp, 'claude');
  fs.writeFileSync(fakeBin, `#!/bin/sh\nexec "${process.execPath}" "${FAKE}" "$@"\n`, { mode: 0o755 });
  const store = new Store(path.join(tmp, 'data', 'board.json'));
  Object.assign(store.settings, { repoPath: dir, claudePath: fakeBin, maxParallel: 1, permissionMode: 'bypassPermissions' });
  const agents = new AgentManager(store, { mcpScript: path.join(__dirname, '..', 'src', 'permission-mcp.js'), mcpDir: path.join(tmp, 'data', 'mcp'), nodeBin: process.execPath });
  return { store, agents, g };
}

// fake-claude は受け取った指示を out-*.txt に書く。いちばん新しいもの
function lastPrompt(wt, before) {
  const files = fs.readdirSync(wt).filter((f) => /^out-.*\.txt$/.test(f) && !before.includes(f));
  assert.strictEqual(files.length, 1);
  return fs.readFileSync(path.join(wt, files[0]), 'utf8');
}

test('エージェントのあとに人が worktree を直すと、次の追加指示の前に直したファイルと差分を添えて伝える', { skip: process.platform === 'win32' }, async () => {
  const { agents, store } = setupAgents();
  const c = agents.createCard({ title: 'human', prompt: '作って' });
  agents.start(c.id);
  await waitFor(() => c.status === 'review');
  assert.ok(c.humanBase && c.humanBase.tree, '実行のあとに worktree を記録する');
  assert.ok(!('humanEditsHeld' in (agents.publicCards().find((x) => x.id === c.id) || {})));

  // 直さずに追加指示: 何も添えない
  let before = fs.readdirSync(c.worktreePath);
  agents.send(c.id, '続けて');
  await waitFor(() => c.status === 'review');
  let sent = lastPrompt(c.worktreePath, before);
  assert.ok(!/人がこのタスクの worktree を直接直しました/.test(sent));

  // 人が直す（コミットしたものと、していないもの）
  fs.writeFileSync(path.join(c.worktreePath, 'README.md'), 'hello\nby human\n');
  fs.writeFileSync(path.join(c.worktreePath, 'note.txt'), 'memo\n');
  before = fs.readdirSync(c.worktreePath);
  agents.send(c.id, 'もう少し直して');
  await waitFor(() => c.status === 'review');
  sent = lastPrompt(c.worktreePath, before);
  assert.match(sent, /人がこのタスクの worktree を直接直しました/);
  assert.match(sent, /- README\.md（変更）/);
  assert.match(sent, /- note\.txt（追加）/);
  assert.match(sent, /\+by human/);
  assert.match(sent, /---\n\n[\s\S]*もう少し直して/);
  assert.ok(c.logs.some((l) => l.kind === 'system' && /人が worktree で直したところをエージェントに伝えます（2 件のファイル: README\.md, note\.txt）/.test(l.text)));
  // ログのユーザーの指示には、お知らせを混ぜない
  assert.strictEqual(c.logs.filter((l) => l.kind === 'user').pop().text, 'もう少し直して');

  // 一度伝えたら、次はもう伝えない
  before = fs.readdirSync(c.worktreePath);
  agents.send(c.id, 'ありがとう');
  await waitFor(() => c.status === 'review');
  assert.ok(!/直接直しました/.test(lastPrompt(c.worktreePath, before)));
  store.save();
});

test('ベースに追いついて取り込んだ変更は伝えず、その前の人の直しは取っておいて伝える', { skip: process.platform === 'win32' }, async () => {
  const { agents, g } = setupAgents();
  const c = agents.createCard({ title: 'catch up', prompt: '作って' });
  agents.start(c.id);
  await waitFor(() => c.status === 'review');
  // 人が直す → ベースが進む → 追いつく
  fs.writeFileSync(path.join(c.worktreePath, 'README.md'), 'hello\nhuman before catch-up\n');
  fs.writeFileSync(path.join(agents.store.settings.repoPath, 'base.txt'), 'from base\n');
  g('add', 'base.txt');
  g('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'base moves');
  const r = await agents.catchUpBase(c.id, 'merge');
  assert.ok(r && !r.upToDate);
  await waitFor(() => !c.conflict && c.status === 'review');
  assert.ok(fs.existsSync(path.join(c.worktreePath, 'base.txt')), '追いついた');
  const before = fs.readdirSync(c.worktreePath);
  agents.send(c.id, '続けて');
  await waitFor(() => c.status === 'review');
  const sent = lastPrompt(c.worktreePath, before);
  assert.match(sent, /- README\.md（変更）/);
  assert.match(sent, /\+human before catch-up/);
  assert.ok(!/base\.txt/.test(sent), '取り込んだベースの変更は人の直しにしない');
});
