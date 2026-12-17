// 「留守のあいだ」のまとめ（renderer/away-model.js）と、画面・チャンネルのつながり
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const I18n = require('../renderer/i18n.js');
const AwayModel = require('../renderer/away-model.js');

const root = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');
const NOW = 1_800_000_000_000;
const H = 60 * 60 * 1000;
const SINCE = NOW - 3 * H;

test.afterEach(() => I18n.setLanguage('ja'));

function memStorage(init = {}) {
  const m = new Map(Object.entries(init));
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), map: m };
}

const cards = () => [
  { id: 'd1', title: '完了した', repoPath: '/a', status: 'done', completedAt: NOW - H },
  { id: 'd2', title: 'マージした', repoPath: '/b', status: 'done', mergedAt: NOW - 2 * H, completedAt: NOW - 2 * H },
  { id: 'old', title: '前に完了', repoPath: '/a', status: 'done', completedAt: NOW - 10 * H },
  { id: 'q', title: '質問', repoPath: '/a', status: 'running', questions: [{ id: 'r1', at: NOW - 30 * 60 * 1000 }] },
  { id: 'rv', title: 'レビュー', repoPath: '/a', status: 'review', finishedAt: NOW - 20 * 60 * 1000 },
  { id: 'rvOld', title: '前からレビュー', repoPath: '/a', status: 'review', finishedAt: NOW - 10 * H },
  { id: 'ci', title: 'CI', repoPath: '/b', status: 'review', finishedAt: NOW - H, prChecks: { state: 'FAILURE', pending: 0 } },
  { id: 'ciPending', title: 'CI 待ち', repoPath: '/b', status: 'review', finishedAt: NOW - H, prChecks: { state: 'FAILURE', pending: 2 } },
  { id: 'err', title: 'エラー', repoPath: '/a', status: 'failed', finishedAt: NOW - H },
  { id: 'run', title: '実行中', repoPath: '/a', status: 'running', startedAt: NOW - H },
  { id: 'todo', title: 'Todo', repoPath: '/a', status: 'todo', createdAt: NOW - H },
  { id: 'chat', title: '会話', repoPath: '/a', kind: 'chat', status: 'review', finishedAt: NOW - H },
  { id: 'sub', title: 'サブ', repoPath: '/a', status: 'done', completedAt: NOW - H, subtaskOf: 'run' },
];

test('前に見てからのことを、優先順（あなた待ち → CI → エラー → 完了 → 動いている）にまとめる', () => {
  const s = AwayModel.summarize(cards(), { since: SINCE, now: NOW });
  assert.deepStrictEqual(s.groups.map((g) => g.key), ['waiting', 'ci', 'failed', 'done', 'running']);
  assert.deepStrictEqual(s.counts, { waiting: 4, ci: 1, failed: 1, human: 0, done: 2, running: 1 });
  // 質問 → 新しいレビュー（新しい順）→ 前からのレビュー（新しく起きたものが先、質問・許可はレビューより先）
  // CI がまだ終わっていないものは、CI では止まっていない（レビュー待ち）
  assert.deepStrictEqual(s.groups[0].items.map((x) => x.id), ['q', 'rv', 'ciPending', 'rvOld']);
  assert.deepStrictEqual(s.groups[0].items.map((x) => x.isNew), [true, true, true, false]);
  assert.deepStrictEqual(s.groups[1].items.map((x) => x.id), ['ci']);
  // 前に完了したもの・Todo・会話・親のあるサブタスクは出さない
  const ids = s.groups.flatMap((g) => g.items.map((x) => x.id));
  for (const id of ['old', 'todo', 'chat', 'sub']) assert.ok(!ids.includes(id), id);
  assert.strictEqual(s.hasNews, true);
  assert.strictEqual(s.total, 8);
});

test('一行のまとめ', () => {
  const s = AwayModel.summarize(cards(), { since: SINCE, now: NOW });
  assert.strictEqual(AwayModel.headline(s), '前に見てから: 2件完了・4件があなた待ち・1件が CI で止まっている・1件がエラーで止まっている');
  assert.strictEqual(AwayModel.headline(AwayModel.summarize([], { since: SINCE, now: NOW })), '前に見てから: 新しい出来事はありません');
  I18n.setLanguage('en');
  assert.strictEqual(AwayModel.headline(s), 'Since you last looked: 2 done, 4 waiting for you, 1 stuck on CI, 1 stopped with errors');
});

