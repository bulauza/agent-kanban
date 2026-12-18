// 全部のリポジトリを1枚で見るボード（renderer/all-board-model.js・all-board-view.js）と、タイムラインの「全部のリポジトリ」を確かめる
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const I18n = require('../renderer/i18n.js');
const M = require('../renderer/all-board-model.js');
const Timeline = require('../renderer/timeline-model.js');

const read = (rel) => fs.readFileSync(path.join(__dirname, '..', rel), 'utf8');

test.after(() => I18n.setLanguage('ja'));

test('リポジトリの色: 名前で決まり、タブどうしは重ならない', () => {
  assert.strictEqual(M.folderName('/Users/a/work/app/'), 'app');
  assert.strictEqual(M.folderName('C:\\src\\tool'), 'tool');
  // 同じ名前なら、別の場所でも同じ色（名前だけで決める）
  assert.strictEqual(M.colorIndex('/a/web'), M.colorIndex('/b/web'));
  const one = M.colorsFor([]);
  assert.strictEqual(one('/a/web'), M.PALETTE[M.colorIndex('/a/web')]);
  // 色の数だけタブがあっても、全部ちがう色になる
  const tabs = Array.from({ length: M.PALETTE.length }, (_, i) => `/r/repo-${i}`);
  const color = M.colorsFor(tabs);
  assert.strictEqual(new Set(tabs.map(color)).size, M.PALETTE.length);
  // 何度作っても同じ
  assert.deepStrictEqual(tabs.map(M.colorsFor(tabs)), tabs.map(color));
  // 同じ色の番号になる2つでも、タブにあればずらす
  const names = ['x0', 'x1', 'x2', 'x3', 'x4', 'x5', 'x6', 'x7', 'x8', 'x9', 'x10', 'x11', 'x12'];
  const a = names.find((n) => names.some((m) => m !== n && M.colorIndex(m) === M.colorIndex(n)));
  const b = names.find((m) => m !== a && M.colorIndex(m) === M.colorIndex(a));
  const c2 = M.colorsFor([`/p/${a}`, `/p/${b}`]);
  assert.notStrictEqual(c2(`/p/${a}`), c2(`/p/${b}`));
  assert.strictEqual(c2(`/p/${a}`), M.PALETTE[M.colorIndex(a)], '先のタブは名前どおりの色');
});

test('slimCard: 重い項目だけ外し、元のカードは変えない', () => {
  const c = { id: '1', title: 't', status: 'running', repoPath: '/a', priority: 'high', timeline: [{ p: 'run', at: 1 }], prompt: 'long', lastText: 'x', sessions: [1], activity: {} };
  const s = M.slimCard(c);
  for (const k of M.HEAVY_KEYS) assert.ok(!(k in s), k);
  assert.deepStrictEqual(s, { id: '1', title: 't', status: 'running', repoPath: '/a', priority: 'high', timeline: [{ p: 'run', at: 1 }] });
  assert.strictEqual(c.prompt, 'long');
  assert.strictEqual(M.slimCard(null), null);
});

const cards = [
  { id: 'a1', repoPath: '/a', status: 'todo', createdAt: 1 },
  { id: 'a2', repoPath: '/a', status: 'todo', createdAt: 2 },
  { id: 'a3', repoPath: '/a', status: 'todo', createdAt: 3, priority: 'low' },
  { id: 'b1', repoPath: '/b', status: 'todo', createdAt: 0, priority: 'high' },
  { id: 'b2', repoPath: '/b', status: 'review', createdAt: 5 },
  { id: 'b3', repoPath: '/b', status: 'review', createdAt: 4, questions: [{ id: 'q' }] },
  { id: 'a4', repoPath: '/a', status: 'running', createdAt: 6 },
  { id: 'a5', repoPath: '/a', status: 'queued', createdAt: 7, queuedAt: 10 },
  { id: 'b4', repoPath: '/b', status: 'queued', createdAt: 8, queuedAt: 20, priority: 'high' },
  { id: 'b5', repoPath: '/b', status: 'done', createdAt: 1, finishedAt: 100 },
  { id: 'a6', repoPath: '/a', status: 'done', createdAt: 2, finishedAt: 200 },
  // ボードに出さないもの
  { id: 'chat', repoPath: '/a', status: 'running', kind: 'chat', createdAt: 9 },
  { id: 'later', repoPath: '/a', status: 'todo', later: { until: 1 }, createdAt: 9 },
  { id: 'sub', repoPath: '/b', status: 'running', subtaskOf: { parent: 'b2', key: 'k' }, createdAt: 9 },
  { id: 'z1', repoPath: '/z', status: 'running', createdAt: 9 }, // タブにないリポジトリ
];

