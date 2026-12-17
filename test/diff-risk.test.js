// 差分の「危ないところ」: renderer/diff-risk.js
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const DiffParse = require('../renderer/diff-parse');
const DiffRisk = require('../renderer/diff-risk');
const I18n = require('../renderer/i18n');

const read = (rel) => fs.readFileSync(path.join(__dirname, '..', rel), 'utf8');

// ファイルごとに足した行・消した行を持つ、小さな差分を作る
function file(p, { add = [], del = [] } = {}) {
  const head = `diff --git a/${p} b/${p}\n--- a/${p}\n+++ b/${p}\n@@ -1,${del.length} +1,${add.length} @@\n`;
  return head + del.map((l) => `-${l}\n`).join('') + add.map((l) => `+${l}\n`).join('');
}
const analyze = (...parts) => DiffRisk.analyze(DiffParse.parseDiff(parts.join('')));
const kinds = (r) => r.reasons.map((x) => x.kind);

test('何も当てはまらなければ、度合いは低で理由なし。カードに出す文もない', () => {
  const r = analyze(file('src/button.js', { add: ['const label = "OK";'] }));
  assert.strictEqual(r.level, 'low');
  assert.deepStrictEqual(r.reasons, []);
  assert.strictEqual(DiffRisk.summary(r), '');
  assert.strictEqual(DiffRisk.summary(null), '');
});

test('マイグレーション: フォルダ名・中身で見分け、カードには「リスク: 高（マイグレーションあり）」', () => {
  const r = analyze(file('db/migrate/20261201_add_users.rb', { add: ['add_column :users, :age, :integer'] }));
  assert.strictEqual(r.level, 'high');
  assert.deepStrictEqual(kinds(r), ['migration']);
  assert.strictEqual(DiffRisk.summary(r), 'リスク: 高（マイグレーションあり）');
  assert.deepStrictEqual(kinds(analyze(file('prisma/schema.prisma', { add: ['model A {}'] }))), ['migration']);
  assert.deepStrictEqual(kinds(analyze(file('src/db.js', { add: ['await db.query("ALTER TABLE users ADD COLUMN age int")'] }))), ['migration']);
});

test('データの削除・認証・お金・秘密情報は高', () => {
  assert.deepStrictEqual(kinds(analyze(file('src/clean.js', { add: ['await db.query("DELETE FROM sessions")'] }))), ['delete']);
  assert.deepStrictEqual(kinds(analyze(file('scripts/reset.sh', { add: ['rm -rf "$DIR"'] }))), ['delete']);
  assert.deepStrictEqual(kinds(analyze(file('src/store.js', { add: ['fs.rmSync(dir, { recursive: true })'] }))), ['delete']);
  assert.deepStrictEqual(kinds(analyze(file('src/auth/login.ts', { add: ['return true;'] }))), ['auth']);
  assert.deepStrictEqual(kinds(analyze(file('app/routes.js', { del: ['router.use(requireAuth);'] }))).includes('auth'), true);
  assert.deepStrictEqual(kinds(analyze(file('src/billing/plan.js', { add: ['x'] }))), ['money']);
  assert.deepStrictEqual(kinds(analyze(file('src/shop.js', { add: ['await stripe.refunds.create({ charge })'] }))), ['money']);
  assert.deepStrictEqual(kinds(analyze(file('.env', { add: ['A=1'] }))), ['secret']);
  assert.deepStrictEqual(kinds(analyze(file('.env.example', { add: ['A='] }))), []);
  assert.deepStrictEqual(kinds(analyze(file('src/x.js', { add: ['const apiKey = "abcd1234efgh5678";'] }))), ['secret']);
  for (const k of ['delete', 'auth', 'money', 'secret']) assert.strictEqual(analyze(file(k === 'auth' ? 'auth.js' : 'x.js', { add: [k === 'delete' ? 'DELETE FROM a' : k === 'money' ? 'stripe.x()' : k === 'secret' ? 'password = "hunter2hunter2"' : 'x'] })).level, 'high', k);
});

