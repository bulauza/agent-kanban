// 画面の比較（変更の前と後を並べる）: src/visual-compare.js
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { VisualCompare, parsePages, cleanLoginPath, diffBitmaps, formatRatio, summaryText, passwordSecret } = require('../src/visual-compare');
const { pickRepoSettings, REPO_SETTING_KEYS, SHARED_KEYS } = require('../src/store');
const CompareView = require('../renderer/compare-view');
const I18n = require('../renderer/i18n');

const bitmap = (width, height, rgb = [255, 255, 255]) => {
  const data = Buffer.alloc(width * height * 4);
  for (let i = 0; i < width * height; i++) data.set([rgb[2], rgb[1], rgb[0], 255], i * 4);
  return { width, height, data };
};

test('撮るページ: 1行に1つ。/ を補い、URL はパスだけ、重なり・空行・コメントは除く。空なら /', () => {
  assert.deepStrictEqual(parsePages(''), ['/']);
  assert.deepStrictEqual(parsePages('settings\n/\n\n# memo\n/settings\nhttp://localhost:3000/a?b=1'), ['/settings', '/', '/a?b=1']);
  assert.deepStrictEqual(parsePages('/a b\n/<x>'), ['/']);
  assert.strictEqual(parsePages(Array.from({ length: 20 }, (_, i) => `/p${i}`).join('\n')).length, 10);
  assert.strictEqual(cleanLoginPath(''), '');
  assert.strictEqual(cleanLoginPath('login'), '/login');
});

test('画素の比較: 同じなら 0、違うところだけ数え、大きさが違うときははみ出た分も違いにする', () => {
  const a = bitmap(4, 2);
  const same = diffBitmaps(a, bitmap(4, 2));
  assert.strictEqual(same.changed, 0);
  assert.strictEqual(same.ratio, 0);
  assert.strictEqual(same.data.length, 4 * 2 * 4);
  // 少しの色の差（にじみ）は同じとみなす
  assert.strictEqual(diffBitmaps(a, bitmap(4, 2, [250, 250, 250])).changed, 0);
  const b = bitmap(4, 2);
  b.data.set([0, 0, 0, 255], 0); // 左上の1画素を黒に
  const d = diffBitmaps(a, b);
  assert.strictEqual(d.changed, 1);
  assert.strictEqual(d.ratio, 1 / 8);
  assert.deepStrictEqual([...d.data.subarray(0, 4)], [40, 40, 235, 255]); // 赤（BGRA）
  const taller = diffBitmaps(a, bitmap(4, 3));
  assert.deepStrictEqual([taller.width, taller.height, taller.changed], [4, 3, 4]);
});

test('違いの割合とまとめの文', () => {
  assert.strictEqual(formatRatio(0), '0%');
  assert.strictEqual(formatRatio(0.00001), '<0.01%');
  assert.strictEqual(formatRatio(0.042), '4.2%');
  assert.strictEqual(formatRatio(0.5), '50%');
  assert.strictEqual(CompareView.ratioText(0.042), '4.2%');
  const s = summaryText({ pages: [{ path: '/', changed: true, ratio: 0.1 }, { path: '/b', changed: false, ratio: 0 }, { path: '/c', error: 'x' }] });
  assert.match(s, /3 ページのうち 1 ページに違いがあります/);
  assert.match(s, /- \/: 違い 10%/);
  assert.match(s, /- \/b: 違いなし/);
  assert.match(s, /- \/c: 撮れませんでした（x）/);
  assert.match(summaryText({ pages: [{ path: '/', changed: false }] }), /1 ページとも/);
});

