// 同じファイルを触っているタスクの衝突予告（マージ前・作業中）
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const Overlap = require('../src/overlap');
const { Store } = require('../src/store');
const { AgentManager } = require('../src/agent');

const FAKE = path.join(__dirname, 'fake-claude.js');

function waitFor(pred, ms = 10000) {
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

const AUTH = ['function login(user) {', '  return user;', '}', '', 'function logout(user) {', '  return null;', '}', '', 'const VERSION = 1;', ''].join('\n');

function setup() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'worktree-kanban-overlap-'));
  const repo = path.join(tmp, 'repo');
  fs.mkdirSync(repo);
  const g = (...a) => execFileSync('git', a, { cwd: repo });
  g('init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(repo, 'README.md'), 'hello\n');
  fs.writeFileSync(path.join(repo, 'auth.js'), AUTH);
  fs.writeFileSync(path.join(repo, 'util.js'), 'function a() {\n  return 1;\n}\n');
  g('add', '.');
  g('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'init');
  const fakeBin = path.join(tmp, 'claude');
  fs.writeFileSync(fakeBin, `#!/bin/sh\nexec "${process.execPath}" "${FAKE}" "$@"\n`, { mode: 0o755 });
  const store = new Store(path.join(tmp, 'data', 'board.json'));
  Object.assign(store.settings, { repoPath: repo, claudePath: fakeBin, maxParallel: 3, permissionMode: 'bypassPermissions' });
  const agents = new AgentManager(store, { mcpScript: path.join(__dirname, '..', 'src', 'permission-mcp.js'), mcpDir: path.join(tmp, 'data', 'mcp'), nodeBin: process.execPath });
  return { tmp, repo, store, agents };
}

const edit = (dir, file, from, to) => {
  const p = path.join(dir, file);
  fs.writeFileSync(p, fs.readFileSync(p, 'utf8').replace(from, to));
};
const commitAll = (dir, msg) => {
  execFileSync('git', ['add', '-A'], { cwd: dir });
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', msg], { cwd: dir });
};

test('ハンクの見出しから関数名を取り出す', () => {
  assert.strictEqual(Overlap.funcName('function login(user) {'), 'login');
  assert.strictEqual(Overlap.funcName('async function* gen() {'), 'gen');
  assert.strictEqual(Overlap.funcName('  def save(self, x):'), 'save');
  assert.strictEqual(Overlap.funcName('func (s *Server) Handle(w http.ResponseWriter) {'), 'Handle');
  assert.strictEqual(Overlap.funcName('const onClick = async (e) => {'), 'onClick');
  assert.strictEqual(Overlap.funcName('  render() {'), 'render');
  assert.strictEqual(Overlap.funcName('class Store {'), 'Store');
  assert.strictEqual(Overlap.funcName('class Store extends Base {'), 'Store');
  assert.strictEqual(Overlap.funcName('static int count_items(struct list *l)'), 'count_items');
  assert.strictEqual(Overlap.funcName('  if (x) {'), null);
  assert.strictEqual(Overlap.funcName(''), null);
});

test('差分から触っているファイル・関数を取り出し、2つのタスクの重なりを出す', () => {
  const a = Overlap.touchesFromDiff(
    [
      'diff --git a/src/auth.js b/src/auth.js',
      '--- a/src/auth.js',
      '+++ b/src/auth.js',
      '@@ -2 +2 @@ function login(user) {',
      '-  return user;',
      '+  return check(user);',
      '@@ -6 +6 @@ function logout(user) {',
      'diff --git a/old.txt b/old.txt',
      '--- a/old.txt',
      '+++ /dev/null',
      '@@ -1 +0,0 @@',
      'diff --git a/new.md b/new.md',
      '--- /dev/null',
      '+++ b/new.md',
    ].join('\n'),
  );
  assert.deepStrictEqual([...a.keys()], ['src/auth.js', 'old.txt', 'new.md']);
  assert.deepStrictEqual([...a.get('src/auth.js')], ['login', 'logout']);
  const b = { 'src/auth.js': ['login', 'register'], 'new.md': [], 'other.js': ['x'] };
  const o = Overlap.overlapOf(a, b);
  assert.deepStrictEqual(o, [
    { file: 'src/auth.js', funcs: ['login'] },
    { file: 'new.md', funcs: [] },
  ]);
  assert.deepStrictEqual(Overlap.overlapOf(a, { 'z.js': [] }), []);
  // 「そのまま続ける」のあとは、ファイルが増えたときだけ出し直す
  const key = Overlap.filesKey(o);
  assert.strictEqual(Overlap.grewSince(o, key), false);
  assert.strictEqual(Overlap.grewSince([...o, { file: 'c.js', funcs: [] }], key), true);
  assert.strictEqual(Overlap.grewSince(o, undefined), true);
});

test('Issue があれば #15、なければタイトルで相手を指す', () => {
  assert.strictEqual(Overlap.labelOf({ title: '#15 ログイン', issue: { number: 15 } }), '#15');
  assert.strictEqual(Overlap.labelOf({ title: 'ログイン画面を直す' }), '「ログイン画面を直す」');
  assert.match(Overlap.continuePrompt({ title: 'x', issue: { number: 15 } }, 'main', true), /#15 が `main` にマージされた[\s\S]*git merge main/);
  assert.doesNotMatch(Overlap.continuePrompt(null, 'main', false), /git merge/);
});

test('走っているタスクどうしで同じファイル・関数を触ったら両方のカードに出し、待たせる・そのまま続けるを選べる', async () => {
  const { repo, store, agents } = setup();
  const a = agents.createCard({ title: 'a', prompt: 'a' });
  const b = agents.createCard({ title: 'b', prompt: 'b' });
  const c = agents.createCard({ title: 'c', prompt: 'c' });
  for (const x of [a, b, c]) agents.start(x.id);
  await waitFor(() => [a, b, c].every((x) => x.status === 'review'));

  // それぞれ別のファイルを書いているだけなら、重ならない
  await agents.checkOverlaps();
  assert.ok(!a.overlaps && !b.overlaps && !c.overlaps);

  // a は未コミットで、b はコミットして、auth.js の login() を変える。c は util.js だけ
  edit(a.worktreePath, 'auth.js', '  return user;', '  return user.trim();');
  edit(b.worktreePath, 'auth.js', '  return user;', '  return String(user);');
  commitAll(b.worktreePath, 'b login');
  edit(c.worktreePath, 'util.js', 'return 1', 'return 2');
  await agents.checkOverlaps();
  assert.strictEqual(a.overlaps.length, 1);
  assert.strictEqual(a.overlaps[0].with, b.id);
  assert.deepStrictEqual(a.overlaps[0].files, [{ file: 'auth.js', funcs: ['login'] }]);
  assert.strictEqual(b.overlaps[0].with, a.id);
  assert.ok(!c.overlaps, '重ならないタスクには出さない');
  const notes = store.notifications.filter((n) => n.kind === 'overlap');
  assert.deepStrictEqual(notes.map((n) => n.cardId).sort(), [a.id, b.id].sort(), '両方のカードに1回ずつ知らせる');
  assert.match(notes.find((n) => n.cardId === a.id).body, /「b」 と auth\.js の login\(\) が重なっています/);

  // もう一度確かめても、同じ重なりなら知らせ直さない
  await agents.checkOverlaps();
  assert.strictEqual(store.notifications.filter((n) => n.kind === 'overlap').length, 2);

  // そのまま続ける: 両方のカードで隠す。重なるファイルが増えたら、また出す
  agents.continueOverlap(a.id, b.id);
  assert.ok(a.overlaps[0].acked && b.overlaps[0].acked);
  await agents.checkOverlaps();
  assert.ok(a.overlaps[0].acked, '同じ重なりなら隠したまま');
  edit(a.worktreePath, 'util.js', 'return 1', 'return 3');
  edit(b.worktreePath, 'util.js', 'return 1', 'return 4');
  await agents.checkOverlaps();
  const ab = a.overlaps.find((x) => x.with === b.id);
  assert.ok(!ab.acked, 'ファイルが増えたので出し直す');
  assert.deepStrictEqual(ab.files.map((f) => f.file).sort(), ['auth.js', 'util.js']);
  assert.ok(a.overlaps.some((x) => x.with === c.id) && c.overlaps.some((x) => x.with === a.id), 'util.js で c とも重なる');
  assert.ok(b.overlaps.some((x) => x.with === c.id), 'b と c も util.js で重なる');
  assert.strictEqual(store.notifications.filter((n) => n.kind === 'overlap').length, 8, 'a-b（増えた）・a-c・b-c を2枚ずつ');

  // 待たせる: a を b のマージ待ちにする。b をマージしたら、a は待つのをやめる
  assert.throws(() => agents.waitForOverlap(a.id, a.id));
  const r = agents.waitForOverlap(a.id, b.id);
  assert.deepStrictEqual(r, { waiting: true, stopped: false });
  assert.strictEqual(a.overlapHold.with, b.id);
  assert.throws(() => agents.waitForOverlap(b.id, a.id), /待たせ合い/);
  commitAll(a.worktreePath, 'a wip');
  await agents.merge(b.id, { target: 'main' });
  await waitFor(() => !a.overlapHold);
  assert.strictEqual(a.status, 'review', '止めていないので、動かさない');
  assert.ok(a.logs.some((l) => /「b」 が main にマージされたので、待つのをやめました/.test(l.text)));
  await agents.checkOverlaps();
  assert.ok(!(a.overlaps || []).some((x) => x.with === b.id), 'マージしたタスクとの重なりは消える');
  assert.ok(!b.overlaps);
  agents.unwatchOverlaps();
  void repo;
});

test('動いているタスクを待たせると止め、相手がマージされたら base を取り込む指示で続きを動かす', async () => {
  const { store, agents } = setup();
  const a = agents.createCard({ title: 'a', prompt: 'a' });
  const b = agents.createCard({ title: 'b', prompt: 'b' });
  agents.start(a.id);
  agents.start(b.id);
  await waitFor(() => a.status === 'review' && b.status === 'review');
  edit(a.worktreePath, 'auth.js', 'return null', 'return undefined');
  edit(b.worktreePath, 'auth.js', 'return null', 'return false');
  commitAll(b.worktreePath, 'b logout');
  await agents.checkOverlaps();
  assert.deepStrictEqual(a.overlaps[0].files, [{ file: 'auth.js', funcs: ['logout'] }]);

  process.env.FAKE_SLEEP = '3000';
  try {
    agents.send(a.id, 'もう少し直して');
    await waitFor(() => a.status === 'running' && agents.procs.has(a.id));
    const r = agents.waitForOverlap(a.id, b.id);
    assert.ok(r.stopped);
    await waitFor(() => a.status === 'review');
  } finally {
    delete process.env.FAKE_SLEEP;
  }
  assert.ok(a.overlapHold && a.overlapHold.stopped);
  assert.deepStrictEqual(a.overlapHold.files, ['auth.js']);

  await agents.merge(b.id, { target: 'main' });
  await waitFor(() => !a.overlapHold && a.status !== 'review');
  const sent = a.logs.filter((l) => l.kind === 'user').pop();
  assert.match(sent.text, /「b」 が `main` にマージされた/);
  assert.match(sent.text, /git merge main/);
  await waitFor(() => a.status === 'review');
  assert.ok(store.card(a.id));
});

test('相手を破棄したら、待っていたタスクは待つのをやめる。指示を送っても待つのをやめる', async () => {
  const { agents } = setup();
  const a = agents.createCard({ title: 'a', prompt: 'a' });
  const b = agents.createCard({ title: 'b', prompt: 'b' });
  const c = agents.createCard({ title: 'c', prompt: 'c' });
  for (const x of [a, b, c]) agents.start(x.id);
  await waitFor(() => [a, b, c].every((x) => x.status === 'review'));
  agents.waitForOverlap(a.id, b.id);
  await agents.discard(b.id);
  await agents.checkOverlaps();
  assert.strictEqual(a.overlapHold, null);
  assert.ok(a.logs.some((l) => /が終わったので、待つのをやめました/.test(l.text)));

  agents.waitForOverlap(a.id, c.id);
  agents.send(a.id, '続けて');
  assert.strictEqual(a.overlapHold, null, '自分で指示を送ったら、待たずに動かす');
  await waitFor(() => a.status === 'review');

  agents.waitForOverlap(c.id, a.id);
  const r = agents.releaseOverlapHold(c.id, { manual: true });
  assert.deepStrictEqual(r, { resumed: false });
  assert.throws(() => agents.releaseOverlapHold(c.id, { manual: true }), /待っていません/);

  // 待っているあいだに自分が完了したら、相手が終わっても動かさない
  agents.waitForOverlap(c.id, a.id);
  c.overlapHold.stopped = true;
  c.status = 'done';
  await agents.discard(a.id);
  await agents.checkOverlaps();
  assert.strictEqual(c.overlapHold, null);
  assert.strictEqual(c.status, 'done');
});