test('build: 4つの列に分け、あなた待ち → 優先度 → 新しい順に並べる', () => {
  const d = M.build(cards, { repos: ['/a', '/b'] });
  const ids = Object.fromEntries(d.columns.map((c) => [c.stage, c.cards.map((x) => x.id)]));
  assert.deepStrictEqual(ids.todo, ['b1', 'a2', 'a1', 'a3']);
  assert.deepStrictEqual(ids.running, ['b4', 'a5', 'a4']);
  assert.deepStrictEqual(ids.review, ['b3', 'b2']);
  assert.deepStrictEqual(ids.done, ['a6', 'b5'], '完了は終わった順');
  // 会話・あとで・タブにないリポジトリは出さない。サブタスクは親に数だけ
  const all = d.columns.flatMap((c) => c.cards.map((x) => x.id));
  for (const id of ['chat', 'later', 'sub', 'z1']) assert.ok(!all.includes(id), id);
  assert.strictEqual(d.childCount.get('b2'), 1);
  assert.strictEqual(d.attention, 1);
  assert.strictEqual(d.running, 2, '会話は数えない（サブタスクは数える）');
  assert.deepStrictEqual(
    d.repos.map((r) => [r.name, r.total, r.attention, r.hidden]),
    [
      ['a', 6, 0, false],
      ['b', 5, 1, false],
    ]
  );
});

test('build: 隠したリポジトリは列から外すが、実行中の数には入れる', () => {
  const d = M.build(cards, { repos: ['/a', '/b'], hidden: ['/b'] });
  const all = d.columns.flatMap((c) => c.cards);
  assert.ok(all.every((c) => c.repoPath === '/a'));
  assert.strictEqual(d.repos[1].hidden, true);
  assert.strictEqual(d.running, 2);
  assert.strictEqual(d.attention, 0);
});

test('build: 完了が多いときは新しいものから決まった数だけ出す', () => {
  const many = Array.from({ length: 35 }, (_, i) => ({ id: `d${i}`, repoPath: '/a', status: 'done', finishedAt: i }));
  const d = M.build(many, { repos: ['/a'] });
  const done = d.columns.find((c) => c.stage === 'done');
  assert.strictEqual(done.cards.length, M.DONE_LIMIT);
  assert.strictEqual(done.more, 5);
  assert.strictEqual(done.cards[0].id, 'd34');
  assert.strictEqual(M.build(many, { repos: ['/a'], doneLimit: 40 }).columns[3].more, 0);
});

test('queueOrder: 全部のリポジトリを通して、今すぐ始める → 優先度 → 待ち始めた順（親の優先度を引き継ぐ）', () => {
  const q = M.queueOrder([
    { id: 'p', status: 'review', priority: 'high' },
    { id: 'x', repoPath: '/a', status: 'queued', queuedAt: 1 },
    { id: 'y', repoPath: '/b', status: 'queued', queuedAt: 2, priority: 'high' },
    { id: 's', repoPath: '/b', status: 'queued', queuedAt: 3, subtaskOf: { parent: 'p' } },
    { id: 'n', repoPath: '/a', status: 'queued', queuedAt: 9, priority: 'low', startNow: true },
    { id: 'c', repoPath: '/a', status: 'queued', queuedAt: 0, kind: 'chat' },
  ]);
  assert.deepStrictEqual([...q.entries()], [['n', 1], ['y', 2], ['s', 3], ['x', 4]]);
});

test('隠すリポジトリの保存: 壊れた値・使えない保存先でも止まらない', () => {
  const mem = new Map();
  const st = { getItem: (k) => (mem.has(k) ? mem.get(k) : null), setItem: (k, v) => mem.set(k, v) };
  assert.deepStrictEqual(M.loadHidden(st), []);
  M.saveHidden(st, M.toggleHidden([], '/a'));
  assert.deepStrictEqual(M.loadHidden(st), ['/a']);
  assert.deepStrictEqual(M.toggleHidden(['/a', '/b'], '/a'), ['/b']);
  mem.set(M.HIDDEN_KEY, '{bad');
  assert.deepStrictEqual(M.loadHidden(st), []);
  mem.set(M.HIDDEN_KEY, '[1,"/c",""]');
  assert.deepStrictEqual(M.loadHidden(st), ['/c']);
  const broken = { getItem: () => { throw new Error('x'); }, setItem: () => { throw new Error('x'); } };
  assert.deepStrictEqual(M.loadHidden(broken), []);
  assert.doesNotThrow(() => M.saveHidden(broken, ['/a']));
});