test('設定ファイル・公開 API の形の変更は中', () => {
  const cfg = analyze(file('package.json', { add: ['"x": "1"'] }), file('.github/workflows/ci.yml', { add: ['on: push'] }));
  assert.strictEqual(cfg.level, 'medium');
  assert.deepStrictEqual(kinds(cfg), ['config']);
  assert.deepStrictEqual(cfg.reasons[0].files, ['package.json', '.github/workflows/ci.yml']);
  const api = analyze(file('src/lib.ts', { del: ['export function load(a: string) {'], add: ['export function load(a: string, b: number) {'] }));
  assert.deepStrictEqual(kinds(api), ['api']);
  assert.strictEqual(api.level, 'medium');
  assert.deepStrictEqual(kinds(analyze(file('api/openapi.yaml', { add: ['paths:'] }))), ['api']);
  // export を足しただけなら、今の使い手は壊れない
  assert.deepStrictEqual(kinds(analyze(file('src/lib.ts', { add: ['export function more() {}'] }))), []);
});

test('理由は度合いの高い順。カードには一番高い理由を出し、残りは「ほか n 件」', () => {
  const r = analyze(file('package.json', { add: ['x'] }), file('migrations/001_init.sql', { add: ['CREATE TABLE a (id int);'] }), file('src/auth.js', { add: ['x'] }));
  assert.deepStrictEqual(kinds(r), ['migration', 'auth', 'config']);
  assert.strictEqual(r.level, 'high');
  assert.strictEqual(DiffRisk.summary(r), 'リスク: 高（マイグレーションあり・認証まわり ほか 1 件）');
  assert.strictEqual(DiffRisk.detailLines(r)[0], '高: マイグレーションあり — migrations/001_init.sql');
});

test('ファイルごとの度合い（自動レビューの重みづけ用）', () => {
  const r = analyze(file('src/auth.js', { add: ['x'] }), file('package.json', { add: ['x'] }), file('src/a.js', { add: ['x'] }));
  assert.strictEqual(DiffRisk.fileLevel(r, 'src/auth.js'), 'high');
  assert.strictEqual(DiffRisk.fileLevel(r, 'package.json'), 'medium');
  assert.strictEqual(DiffRisk.fileLevel(r, 'src/a.js'), 'low');
  assert.strictEqual(DiffRisk.weightOf(r, 'src/auth.js'), 3);
  assert.strictEqual(DiffRisk.weightOf(null, 'x'), 1);
  assert.deepStrictEqual(DiffRisk.reasonsForFile(r, 'package.json').map((x) => x.kind), ['config']);
});

test('テスト・ドキュメント・ロックファイルは、中身の言葉では見分けない', () => {
  assert.deepStrictEqual(kinds(analyze(file('test/store.test.js', { add: ['fs.rmSync(tmp, { recursive: true })', 'DELETE FROM a'] }))), []);
  assert.deepStrictEqual(kinds(analyze(file('docs/usage.md', { add: ['Use stripe and DELETE FROM to ...'] }))), []);
  assert.deepStrictEqual(kinds(analyze(file('package-lock.json', { add: ['"stripe": "1"'] }))), []);
  // テストに書いた本物らしい鍵は危ない
  assert.deepStrictEqual(kinds(analyze(file('test/a.test.js', { add: ['const k = "AKIAABCDEFGHIJKLMNOP";'] }))), ['secret']);
});

test('大きな差分は中（ロックファイルの行は数えない）', () => {
  const many = Array.from({ length: DiffRisk.BIG_LINES }, (_, i) => `line ${i}`);
  const r = analyze(file('src/big.js', { add: many }));
  assert.deepStrictEqual(kinds(r), ['large']);
  assert.strictEqual(r.level, 'medium');
  assert.strictEqual(r.lines, DiffRisk.BIG_LINES);
  assert.deepStrictEqual(kinds(analyze(file('package-lock.json', { add: many }))), []);
  assert.match(DiffRisk.detailLines(r)[0], /大きな差分（800 行）/);
});