test('設定: プロジェクトごとの項目で、初期値は OFF・ページは /。チームで共有できる', () => {
  for (const k of ['visualCompare', 'visualComparePages', 'visualCompareLoginPath', 'visualCompareUsername']) {
    assert.ok(REPO_SETTING_KEYS.includes(k), k);
    assert.ok(SHARED_KEYS.includes(k), k);
  }
  const d = pickRepoSettings({});
  assert.strictEqual(d.visualCompare, false);
  assert.strictEqual(d.visualComparePages, '/');
  const rs = pickRepoSettings({ visualCompare: 'yes', visualComparePages: ' /a\r\n/b ', visualCompareUsername: 5 });
  assert.strictEqual(rs.visualCompare, false); // true だけを ON にする
  assert.strictEqual(rs.visualComparePages, '/a\n/b');
  assert.strictEqual(rs.visualCompareUsername, '');
});

test('画面のタブ: 設定が ON のときか、前の結果があるときだけ出す。状態の文', () => {
  assert.strictEqual(CompareView.visible({ worktreePath: '/w' }, { visualCompare: false }), false);
  assert.strictEqual(CompareView.visible({ worktreePath: '/w' }, { visualCompare: true }), true);
  assert.strictEqual(CompareView.visible({ worktreePath: '/w', visualCompare: { state: 'done' } }, {}), true);
  assert.strictEqual(CompareView.visible({ kind: 'chat' }, { visualCompare: true }), false);
  assert.match(CompareView.statusText(null), /まだ撮っていません/);
  assert.match(CompareView.statusText({ state: 'failed', error: 'E' }), /E/);
  assert.match(CompareView.statusText({ state: 'done', pages: [{ changed: true }, {}] }), /2 ページのうち 1 ページ/);
});

test('新しい文言は4言語の訳がある', () => {
  const keys = ['画面の比較', '撮り直す', '変更前（ベース）', '変更後（このタスク）', '違い {ratio}', 'パスワードを消す'];
  for (const k of keys) for (const l of ['en', 'es', 'fr', 'zh']) assert.ok(I18n.has(k, l), `${l}: ${k}`);
});

// ---------- VisualCompare（git・開発サーバー・撮影は差し替える／実物を使う） ----------

function fakeSecrets() {
  const m = new Map();
  return { available: () => true, has: (k) => m.has(k), get: (k) => m.get(k) || '', set: (k, v) => m.set(k, v), delete: (k) => m.delete(k), m };
}

function harness({ settings = {}, cards = [] } = {}) {
  const logs = [];
  const rs = { visualCompare: true, runScript: 'node server.js', visualComparePages: '/', ...settings };
  const store = { cards, repoSettings: () => rs, card: (id) => cards.find((c) => c.id === id) };
  const agents = {
    changed() {},
    log: (c, kind, text) => logs.push({ id: c.id, kind, text }),
    allowScript: async () => true,
    ensureDevPort: async () => {},
    scriptEnv: (c) => ({ PORT: String(c.devPort), WORKTREE_KANBAN_PORT: String(c.devPort) }),
    scriptRuns: new Map(),
    stopRunningScript: async () => {},
  };
  return { store, agents, logs, rs };
}