test('タイムライン: リポジトリごとにまとめられる', () => {
  const now = 10 * 60 * 60 * 1000;
  const mk = (id, repo, from) => ({ id, title: id, repoPath: repo, status: 'running', startedAt: now - from, timeline: [{ p: 'run', at: now - from }] });
  const d = Timeline.build([mk('a', '/a', 3600e3), mk('b', '/b', 1800e3), mk('c', '/a', 600e3)], { now, group: 'repo' });
  assert.ok(Timeline.GROUPS.includes('repo'));
  assert.strictEqual(Timeline.normalizeGroup('repo'), 'repo');
  assert.deepStrictEqual(d.rows.map((r) => r.repo), ['/a', '/b', '/a']);
  assert.deepStrictEqual(d.groups.map((g) => [g.repo, g.rows.map((r) => r.id)]).sort(), [['/a', ['a', 'c']], ['/b', ['b']]]);
  // エージェントごとは今までどおり
  const g = Timeline.build([mk('a', '/a', 3600e3)], { now, group: 'agent' });
  assert.strictEqual(g.groups[0].agent, 'claude');
});

test('画面・メインプロセスにつながっている', () => {
  const html = read('renderer/index.html');
  assert.match(html, /data-view="all"/);
  assert.match(html, /id="allBoardView"/);
  assert.ok(html.indexOf('locales/all-board.js') < html.indexOf('all-board-model.js'));
  assert.ok(html.indexOf('board-columns.js') < html.indexOf('all-board-model.js'));
  assert.ok(html.indexOf('../src/priority.js') < html.indexOf('all-board-model.js'));
  assert.ok(html.indexOf('all-board-model.js') < html.indexOf('renderer.js'));
  assert.ok(html.indexOf('renderer.js') < html.indexOf('all-board-view.js'));
  assert.strictEqual(require('../renderer/app-view.js').normalizeView('all'), 'all');
  const main = read('main.js');
  assert.match(main, /tabCards = tabPaths\.filter\(\(p\) => p !== store\.settings\.repoPath\)\.flatMap\(\(p\) => agents\.publicCards\(p\)\.map\(AllBoardModel\.slimCard\)\)/);
  assert.match(main, /return \{ settings: store\.settings, repoTabs, tabCards, runningAll,/);
  const r = read('renderer/renderer.js');
  assert.match(r, /if \(state\.view === 'all'\) return renderAllBoardView\(\);/);
  assert.match(r, /\$\('allBoardView'\)\.classList\.toggle\('hidden', state\.view !== 'all'\)/);
  assert.match(r, /id="repoTabAll"/);
  // 「実行中 N/上限」と「今すぐ始める」は、全部のリポジトリで数える
  assert.match(r, /running: Math\.max\(running, globalRunning\(\)\)/);
  assert.match(r, /const running = allCards\(\)\.filter/);
  // タイムラインと承認と質問は、同じ色とカードの開き方を使う
  const tl = read('renderer/timeline-view.js');
  assert.match(tl, /data-scope=/);
  assert.match(tl, /openCardInRepo\(id, repo\)/);
  assert.match(read('renderer/inbox-view.js'), /repoColor\(c\.repoPath\)/);
});

test('表示文はすべて訳がある', () => {
  require('../renderer/locales/all-board.js');
  const src = read('renderer/all-board-view.js') + read('renderer/timeline-view.js');
  const keys = new Set([...src.matchAll(/\btr\(\s*('(?:\\'|[^'])*')/g)].map((m) => Function(`return ${m[1]}`)()));
  keys.add('全部のリポジトリ');
  keys.add('全部のリポジトリのカードを、1枚のボードで見ます');
  assert.ok(keys.size > 30);
  for (const lang of ['en', 'es', 'fr', 'zh']) {
    I18n.setLanguage(lang);
    for (const k of keys) if (!['、', '高', '中', '低'].includes(k)) assert.notStrictEqual(I18n.tr(k), k, `${lang}: ${k}`);
  }
});
