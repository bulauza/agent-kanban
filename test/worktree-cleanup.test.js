// 古い worktree の片付け: 大きさ（node_modules を含む）の数え方・種類の見分け方・まとめて消す
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const WC = require('../src/worktree-cleanup');
const { Store } = require('../src/store');
const { AgentManager } = require('../src/agent');
const git = require('../src/git');
const I18n = require('../renderer/i18n.js');

const DAY = 24 * 60 * 60 * 1000;

test('dirUsage: node_modules を別に数え、シンボリックリンクはたどらず、ハードリンクは1回だけ数える', { skip: process.platform === 'win32' }, async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'worktree-kanban-wc-'));
  try {
    const dir = path.join(tmp, 'wt');
    fs.mkdirSync(path.join(dir, 'node_modules', 'a'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'packages', 'x', 'node_modules'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'src.js'), Buffer.alloc(100 * 1024));
    fs.writeFileSync(path.join(dir, 'node_modules', 'a', 'big.js'), Buffer.alloc(400 * 1024));
    fs.writeFileSync(path.join(dir, 'packages', 'x', 'node_modules', 'n.js'), Buffer.alloc(200 * 1024));
    fs.linkSync(path.join(dir, 'node_modules', 'a', 'big.js'), path.join(dir, 'node_modules', 'a', 'same.js'));
    const outside = path.join(tmp, 'outside');
    fs.mkdirSync(outside);
    fs.writeFileSync(path.join(outside, 'huge'), Buffer.alloc(1024 * 1024));
    fs.symlinkSync(outside, path.join(dir, 'link'));

    const u = await WC.dirUsage(dir);
    const kb = (n) => n / 1024;
    assert.ok(kb(u.bytes) >= 700 && kb(u.bytes) < 1000, `bytes ${kb(u.bytes)}KB`);
    assert.ok(kb(u.nodeModules) >= 600 && kb(u.nodeModules) < 800, `nodeModules ${kb(u.nodeModules)}KB`);
    assert.ok(u.nodeModules < u.bytes);
    assert.deepStrictEqual(await WC.dirUsage(path.join(tmp, 'nope')), { bytes: 0, nodeModules: 0, files: 0 });
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('classify: 完了・放置・タスクなし・アプリの外・作業中を見分ける', () => {
  const now = 100 * DAY;
  const old = now - 10 * DAY;
  assert.strictEqual(WC.classify({ card: null, inStore: true }), 'orphan');
  assert.strictEqual(WC.classify({ card: null, inStore: false }), 'external');
  assert.strictEqual(WC.classify({ card: { status: 'done' }, now }), 'done');
  assert.strictEqual(WC.classify({ card: { status: 'done', afterDone: true }, now }), 'active');
  assert.strictEqual(WC.classify({ card: { status: 'review', finishedAt: old }, now }), 'stale');
  assert.strictEqual(WC.classify({ card: { status: 'failed', logs: [{ t: old }] }, now }), 'stale');
  assert.strictEqual(WC.classify({ card: { status: 'review', finishedAt: old }, now, staleDays: 30 }), 'active');
  assert.strictEqual(WC.classify({ card: { status: 'review', finishedAt: now - DAY }, now }), 'active');
  assert.strictEqual(WC.classify({ card: { status: 'review', finishedAt: old, conflict: {} }, now }), 'active');
  assert.strictEqual(WC.classify({ card: { status: 'review', finishedAt: old, logs: [{ t: now - 1000 }] }, now }), 'active');
  assert.strictEqual(WC.classify({ card: { status: 'done' }, busy: true, now }), 'active');
  assert.strictEqual(WC.classify({ card: { status: 'done' }, related: true, now }), 'active');
});

function setup() {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'worktree-kanban-wc-')));
  const repo = path.join(tmp, 'repo');
  fs.mkdirSync(repo);
  const g = (cwd, ...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { cwd }).toString().trim();
  g(repo, 'init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(repo, '.gitignore'), 'node_modules/\n');
  fs.writeFileSync(path.join(repo, 'README.md'), 'hello\n');
  g(repo, 'add', '.');
  g(repo, 'commit', '-qm', 'init');
  g(repo, 'config', 'user.name', 't');
  g(repo, 'config', 'user.email', 't@t');
  const base = g(repo, 'rev-parse', 'HEAD');
  const store = new Store(path.join(tmp, 'data', 'board.json'));
  Object.assign(store.settings, { repoPath: repo, maxParallel: 1, specCheck: false });
  const agents = new AgentManager(store, { mcpScript: path.join(__dirname, '..', 'src', 'permission-mcp.js'), mcpDir: path.join(tmp, 'data', 'mcp'), nodeBin: process.execPath });
  const wtDir = path.join(tmp, 'repo.worktrees');
  const addCard = async (id, fields, files = {}) => {
    const wt = path.join(wtDir, id);
    await git.addWorktree(repo, wt, `agent/${id}`, base);
    for (const [f, body] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(wt, f)), { recursive: true });
      fs.writeFileSync(path.join(wt, f), body);
    }
    const c = { id, title: `task ${id}`, prompt: '', repoPath: repo, worktreePath: wt, branch: `agent/${id}`, baseBranch: 'main', baseCommit: base, logs: [], createdAt: Date.now() - 40 * DAY, ...fields };
    store.cards.push(c);
    return c;
  };
  return { tmp, repo, store, agents, g, base, wtDir, addCard };
}