test('レビュー待ちになったら比べる: 実行中から review に変わったときだけ。質問待ち・OFF・実行スクリプトなしは比べない', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vc-'));
  const c = { id: 'a', status: 'running', repoPath: dir, worktreePath: dir };
  const h = harness({ cards: [c] });
  const vc = new VisualCompare({ agents: h.agents, store: h.store, dir, capture: async () => [], decode: () => null, encode: () => Buffer.alloc(0) });
  const ran = [];
  vc.run = (id) => (ran.push(id), Promise.resolve());
  vc.onChanged();
  c.status = 'review';
  vc.onChanged();
  vc.onChanged(); // 同じ状態のままなら2度は動かさない
  assert.deepStrictEqual(ran, ['a']);
  c.status = 'running';
  vc.onChanged();
  c.status = 'review';
  c.awaitingReply = true;
  vc.onChanged();
  assert.deepStrictEqual(ran, ['a']);
  c.awaitingReply = false;
  h.rs.visualCompare = false;
  assert.strictEqual(vc.shouldRun(c), false);
  h.rs.visualCompare = true;
  h.rs.runScript = '';
  assert.strictEqual(vc.shouldRun(c), false);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('起動したときに途中だった比較は、止まったことにする', () => {
  const c = { id: 'a', status: 'review', visualCompare: { state: 'running' } };
  const h = harness({ cards: [c] });
  const vc = new VisualCompare({ agents: h.agents, store: h.store, dir: os.tmpdir(), capture: async () => [], decode: () => null, encode: () => null });
  vc.onChanged();
  assert.strictEqual(c.visualCompare.state, 'failed');
});

test('ログインの情報: パスワードは secrets にプロジェクトごとに入れ、内蔵ブラウザにはそのプロジェクトのポートのページだけに渡す', () => {
  const card = { id: 'a', repoPath: '/repo', devPort: 21000, devPortCount: 10 };
  const h = harness({ cards: [card], settings: { visualCompareUsername: 'me@example.com', visualCompareLoginPath: '/login' } });
  const secrets = fakeSecrets();
  const vc = new VisualCompare({ agents: h.agents, store: h.store, secrets, dir: os.tmpdir(), capture: async () => [], decode: () => null, encode: () => null });
  assert.deepStrictEqual(vc.loginState('/repo'), { hasPassword: false, available: true });
  assert.strictEqual(vc.credentialForUrl('http://localhost:21003/login'), null); // パスワードがまだない
  vc.setPassword('/repo', 'pw');
  assert.strictEqual(secrets.get(passwordSecret('/repo')), 'pw');
  assert.deepStrictEqual(vc.credentialForUrl('http://localhost:21003/login'), { username: 'me@example.com', password: 'pw' });
  assert.strictEqual(vc.credentialForUrl('http://localhost:22000/login'), null); // ほかのポート
  assert.strictEqual(vc.credentialForUrl('https://example.com:21003/login'), null); // localhost でない
  h.rs.visualCompare = false;
  assert.strictEqual(vc.credentialForUrl('http://localhost:21003/login'), null); // OFF なら渡さない
  h.rs.visualCompare = true;
  vc.setPassword('/repo', '');
  assert.strictEqual(vc.loginState('/repo').hasPassword, false);
  assert.deepStrictEqual(vc.login('/repo'), { path: '/login', username: 'me@example.com', password: '' });
});

test('ベースとタスクの開発サーバーを立ち上げて撮り、違いを保存してログに残す', { skip: process.platform === 'win32' }, async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vc-run-'));
  const repo = path.join(root, 'repo');
  fs.mkdirSync(repo);
  const g = (cwd, ...args) => execFileSync('git', args, { cwd, stdio: 'pipe' }).toString().trim();
  g(repo, 'init', '-q', '-b', 'main');
  g(repo, 'config', 'user.email', 't@example.com');
  g(repo, 'config', 'user.name', 't');
  // ページの中身（色）を、ファイルの中身で変える
  fs.writeFileSync(path.join(repo, 'color.txt'), 'white');
  fs.writeFileSync(path.join(repo, 'server.js'), "require('http').createServer((q, r) => r.end(require('fs').readFileSync(__dirname + '/color.txt', 'utf8'))).listen(Number(process.env.PORT), '127.0.0.1');");
  g(repo, 'add', '.');
  g(repo, 'commit', '-qm', 'init');
  const wt = path.join(root, 'wt');
  g(repo, 'worktree', 'add', '-q', '-b', 'task', wt, 'main');
  fs.writeFileSync(path.join(wt, 'color.txt'), 'black');

  const c = { id: 'card1', status: 'review', repoPath: repo, worktreePath: wt, baseBranch: 'main', devPort: 0 };
  const h = harness({ cards: [c], settings: { runScript: 'node server.js', visualComparePages: '/\n/x' } });
  h.agents.ensureDevPort = async (card) => {
    card.devPort = 29700;
  };
  const shots = [];
  // 撮影の代わりに、サーバーが返した色で塗った画像を作る
  const capture = async ({ origin, pages }) => {
    shots.push(origin);
    const out = [];
    for (const p of pages) {
      const body = await (await fetch(origin.replace('localhost', '127.0.0.1') + p)).text();
      out.push({ path: p, png: Buffer.from(body) });
    }
    return out;
  };
  const decode = (png) => bitmap(2, 2, png.toString() === 'black' ? [0, 0, 0] : [255, 255, 255]);
  const encode = (d) => Buffer.from(`png:${d.width}x${d.height}:${d.changed}`);
  const dir = path.join(root, 'data');
  const vc = new VisualCompare({ agents: h.agents, store: h.store, dir, capture, decode, encode, waitMs: 20000 });
  const r = await vc.run('card1');
  assert.ok(r, JSON.stringify(c.visualCompare));
  assert.strictEqual(c.visualCompare.state, 'done');
  assert.strictEqual(shots.length, 2);
  assert.ok(shots[0] !== shots[1]); // ベースとタスクは別のポート
  assert.strictEqual(shots[1], 'http://localhost:29700');
  assert.deepStrictEqual(c.visualCompare.pages.map((p) => [p.path, p.changed, p.ratio]), [['/', true, 1], ['/x', true, 1]]);
  const outDir = path.join(dir, 'cards', 'card1');
  assert.strictEqual(fs.readFileSync(path.join(outDir, '0-base.png'), 'utf8'), 'white');
  assert.strictEqual(fs.readFileSync(path.join(outDir, '0-task.png'), 'utf8'), 'black');
  assert.strictEqual(fs.readFileSync(path.join(outDir, '0-diff.png'), 'utf8'), 'png:2x2:4');
  assert.ok(h.logs.some((l) => /2 ページのうち 2 ページに違いがあります/.test(l.text)));
  // 画面に出す結果は data URL
  const img = vc.images('card1');
  assert.match(img.pages[0].base, /^data:image\/png;base64,/);
  // ベースの worktree はアプリのデータフォルダの中に作り、使い回す
  const baseDirs = fs.readdirSync(path.join(dir, 'base'));
  assert.strictEqual(baseDirs.length, 1);
  await vc.run('card1');
  assert.strictEqual(c.visualCompare.state, 'done');
  // 消したタスクの画像は片付ける
  vc.onChanged();
  h.store.cards.length = 0;
  vc.onChanged();
  assert.strictEqual(fs.existsSync(outDir), false);
  fs.rmSync(root, { recursive: true, force: true });
});

