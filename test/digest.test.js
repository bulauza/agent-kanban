// 日・週のまとめ（src/digest.js）・Notion 連携（src/notion.js）・まとめのスケジュール（src/scheduler.js）を確かめる
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { buildDigest, digestText, DigestRunner, stopReason } = require('../src/digest');
const { parsePageId, digestBlocks, NotionPoster, provider: notionProvider } = require('../src/notion');
const { Scheduler } = require('../src/scheduler');
const { Store } = require('../src/store');
const ScheduleModel = require('../renderer/schedule-model');
const trackers = require('../src/trackers');
const I18n = require('../renderer/i18n.js');

const HOUR = 60 * 60 * 1000;
const NOW = new Date(2026, 11, 17, 18, 0).getTime();

function tmpStore(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ak-digest-'));
  const store = new Store(path.join(dir, 'board.json'));
  store.settings.repoPath = '/r/app';
  t.after(() => {
    clearTimeout(store.timer);
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return store;
}

const sampleCards = () => [
  { id: 'm1', title: '今日マージ', repoPath: '/r/app', status: 'done', mergedAt: NOW - 2 * HOUR, prUrl: 'https://github.com/o/r/pull/1' },
  { id: 'm2', title: '3日前にマージ', repoPath: '/r/app', status: 'done', mergedAt: NOW - 72 * HOUR },
  { id: 'm3', title: 'PR でマージ', repoPath: '/r/other', status: 'done', prMergedAt: NOW - HOUR },
  { id: 'r1', title: 'レビューして', repoPath: '/r/app', status: 'review' },
  { id: 's1', title: '質問中', repoPath: '/r/app', status: 'review', awaitingReply: true },
  { id: 's2', title: '落ちた', repoPath: '/r/app', status: 'failed' },
  { id: 's3', title: '承認待ち', repoPath: '/r/app', status: 'running', permissions: [{ id: 'p' }] },
  { id: 's4', title: 'ぶつかった', repoPath: '/r/other', status: 'review', conflict: {} },
  { id: 'x1', title: '動いている', repoPath: '/r/app', status: 'running' },
  { id: 'c1', title: '会話', repoPath: '/r/app', status: 'review', kind: 'chat' },
];
const sampleCost = () => [
  { at: NOW - HOUR, repo: '/r/app', usd: 1.5 },
  { at: NOW - 30 * HOUR, repo: '/r/app', usd: 2 },
  { at: NOW - HOUR, repo: '/r/other', usd: 4 },
];

test.afterEach(() => I18n.setLanguage('ja'));

test('この24時間・このプロジェクトのまとめ: マージ・レビュー待ち・止まっているもの・金額を分ける', () => {
  const d = buildDigest({ cards: sampleCards(), costLog: sampleCost(), period: 'day', scope: 'repo', repoPath: '/r/app', now: NOW });
  assert.deepStrictEqual(d.merged.map((x) => x.title), ['今日マージ']);
  assert.deepStrictEqual(d.review.map((x) => x.title), ['レビューして']);
  assert.deepStrictEqual(d.stopped.map((x) => [x.title, x.reason]), [['質問中', '回答待ち'], ['落ちた', '失敗'], ['承認待ち', '承認待ち']]);
  assert.strictEqual(d.usd, 1.5);
  assert.strictEqual(d.start, NOW - 24 * HOUR);
  assert.strictEqual(d.multiRepo, false);
});

test('この7日間・すべてのプロジェクトのまとめは、ほかのプロジェクトも含め、名前を付ける', () => {
  const d = buildDigest({ cards: sampleCards(), costLog: sampleCost(), period: 'week', scope: 'all', now: NOW });
  assert.deepStrictEqual(d.merged.map((x) => x.title), ['3日前にマージ', '今日マージ', 'PR でマージ']);
  assert.ok(d.stopped.some((x) => x.title === 'ぶつかった' && x.reason === 'コンフリクト'));
  assert.strictEqual(d.usd, 7.5);
  assert.strictEqual(d.multiRepo, true);
  const text = digestText(d);
  assert.match(text, /^週のまとめ（2026\/12\/10 18:00〜2026\/12\/17 18:00）/);
  assert.match(text, /- \[other\] ぶつかった（コンフリクト）/);
  assert.match(text, /- \[app\] 今日マージ https:\/\/github\.com\/o\/r\/pull\/1/);
  assert.match(text, /■ 使った金額: \$7\.50$/);
});

test('項目が空なら「なし」、知らない期間・範囲は既定（24時間・このプロジェクト）', () => {
  const d = buildDigest({ cards: [], costLog: [], period: 'year', scope: '?', repoPath: '/r/app', now: NOW });
  assert.strictEqual(d.period, 'day');
  assert.strictEqual(d.scope, 'repo');
  const text = digestText(d);
  assert.match(text, /■ マージしたもの（0件）\n- なし/);
  assert.match(text, /対象: app/);
  assert.throws(() => buildDigest({ cards: [], period: 'day', scope: 'repo', repoPath: '', now: NOW }), /リポジトリ/);
});

test('文章は選んだ言語になる', () => {
  I18n.setLanguage('en');
  const d = buildDigest({ cards: sampleCards(), costLog: sampleCost(), period: 'day', scope: 'repo', repoPath: '/r/app', now: NOW });
  const text = digestText(d);
  assert.match(text, /^Daily digest \(/);
  assert.match(text, /■ Merged \(1\)/);
  assert.match(text, /■ Spent: \$1\.50/);
  assert.doesNotMatch(text, /まとめ|件/);
});

test('stopReason: 完了・動いているだけのものは止まっていない', () => {
  assert.strictEqual(stopReason({ status: 'running' }), '');
  assert.strictEqual(stopReason({ status: 'review' }), '');
  assert.strictEqual(stopReason({ status: 'review', specState: 'pending' }), '回答待ち');
});

function fakeSlack(channel = 'C123') {
  return { posts: [], config: () => ({ notifyChannel: channel }), async post(ch, text) { this.posts.push({ ch, text }); } };
}

test('DigestRunner: 設定がオフなら作らない。オンなら Slack と Notion に投稿し、失敗した先だけ知らせる', async (t) => {
  const store = tmpStore(t);
  store.cards.push(...sampleCards());
  const slack = fakeSlack();
  const notion = { pages: [], async post(d) { this.pages.push(d); } };
  const runner = new DigestRunner({ store, slack, notion, now: () => NOW });
  assert.throws(() => runner.preview({ period: 'day' }), /オフ/);
  await assert.rejects(runner.post({ targets: ['slack'] }), /オフ/);

  store.settings.digestEnabled = true;
  assert.match(runner.preview({ period: 'day' }).text, /今日マージ/);
  const res = await runner.post({ period: 'day', scope: 'repo', targets: ['slack', 'notion', 'mail'] });
  assert.deepStrictEqual(res, { posted: ['slack', 'notion'], errors: [] });
  assert.strictEqual(slack.posts[0].ch, 'C123');
  assert.match(slack.posts[0].text, /今日マージ/);
  assert.match(notion.pages[0].title, /^日のまとめ/);
  assert.strictEqual(notion.pages[0].sections.length, 3);

  await assert.rejects(runner.post({ targets: [] }), /投稿先/);
  const noChannel = new DigestRunner({ store, slack: fakeSlack(''), notion: { post: async () => { throw new Error('boom'); } }, now: () => NOW });
  const bad = await noChannel.post({ targets: ['slack', 'notion'] });
  assert.deepStrictEqual(bad.posted, []);
  assert.match(bad.errors[0], /^Slack: .*チャンネル ID/);
  assert.strictEqual(bad.errors[1], 'Notion: boom');
});

test('Slack に投稿する文は、< > & を Slack の書式として扱わないようにする', async (t) => {
  const store = tmpStore(t);
  store.settings.digestEnabled = true;
  store.cards.push({ id: 'a', title: '<!channel> & co', repoPath: '/r/app', status: 'review' });
  const slack = fakeSlack();
  await new DigestRunner({ store, slack, notion: null, now: () => NOW }).post({ targets: ['slack'] });
  assert.match(slack.posts[0].text, /&lt;!channel&gt; &amp; co/);
});

test('parsePageId は URL・ハイフン付きの ID・素の ID を読み、読めなければ空', () => {
  const id = '0123456789abcdef0123456789ABCDEF';
  assert.strictEqual(parsePageId(`https://www.notion.so/team/Daily-${id}?pvs=4`), id.toLowerCase());
  assert.strictEqual(parsePageId('01234567-89ab-cdef-0123-456789abcdef'), id.toLowerCase());
  assert.strictEqual(parsePageId(id), id.toLowerCase());
  assert.strictEqual(parsePageId('https://example.com/nope'), '');
  assert.strictEqual(parsePageId(''), '');
});

test('digestBlocks は見出し・箇条書き（URL はリンク）・ほか N 件にし、100 ブロックまでにする', () => {
  const blocks = digestBlocks({
    summary: '対象: app',
    sections: [
      { heading: 'マージしたもの（1件）', items: [{ text: 'A', url: 'https://x/pull/1' }], more: 0 },
      { heading: 'レビュー待ち（0件）', items: [], more: 0 },
      { heading: '止まっているもの（60件）', items: Array.from({ length: 50 }, (_, i) => ({ text: `s${i}`, url: 'javascript:alert(1)' })), more: 10 },
    ],
    footer: '使った金額: $1.00',
  });
  assert.strictEqual(blocks[0].type, 'paragraph');
  assert.strictEqual(blocks[1].type, 'heading_2');
  const a = blocks[2].bulleted_list_item.rich_text;
  assert.strictEqual(a[0].text.content, 'A');
  assert.strictEqual(a[2].text.link.url, 'https://x/pull/1');
  assert.strictEqual(blocks[4].paragraph.rich_text[0].text.content, 'なし');
  // http(s) でない URL はリンクにしない
  assert.strictEqual(blocks[6].bulleted_list_item.rich_text.length, 1);
  assert.ok(blocks.length <= 100);
});

test('NotionPoster: 設定したページの下に子ページを作る。トークンもページもなければ例外', async (t) => {
  const calls = [];
  const orig = global.fetch;
  t.after(() => (global.fetch = orig));
  global.fetch = async (url, init) => {
    calls.push({ url: String(url), init });
    return new Response(JSON.stringify({ url: 'https://notion.so/new' }), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  const fake = (secret, config) => ({ context: () => ({ secret: () => secret, config }) });
  const page = '0123456789abcdef0123456789abcdef';
  const res = await new NotionPoster({ trackers: fake('ntn_x', { parentPage: page }) }).post({ title: 'T', summary: 's', sections: [], footer: 'f' });
  assert.strictEqual(res.url, 'https://notion.so/new');
  assert.strictEqual(calls[0].url, 'https://api.notion.com/v1/pages');
  assert.strictEqual(calls[0].init.headers.Authorization, 'Bearer ntn_x');
  assert.ok(calls[0].init.headers['Notion-Version']);
  const body = JSON.parse(calls[0].init.body);
  assert.strictEqual(body.parent.page_id, page);
  assert.strictEqual(body.properties.title.title[0].text.content, 'T');
  await assert.rejects(new NotionPoster({ trackers: fake('', { parentPage: page }) }).post({}), /Notion/);
  await assert.rejects(new NotionPoster({ trackers: fake('ntn_x', { parentPage: '' }) }).post({}), /まとめを書き込むページ/);
});

test('Notion は設定の「連携」に出て、トークンとページを確かめる', () => {
  assert.strictEqual(trackers.get('notion'), notionProvider);
  assert.throws(() => notionProvider.validateConfig({}, { token: 'xoxb-1' }), /ntn_/);
  assert.throws(() => notionProvider.validateConfig({ parentPage: 'nope' }, {}), /読めません/);
  notionProvider.validateConfig({ parentPage: '0123456789abcdef0123456789abcdef' }, { token: 'ntn_abc' });
});

test('まとめのスケジュール: 指示は要らず、投稿先が1つ以上要る。Issue の監視とは両立しない', () => {
  const rule = { kind: 'daily', hour: 18, minute: 0 };
  assert.strictEqual(ScheduleModel.scheduleError({ repoPath: '/r', rule, digest: { targets: [] } }), 'まとめの投稿先を1つ以上選んでください');
  assert.strictEqual(ScheduleModel.scheduleError({ repoPath: '/r', rule, digest: { targets: ['slack'] } }), '');
  const s = ScheduleModel.cleanSchedule({ id: 'a', repoPath: '/r', rule, digest: { period: 'week', scope: 'all', targets: ['notion', 'x'] }, issues: { labels: [] } }, { now: NOW });
  assert.deepStrictEqual(s.digest, { period: 'week', scope: 'all', targets: ['notion'] });
  assert.strictEqual(s.issues, null);
  assert.strictEqual(s.title, '日・週のまとめ');
  assert.strictEqual(ScheduleModel.cleanSchedule({ id: 'b', repoPath: '/r', rule, prompt: 'x' }, { now: NOW }).digest, null);
});

function setupScheduler(t) {
  const store = tmpStore(t);
  const clock = { now: NOW - 60 * 1000 };
  const agents = { shuttingDown: false, notified: [], createTask() { throw new Error('カードは作らない'); }, notify(c, kind, title, body) { this.notified.push({ kind, title, body }); } };
  const digest = { on: false, calls: [], result: { posted: ['slack'], errors: [] }, enabled() { return this.on; }, async post(p) { this.calls.push(p); return this.result; } };
  const sch = new Scheduler({ store, agents, digest, now: () => clock.now, exists: () => true, setTimer: () => ({}), clearTimer: () => {} });
  const s = sch.create({ repoPath: '/r/app', title: '', rule: { kind: 'daily', hour: 18, minute: 0 }, digest: { period: 'day', scope: 'repo', targets: ['slack'] } });
  return { store, clock, agents, digest, sch, s };
}

test('スケジューラ: 時刻になったら、まとめを投稿する（カードは作らない）。設定がオフなら見送る', async (t) => {
  const { clock, digest, sch, s, store } = setupScheduler(t);
  assert.strictEqual(s.nextRunAt, NOW);
  assert.strictEqual(s.prompt, '');
  clock.now = NOW + 1000;
  await sch.tick();
  assert.strictEqual(digest.calls.length, 0);
  assert.strictEqual(s.runs[0].status, 'skipped');
  assert.match(s.runs[0].message, /オフ/);

  digest.on = true;
  clock.now = NOW + 24 * HOUR + 1000;
  await sch.tick();
  assert.deepStrictEqual(digest.calls[0], { period: 'day', scope: 'repo', repoPath: '/r/app', targets: ['slack'] });
  assert.strictEqual(s.runs[0].status, 'ok');
  assert.strictEqual(s.runs[0].message, 'まとめを Slack に投稿しました');
  assert.strictEqual(s.lastRunAt, clock.now);
  assert.strictEqual(store.cards.length, 0);
});

test('スケジューラ: 投稿に失敗したら記録して通知する。「今すぐ実行」は結果の文を返す', async (t) => {
  const { clock, digest, agents, sch, s } = setupScheduler(t);
  digest.on = true;
  digest.result = { posted: [], errors: ['Slack: no'] };
  clock.now = NOW + 1000;
  await sch.tick();
  assert.strictEqual(s.lastStatus, 'failed');
  assert.strictEqual(agents.notified.length, 1);
  assert.match(agents.notified[0].body, /Slack: no/);

  await assert.rejects(sch.runDigest(s.id), /Slack: no/);
  digest.result = { posted: ['slack', 'notion'], errors: [] };
  assert.strictEqual(await sch.runDigest(s.id), 'まとめを Slack・Notion に投稿しました');
  assert.strictEqual(s.lastStatus, 'ok');
});

test('スケジューラ: 予定から大きく遅れたまとめは見送る（追いつく設定がなければ）', async (t) => {
  const { clock, digest, sch, s } = setupScheduler(t);
  digest.on = true;
  clock.now = NOW + 60 * 60 * 1000;
  await sch.tick();
  assert.strictEqual(digest.calls.length, 0);
  assert.strictEqual(s.runs[0].status, 'missed');
});

test('設定: 既定はオフ。アプリ全体の設定（全般）で、変えたときだけ保存し、オンのときだけメニューに出す', (t) => {
  const store = tmpStore(t);
  assert.strictEqual(store.settings.digestEnabled, false);
  const root = path.join(__dirname, '..');
  const main = fs.readFileSync(path.join(root, 'main.js'), 'utf8');
  assert.match(main, /'digestEnabled', 'weeklyResetDay'/);
  assert.match(main, /digestEnabled: patch\.digestEnabled === true/);
  assert.match(main, /handle\('digest:preview'/);
  assert.match(fs.readFileSync(path.join(root, 'src/remote.js'), 'utf8'), /'digest:post'/);
  const renderer = fs.readFileSync(path.join(root, 'renderer/renderer.js'), 'utf8');
  assert.match(renderer, /id="sDigest" \$\{s\.digestEnabled === true \? 'checked' : ''\}/);
  assert.match(renderer, /\$\('sDigest'\)\.checked !== \(s\.digestEnabled === true\) \? \{ digestEnabled:/);
  assert.match(renderer, /\$\('digestBtn'\)\.classList\.toggle\('hidden', settings\.digestEnabled !== true\)/);
  assert.match(fs.readFileSync(path.join(root, 'renderer/index.html'), 'utf8'), /id="digestBtn" class="nav-item hidden"/);
  // まとめはプロジェクトごとの設定ではない
  assert.ok(!require('../src/store').REPO_SETTING_KEYS?.includes('digestEnabled'));
});

test('まとめと Notion の言葉は4言語すべてに訳があり、差し込み名が一致する', () => {
  const root = path.join(__dirname, '..');
  const keys = new Set();
  for (const f of ['src/digest.js', 'src/notion.js', 'renderer/digest-view.js']) {
    for (const m of fs.readFileSync(path.join(root, f), 'utf8').matchAll(/\btr\('((?:\\'|[^'])*)'/g)) keys.add(Function(`return '${m[1]}'`)());
  }
  for (const f of notionProvider.configFields) for (const k of ['label', 'placeholder', 'help']) if (f[k] && /[぀-ヿ一-鿿]/.test(f[k])) keys.add(f[k]);
  for (const g of notionProvider.guide) keys.add(g);
  const ph = (s) => [...String(s).matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort().join(',');
  for (const key of keys) {
    for (const lang of ['en', 'es', 'fr', 'zh']) {
      assert.ok(I18n.has(key, lang), `${lang} に訳がありません: ${key}`);
      I18n.setLanguage(lang);
      assert.strictEqual(ph(I18n.tr(key)), ph(key), `${lang} の差し込みが違います: ${key}`);
    }
  }
});