test('リポジトリを絞れる。前に見た時刻が分からなければ 24 時間を見る', () => {
  const s = AwayModel.summarize(cards(), { since: SINCE, now: NOW, repos: ['/b'] });
  assert.deepStrictEqual(s.counts, { waiting: 1, ci: 1, failed: 0, human: 0, done: 1, running: 0 }); // /b: CI 待ち・CI・マージ
  const d = AwayModel.summarize(cards(), { now: NOW });
  assert.strictEqual(d.since, NOW - 24 * H);
  assert.strictEqual(d.counts.done, 3);
});

test('許可待ち・コンフリクト・中断も拾う。動いているだけなら「何か起きた」としない', () => {
  const s = AwayModel.summarize(
    [
      { id: 'p', status: 'running', permissions: [{ id: 'x', at: NOW - H }] },
      { id: 'c', status: 'review', conflict: { files: [] }, finishedAt: NOW - H },
      { id: 'i', status: 'failed', interrupted: { at: NOW - H }, finishedAt: NOW - H },
    ],
    { since: SINCE, now: NOW },
  );
  assert.deepStrictEqual(s.counts, { waiting: 1, ci: 0, failed: 2, human: 0, done: 0, running: 0 });
  assert.strictEqual(s.groups[0].items[0].reason, '操作の許可を待っています');
  const quiet = AwayModel.summarize([{ id: 'r', status: 'running', startedAt: NOW - H }], { since: SINCE, now: NOW });
  assert.strictEqual(quiet.hasNews, false);
});

test('最後に見た時刻: しばらく離れて戻ったら、そのときからをまとめる', () => {
  const st = memStorage();
  const S = AwayModel.Seen;
  // 初めて開いたとき: 帯は出さず、起点は 24 時間前
  assert.strictEqual(S.onReturn(st, NOW), null);
  assert.strictEqual(S.since(st, NOW), NOW - 24 * H);
  // すぐ戻っただけなら、起点は変えない
  S.touch(st, NOW + 60 * 1000);
  assert.strictEqual(S.onReturn(st, NOW + 5 * 60 * 1000), null);
  assert.strictEqual(S.since(st, NOW), NOW - 24 * H);
  // 1 時間離れて戻った
  S.touch(st, NOW + 10 * 60 * 1000);
  assert.strictEqual(S.onReturn(st, NOW + 70 * 60 * 1000), NOW + 10 * 60 * 1000);
  assert.strictEqual(S.since(st, NOW + 70 * 60 * 1000), NOW + 10 * 60 * 1000);
  // ここまで見た
  S.markRead(st, NOW + 80 * 60 * 1000);
  assert.strictEqual(S.since(st, NOW + 80 * 60 * 1000), NOW + 80 * 60 * 1000);
  // 保存先が使えなくても止まらない
  const broken = { getItem: () => { throw new Error('x'); }, setItem: () => { throw new Error('x'); } };
  assert.strictEqual(S.onReturn(broken, NOW), null);
  assert.strictEqual(S.since(broken, NOW), NOW - 24 * H);
});

test('画面・スマホ・チャンネルにつながっている', () => {
  const html = read('renderer/index.html');
  assert.match(html, /data-view="away"/);
  assert.match(html, /id="awayView"/);
  assert.match(html, /id="awayBanner"/);
  assert.ok(html.indexOf('locales/away.js') < html.indexOf('away-model.js'));
  assert.ok(html.indexOf('away-model.js') < html.indexOf('renderer.js'));
  assert.ok(html.indexOf('renderer.js') < html.indexOf('away-view.js'));
  assert.ok(require('../renderer/app-view.js').normalizeView('away') === 'away');
  assert.match(read('main.js'), /handle\('away:summary'/);
  assert.match(read('preload.js'), /away:summary/);
  const { MOBILE_CHANNELS } = require('../src/mobile-server.js');
  assert.ok(MOBILE_CHANNELS.has('away:summary'));
  const m = read('mobile/index.html');
  assert.match(m, /id="awayScreen"/);
  assert.match(m, /src="\/away-model.js"/);
  assert.match(m, /src="\/locales\/away.js"/);
});

test('表示文はすべて訳がある', () => {
  require('../renderer/locales/away.js');
  const src = ['renderer/away-model.js', 'renderer/away-view.js'].map(read).join('\n') + read('mobile/assets/app.js').split('留守のあいだ（前に見てから')[1].split('画面全体のクリック')[0];
  const keys = new Set([...src.matchAll(/\btr\(\s*('(?:\\'|[^'])*')/g)].map((m) => Function(`return ${m[1]}`)()));
  assert.ok(keys.size > 20);
  for (const lang of ['en', 'es', 'fr', 'zh']) {
    I18n.setLanguage(lang);
    for (const k of keys) if (k !== '・') assert.notStrictEqual(I18n.tr(k), k, `${lang}: ${k}`);
  }
});