test('開発サーバーが応えないときは、失敗にして理由をログに残す', { skip: process.platform === 'win32' }, async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vc-fail-'));
  const repo = path.join(root, 'repo');
  fs.mkdirSync(repo);
  const g = (cwd, ...args) => execFileSync('git', args, { cwd, stdio: 'pipe' }).toString().trim();
  g(repo, 'init', '-q', '-b', 'main');
  g(repo, 'config', 'user.email', 't@example.com');
  g(repo, 'config', 'user.name', 't');
  fs.writeFileSync(path.join(repo, 'a.txt'), 'a');
  g(repo, 'add', '.');
  g(repo, 'commit', '-qm', 'init');
  const c = { id: 'c2', status: 'review', repoPath: repo, worktreePath: repo, baseBranch: 'main', devPort: 29710 };
  const h = harness({ cards: [c], settings: { runScript: 'echo nothing-listens' } });
  const vc = new VisualCompare({ agents: h.agents, store: h.store, dir: path.join(root, 'data'), capture: async () => [], decode: () => null, encode: () => null, waitMs: 1500 });
  await vc.run('c2');
  assert.strictEqual(c.visualCompare.state, 'failed');
  assert.match(c.visualCompare.error, /応えませんでした/);
  assert.ok(h.logs.some((l) => l.kind === 'error'));
  fs.rmSync(root, { recursive: true, force: true });
});