test('訳: 使っている文はどの言語にもあり、{…} の名前もそろっている', () => {
  const keys = Object.keys(eval(`(${read('renderer/locales/risk.js').replace(/^[\s\S]*?\.add\(/, '').replace(/\);\s*$/, '')})`));
  const used = read('renderer/diff-risk.js') + read('renderer/renderer.js');
  const names = (s) => (s.match(/\{(\w+)\}/g) || []).sort().join(',');
  try {
    for (const key of keys) {
      assert.ok(used.includes(`'${key}'`), `使っていない訳: ${key}`);
      for (const lang of ['en', 'es', 'fr', 'zh']) {
        assert.ok(I18n.has(key, lang), `${lang}: ${key}`);
        I18n.setLanguage(lang);
        assert.strictEqual(names(I18n.tr(key)), names(key), `${lang}: ${key}`);
        I18n.setLanguage('ja');
      }
    }
    const r = analyze(file('db/migrations/1.sql', { add: ['x'] }));
    I18n.setLanguage('en');
    assert.strictEqual(DiffRisk.summary(r), 'Risk: High (DB migration)');
  } finally {
    I18n.setLanguage('ja');
  }
  const html = read('renderer/index.html');
  assert.ok(html.indexOf('locales/risk.js') < html.indexOf('diff-risk.js'));
  assert.ok(html.indexOf('diff-risk.js') < html.indexOf('renderer.js'));
});

test('アプリ本体: レビュー待ちになったら c.risk を作り、差分が変わったら作り直し、レビュー待ちでなくなったら消す', async () => {
  const os = require('node:os');
  const { execFileSync } = require('node:child_process');
  const { Store } = require('../src/store');
  const { AgentManager } = require('../src/agent');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'worktree-kanban-risk-'));
  const repo = path.join(tmp, 'repo');
  fs.mkdirSync(repo);
  const g = (...a) => execFileSync('git', a, { cwd: repo });
  g('init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(repo, 'README.md'), 'hello\n');
  g('add', '.');
  g('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'init');
  const fakeBin = path.join(tmp, 'claude');
  fs.writeFileSync(fakeBin, `#!/bin/sh\nexec "${process.execPath}" "${path.join(__dirname, 'fake-claude.js')}" "$@"\n`, { mode: 0o755 });
  const store = new Store(path.join(tmp, 'data', 'board.json'));
  Object.assign(store.settings, { repoPath: repo, claudePath: fakeBin, maxParallel: 1, permissionMode: 'bypassPermissions' });
  const agents = new AgentManager(store, { mcpScript: path.join(__dirname, '..', 'src', 'permission-mcp.js'), mcpDir: path.join(tmp, 'data', 'mcp'), nodeBin: process.execPath });
  const waitFor = async (pred, ms = 10000) => {
    const t0 = Date.now();
    while (!pred()) {
      if (Date.now() - t0 > ms) throw new Error('timeout');
      await new Promise((r) => setTimeout(r, 20));
    }
  };
  const c = agents.createCard({ title: 'risk', prompt: 'risk' });
  agents.start(c.id);
  await waitFor(() => c.status === 'review');
  await waitFor(() => !!c.risk, 5000); // レビュー待ちになったら自動で作る
  fs.mkdirSync(path.join(c.worktreePath, 'db', 'migrate'), { recursive: true });
  fs.writeFileSync(path.join(c.worktreePath, 'db', 'migrate', '001_add.sql'), 'ALTER TABLE users ADD COLUMN age int;\n');
  await agents.refreshRisk(c);
  assert.strictEqual(c.risk.level, 'high');
  assert.deepStrictEqual(c.risk.reasons.map((x) => x.kind), ['migration']);
  assert.strictEqual(DiffRisk.summary(c.risk), 'リスク: 高（マイグレーションあり）');
  // CLI / MCP のタスクの詳細にも出す（自動レビューの重みづけ用）
  const detail = require('../src/api-ops').taskDetail(c);
  assert.strictEqual(detail.risk.level, 'high');
  assert.deepStrictEqual(detail.risk.files, { 'db/migrate/001_add.sql': 'high' });
  const at = c.risk.at;
  await agents.refreshRisk(c);
  assert.strictEqual(c.risk.at, at, '差分が同じなら作り直さない');
  fs.rmSync(path.join(c.worktreePath, 'db'), { recursive: true });
  await agents.refreshRisk(c);
  assert.deepStrictEqual(c.risk.reasons, []);
  c.status = 'done';
  await agents.refreshRisk(c);
  assert.strictEqual(c.risk, null);
  await agents.shutdown(1000);
});