test('worktreeUsage / cleanupWorktrees: 一覧して大きさを出し、選んだものだけ消す。ブランチと未コミットの変更は残す', async () => {
  const s = setup();
  try {
    const now = Date.now();
    const done = await s.addCard('done1', { status: 'done', completedAt: now }, { 'node_modules/pkg/index.js': Buffer.alloc(300 * 1024) });
    const stale = await s.addCard('stale1', { status: 'review', finishedAt: now - 30 * DAY }, { 'work.txt': 'wip\n' });
    const fresh = await s.addCard('fresh1', { status: 'review', finishedAt: now });
    // タスクのない worktree（カードを消したのに残ったもの）と、git に登録されていないフォルダ
    await git.addWorktree(s.repo, path.join(s.wtDir, 'lost'), 'agent/lost', s.base);
    fs.mkdirSync(path.join(s.wtDir, '_merge-x-1'));
    fs.writeFileSync(path.join(s.wtDir, '_merge-x-1', 'f'), 'x');

    const u = await s.agents.worktreeUsage();
    assert.strictEqual(u.repos.length, 1);
    const by = Object.fromEntries(u.repos[0].items.map((x) => [path.basename(x.path), x]));
    assert.deepStrictEqual(Object.keys(by).sort(), ['_merge-x-1', 'done1', 'fresh1', 'lost', 'stale1']);
    assert.strictEqual(by.done1.kind, 'done');
    assert.strictEqual(by.stale1.kind, 'stale');
    assert.strictEqual(by.fresh1.kind, 'active');
    assert.strictEqual(by.lost.kind, 'orphan');
    assert.strictEqual(by['_merge-x-1'].kind, 'orphan');
    assert.strictEqual(by['_merge-x-1'].registered, false);
    assert.strictEqual(by.stale1.dirty, true);
    assert.strictEqual(by.done1.cardId, 'done1');
    assert.ok(by.done1.nodeModules >= 300 * 1024, `nodeModules ${by.done1.nodeModules}`);
    assert.ok(by.done1.bytes > by.done1.nodeModules);
    assert.strictEqual(u.bytes, u.repos[0].items.reduce((n, x) => n + x.bytes, 0));
    // 放置の日数を延ばすと、放置ではなくなる
    const longer = await s.agents.worktreeUsage({ sizes: false, staleDays: 60 });
    assert.strictEqual(longer.repos[0].items.find((x) => x.cardId === 'stale1').kind, 'active');

    const r = await s.agents.cleanupWorktrees([done.worktreePath, stale.worktreePath, fresh.worktreePath, by.lost.path, by['_merge-x-1'].path, '/nope/wt']);
    assert.deepStrictEqual(r.removed.map((p) => path.basename(p)).sort(), ['_merge-x-1', 'done1', 'lost', 'stale1']);
    assert.deepStrictEqual(r.skipped.map((x) => path.basename(x.path)).sort(), ['fresh1', 'wt']);

    for (const n of ['done1', 'stale1', 'lost', '_merge-x-1']) assert.ok(!fs.existsSync(path.join(s.wtDir, n)), n);
    assert.ok(fs.existsSync(path.join(s.wtDir, 'fresh1')));
    // ブランチは残し、放置していたタスクの未コミットの変更はブランチにコミットしてある
    const branches = s.g(s.repo, 'branch', '--format=%(refname:short)').split('\n');
    for (const b of ['agent/done1', 'agent/stale1', 'agent/lost', 'agent/fresh1']) assert.ok(branches.includes(b), b);
    assert.strictEqual(s.g(s.repo, 'show', 'agent/stale1:work.txt'), 'wip');
    // カードは worktree なしの完了にする
    const sc = s.store.card('stale1');
    assert.strictEqual(sc.worktreePath, null);
    assert.strictEqual(sc.status, 'done');
    assert.ok(sc.manualDone);
    assert.match(sc.finalDiff, /work\.txt/);
    assert.strictEqual(s.store.card('done1').worktreePath, null);
    assert.strictEqual(s.store.card('fresh1').status, 'review');
    const after = await s.agents.worktreeUsage({ sizes: false });
    assert.deepStrictEqual(after.repos[0].items.map((x) => path.basename(x.path)), ['fresh1']);
  } finally {
    fs.rmSync(s.tmp, { recursive: true, force: true });
  }
});

