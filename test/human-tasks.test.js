// 人がやることのリスト（src/human-tasks.js）
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const HT = require('../src/human-tasks');
const I18n = require('../renderer/i18n');
const { withProgressNote } = require('../src/agent');

test('返事の ```human-tasks ブロックを取り出し、本文からは消す', () => {
  const raw = '終わりました。\n\n```human-tasks\n[{"text": "本番の環境変数 STRIPE_KEY を足す", "detail": "Vercel の Production に"}, {"text": "Apple の管理画面で Sign in with Apple を有効にする"}]\n```\n';
  const r = HT.extractHumanTasks(raw);
  assert.strictEqual(r.text, '終わりました。');
  assert.deepStrictEqual(r.items, [
    { text: '本番の環境変数 STRIPE_KEY を足す', detail: 'Vercel の Production に' },
    { text: 'Apple の管理画面で Sign in with Apple を有効にする', detail: '' },
  ]);
});

test('ブロックがなければ本文はそのまま。JSON でなければ箇条書きの行を1件ずつにする', () => {
  assert.deepStrictEqual(HT.extractHumanTasks('ふつうの返事\n'), { text: 'ふつうの返事\n', items: [] });
  const r = HT.extractHumanTasks('本文\n```human-tasks\n- [ ] マイグレーションを本番で流す\n2. DNS に CNAME を足す\n```');
  assert.deepStrictEqual(r.items.map((x) => x.text), ['マイグレーションを本番で流す', 'DNS に CNAME を足す']);
  assert.strictEqual(r.text, '本文');
  // 文字列の配列・{tasks: [...]} の形も読む。空の項目は捨てる
  assert.deepStrictEqual(HT.parseBlock('["A を設定する", ""]').map((x) => x.text), ['A を設定する']);
  assert.deepStrictEqual(HT.parseBlock('{"tasks": [{"title": "B"}]}').map((x) => x.text), ['B']);
});

test('差分から、新しく読む環境変数と新しいマイグレーションを見つける', () => {
  const diff = [
    'diff --git a/src/pay.js b/src/pay.js',
    '--- a/src/pay.js',
    '+++ b/src/pay.js',
    '@@ -1,2 +1,3 @@',
    "-const old = process.env.OLD_NAME;",
    "+const key = process.env.STRIPE_KEY;",
    "+const old = process.env.OLD_NAME;",
    "+if (process.env.NODE_ENV === 'production') {}",
    'diff --git a/app/main.py b/app/main.py',
    '--- a/app/main.py',
    '+++ b/app/main.py',
    '+url = os.environ.get("DATABASE_URL")',
    '+x = os.getenv("SENTRY_DSN")',
    'diff --git a/test/pay.test.js b/test/pay.test.js',
    '--- a/test/pay.test.js',
    '+++ b/test/pay.test.js',
    '+process.env.TEST_ONLY_KEY = "x";',
    'diff --git a/.env.example b/.env.example',
    '--- a/.env.example',
    '+++ b/.env.example',
    '+WEBHOOK_SECRET=',
    'diff --git a/db/migrations/20261217_add_users.sql b/db/migrations/20261217_add_users.sql',
    'new file mode 100644',
    '--- /dev/null',
    '+++ b/db/migrations/20261217_add_users.sql',
    '+create table users (id int);',
    'diff --git a/db/migrations/20261101_old.sql b/db/migrations/20261101_old.sql',
    '--- a/db/migrations/20261101_old.sql',
    '+++ b/db/migrations/20261101_old.sql',
    '+-- fix',
  ].join('\n');
  const r = HT.scanDiff(diff);
  assert.deepStrictEqual(r.envs.map((e) => e.name), ['DATABASE_URL', 'SENTRY_DSN', 'STRIPE_KEY', 'WEBHOOK_SECRET']);
  assert.deepStrictEqual(r.envs.find((e) => e.name === 'STRIPE_KEY').files, ['src/pay.js']);
  assert.deepStrictEqual(r.migrations, ['db/migrations/20261217_add_users.sql']);
});