test('cleanupWorktrees: 実行中のタスクと、マージの途中の worktree は消さない', async () => {
  const s = setup();
  try {
    const running = await s.addCard('run1', { status: 'running' });
    const done = await s.addCard('done2', { status: 'done' });
    fs.writeFileSync(path.join(s.repo, '.git', 'worktrees', 'done2', 'MERGE_HEAD'), s.base + '\n');
    const r = await s.agents.cleanupWorktrees([running.worktreePath, done.worktreePath]);
    assert.deepStrictEqual(r.removed, []);
    assert.strictEqual(r.skipped.length, 2);
    assert.ok(fs.existsSync(running.worktreePath));
    assert.ok(fs.existsSync(done.worktreePath));
  } finally {
    fs.rmSync(s.tmp, { recursive: true, force: true });
  }
});

test('worktree の片付けの言葉は、4言語とも訳があり、差し込みが一致する', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'locales', 'worktrees.js'), 'utf8');
  const keys = [...src.matchAll(/^ {2}("(?:\\.|[^"\\])*"): \{/gm)].map((m) => JSON.parse(m[1]));
  assert.ok(keys.length > 20);
  const names = (x) => [...String(x).matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort().join();
  try {
    for (const key of keys) {
      for (const lang of ['en', 'es', 'fr', 'zh']) {
        assert.strictEqual(I18n.has(key, lang), true, `${lang}: ${key}`);
        I18n.setLanguage(lang);
        assert.strictEqual(names(I18n.tr(key)), names(key), `${lang}: ${key}`);
      }
      I18n.setLanguage('ja');
    }
  } finally {
    I18n.setLanguage('ja');
  }
  const html = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'index.html'), 'utf8');
  assert.ok(html.indexOf('locales/worktrees.js') < html.indexOf('renderer.js'));
  assert.match(html, /id="worktreesBtn"/);
});