test('同じ作業はまとめ、エージェントが同じことを書いたら差分の項目を置き換える（チェックはそのまま）', () => {
  let { list, added } = HT.mergeHumanTasks([], [{ key: 'env:STRIPE_KEY', text: '本番の環境変数 STRIPE_KEY を設定する', detail: 'src/pay.js' }, { key: 'migrate', text: 'マイグレーションを本番で流す' }], 'diff', 1);
  assert.strictEqual(added.length, 2);
  list[0].done = true;
  const before = JSON.stringify(list);
  ({ list, added } = HT.mergeHumanTasks(list, [{ text: 'Vercel の本番に STRIPE_KEY を足す', detail: 'Production だけ' }, { text: 'prisma migrate deploy を本番で流す（migration）' }, { text: '新しい作業' }], 'agent', 2));
  assert.strictEqual(JSON.stringify(JSON.parse(before)), before, '元のリストは書き換えない');
  assert.deepStrictEqual(added.map((x) => x.text), ['新しい作業']);
  assert.strictEqual(list.length, 3);
  assert.strictEqual(list[0].text, 'Vercel の本番に STRIPE_KEY を足す');
  assert.strictEqual(list[0].source, 'agent');
  assert.strictEqual(list[0].done, true);
  assert.strictEqual(list[1].text, 'prisma migrate deploy を本番で流す（migration）');
  // エージェントが先に書いていれば、差分からは足さない。空白・句読点だけの違いも同じとみなす
  ({ list, added } = HT.mergeHumanTasks(list, [{ key: 'env:STRIPE_KEY', text: '本番の環境変数 STRIPE_KEY を設定する' }, { text: '新しい 作業。' }], 'diff', 3));
  assert.strictEqual(added.length, 0);
});

test('まだ済んでいない人の作業を、カードをまたいで集める（取り込み済みの分だけにもできる）', () => {
  const cards = [
    { id: 'a', title: 'A', repoPath: '/r', status: 'done', mergedInto: ['main'], humanTasks: [{ id: '1', text: 'x', at: 5, done: false }, { id: '2', text: 'y', at: 1, done: true }] },
    { id: 'b', title: 'B', repoPath: '/r', status: 'review', humanTasks: [{ id: '3', text: 'z', at: 2, done: false }] },
    { id: 'c', title: 'C', repoPath: '/other', status: 'done', humanTasks: [{ id: '4', text: 'w', at: 1, done: false }] },
    { id: 'd', title: 'D', repoPath: '/r', status: 'done', humanTasks: [{ id: '5', text: 'v', at: 1, done: true }] },
  ];
  assert.deepStrictEqual(HT.pendingHumanTasks(cards, { repoPath: '/r' }).map((x) => [x.cardId, x.merged, x.items.map((i) => i.id)]), [['b', false, ['3']], ['a', true, ['1']]]);
  assert.deepStrictEqual(HT.pendingHumanTasks(cards, { mergedOnly: true }).map((x) => x.cardId), ['c', 'a']);
});

test('最初の指示に、人の作業を書き出してもらう説明を付ける', () => {
  const p = HT.withHumanTasksNote(withProgressNote('タスク', false));
  assert.ok(p.includes('```human-tasks'));
  assert.ok(p.startsWith('タスク'));
});

test('表示文は4言語の訳があり、画面は辞書を renderer.js より前に読む', () => {
  const root = path.join(__dirname, '..');
  const src = fs.readFileSync(path.join(root, 'renderer/locales/human-tasks.js'), 'utf8');
  const keys = [...src.matchAll(/^ {2}"((?:\\.|[^"\\])*)":/gm)].map((m) => JSON.parse(`"${m[1]}"`));
  assert.ok(keys.length >= 10);
  for (const key of keys) for (const lang of ['en', 'es', 'fr', 'zh']) assert.ok(I18n.has(key, lang), `${lang}: ${key}`);
  const html = fs.readFileSync(path.join(root, 'renderer/index.html'), 'utf8');
  assert.ok(html.indexOf('locales/human-tasks.js') > 0 && html.indexOf('locales/human-tasks.js') < html.indexOf('renderer.js'));
});

test('エージェントの返事と差分から人の作業をカードに足し、マージしたあとも残して知らせる', async () => {
  const os = require('node:os');
  const { execFileSync } = require('node:child_process');
  const { Store } = require('../src/store');
  const { AgentManager } = require('../src/agent');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'worktree-kanban-'));
  const repo = path.join(tmp, 'repo');
  fs.mkdirSync(repo);
  const g = (...a) => execFileSync('git', a, { cwd: repo });
  g('init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(repo, 'old.js'), 'module.exports = process.env.OLD_KEY;\n'); // 前から使っている環境変数
  g('add', '.');
  g('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'init');
  const fakeBin = path.join(tmp, 'claude');
  fs.writeFileSync(fakeBin, `#!/bin/sh\nexec "${process.execPath}" "${path.join(__dirname, 'fake-claude.js')}" "$@"\n`, { mode: 0o755 });
  const store = new Store(path.join(tmp, 'data', 'board.json'));
  Object.assign(store.settings, { repoPath: repo, claudePath: fakeBin, maxParallel: 1 });
  const agents = new AgentManager(store, { mcpScript: path.join(__dirname, '..', 'src', 'permission-mcp.js'), mcpDir: path.join(tmp, 'data', 'mcp'), nodeBin: process.execPath });
  const waitFor = (pred, ms = 10000) =>
    new Promise((resolve, reject) => {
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

  const c = agents.createCard({ title: 'human', prompt: '[human] 決済を足して', skipSpecCheck: true });
  agents.start(c.id);
  await waitFor(() => c.status === 'review' && (c.humanTasks || []).some((x) => x.source === 'diff'));
  // ブロックは画面に出さない
  assert.ok(!c.lastText.includes('human-tasks'));
  const reply = c.logs.filter((l) => l.kind === 'text' && String(l.text).startsWith('作りました'));
  assert.strictEqual(reply.length, 1);
  assert.ok(!reply[0].text.includes('human-tasks') && !reply[0].text.includes('Apple'));
  // エージェントが書いた 2 件 + 差分から NEW_SECRET_KEY（STRIPE_KEY はエージェントが書いた分にまとめ、OLD_KEY は前から使っているので足さない）
  assert.deepStrictEqual(c.humanTasks.map((x) => [x.text, x.source]), [
    ['本番の環境変数 STRIPE_KEY を足す', 'agent'],
    ['Apple の管理画面で設定する', 'agent'],
    ['本番の環境変数 NEW_SECRET_KEY を設定する', 'diff'],
  ]);
  assert.ok(c.humanTasks[2].detail.includes('config.js'));

  // チェック・人が足す・消す
  agents.setHumanTaskDone(c.id, c.humanTasks[1].id, true);
  assert.strictEqual(c.humanTasks[1].done, true);
  const mine = agents.addHumanTask(c.id, 'DNS に CNAME を足す');
  assert.strictEqual(mine.source, 'user');
  assert.throws(() => agents.addHumanTask(c.id, 'DNS に CNAME を足す。'), /同じ作業/);
  agents.removeHumanTask(c.id, mine.id);
  assert.strictEqual(c.humanTasks.length, 3);

  // マージしても残り、まだ済んでいない分を知らせる
  await agents.merge(c.id, {});
  assert.strictEqual(c.status, 'done');
  assert.strictEqual(c.humanTasks.length, 3);
  const n = store.notifications.find((x) => x.kind === 'human' && x.cardId === c.id);
  assert.ok(n && n.body.includes('STRIPE_KEY') && n.body.includes('NEW_SECRET_KEY') && !n.body.includes('Apple'));
  assert.deepStrictEqual(agents.pendingHumanTasks({ mergedOnly: true }).map((x) => [x.cardId, x.items.length]), [[c.id, 2]]);
});

test('留守のあいだ: マージ・完了したのに人の作業が残っているタスクを「人の作業が残っている」に出す（前に見る前のものも）', () => {
  const AwayModel = require('../renderer/away-model');
  const now = 1_000_000_000;
  const since = now - 60_000;
  const cards = [
    { id: 'old', title: '前にマージ', repoPath: '/r', status: 'done', mergedAt: since - 3_600_000, humanTasks: [{ id: '1', text: 'STRIPE_KEY を足す', done: false }, { id: '2', text: '済んだ', done: true }] },
    { id: 'new', title: '今マージ', repoPath: '/r', status: 'done', mergedAt: now - 1000, humanTasks: [{ id: '3', text: 'a', done: false }, { id: '4', text: 'b', done: false }, { id: '5', text: 'c', done: false }, { id: '6', text: 'd', done: false }] },
    { id: 'rv', title: 'レビュー待ち', repoPath: '/r', status: 'review', finishedAt: now - 500, humanTasks: [{ id: '7', text: 'まだマージしていない', done: false }] },
    { id: 'all', title: '全部済んだ', repoPath: '/r', status: 'done', mergedAt: now - 500, humanTasks: [{ id: '8', text: 'x', done: true }] },
  ];
  const s = AwayModel.summarize(cards, { since, now });
  const g = s.groups.find((x) => x.key === 'human');
  assert.deepStrictEqual(g.items.map((x) => [x.id, x.isNew]), [['new', true], ['old', false]]);
  assert.strictEqual(g.items[1].reason, 'まだ済んでいない人の作業: STRIPE_KEY を足す');
  assert.strictEqual(g.items[0].reason, 'まだ済んでいない人の作業: a / b / c ほか 1 件');
  assert.strictEqual(s.counts.human, 2);
  // 完了のかたまりにも出る
  assert.ok(s.groups.find((x) => x.key === 'done').items.some((x) => x.id === 'new'));
  assert.ok(AwayModel.headline(s).includes('2件に人の作業が残っている'));
  for (const k of ['人の作業が残っている', '{n}件に人の作業が残っている', 'まだ済んでいない人の作業: {items}', 'まだ済んでいない人の作業: {items} ほか {n} 件']) for (const lang of ['en', 'es', 'fr', 'zh']) assert.ok(I18n.has(k, lang), `${lang}: ${k}`);
});
