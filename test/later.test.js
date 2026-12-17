// タスクの「あとで」: renderer/later.js と、AgentManager の置く・戻す・時刻で戻して知らせる処理
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const I18n = require('../renderer/i18n');
const Later = require('../renderer/later');
const { Store } = require('../src/store');
const { AgentManager } = require('../src/agent');

const root = path.join(__dirname, '..');
const HOUR = 3600 * 1000;

function setup() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wk-later-'));
  const repo = path.join(tmp, 'repo');
  fs.mkdirSync(repo);
  const g = (...a) => execFileSync('git', a, { cwd: repo });
  g('init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(repo, 'README.md'), 'hello\n');
  g('add', '.');
  g('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'init');
  const store = new Store(path.join(tmp, 'data', 'board.json'));
  Object.assign(store.settings, { repoPath: repo, maxParallel: 1 });
  const agents = new AgentManager(store, { mcpScript: path.join(root, 'src', 'permission-mcp.js'), mcpDir: path.join(tmp, 'data', 'mcp'), nodeBin: process.execPath, noMergeQueueResume: true });
  const launched = [];
  agents.launch = async (c) => {
    launched.push(c.id);
  };
  const notes = [];
  agents.on('notification', (n) => notes.push(n));
  const card = (extra = {}) => Object.assign(agents.createCard({ title: 'T', prompt: 'p' }), extra);
  return { store, agents, launched, notes, card };
}

test('Later: 置けるタスクと、置けないわけ', () => {
  assert.strictEqual(Later.parkError({ status: 'todo' }), '');
  assert.strictEqual(Later.parkError({ status: 'review' }), '');
  assert.strictEqual(Later.parkError({ status: 'failed' }), '');
  for (const c of [
    { status: 'running' },
    { status: 'queued' },
    { status: 'done' },
    { status: 'review', afterDone: true },
    { status: 'todo', kind: 'chat' },
    { status: 'todo', subtaskOf: { parent: 'x' } },
    { status: 'review', subtasks: { phase: 'run' } },
    { status: 'review', relay: { waiting: { children: [] } } },
    { status: 'review', mergeQueue: { state: 'waiting' } },
    null,
  ]) assert.ok(Later.parkError(c), JSON.stringify(c));
});

test('Later: 戻す時刻の整え方・よく使う時刻・時刻が来たカード・置き場の並び', () => {
  const now = new Date(2026, 11, 17, 10, 30).getTime(); // 木曜 10:30
  assert.deepStrictEqual(Later.cleanAt(null, now), { at: null });
  assert.deepStrictEqual(Later.cleanAt('', now), { at: null });
  assert.deepStrictEqual(Later.cleanAt(now + 1000.7, now), { at: now + 1000 });
  assert.ok(Later.cleanAt(now, now).error, '今の時刻は過ぎたものとする');
  assert.ok(Later.cleanAt('abc', now).error);
  assert.ok(Later.cleanAt(now + Later.MAX_AHEAD + 1, now).error);

  const p = Object.fromEntries(Later.presets(now).map((x) => [x.key, new Date(x.at)]));
  assert.strictEqual(p.hour.getTime(), now + HOUR);
  assert.strictEqual(p.tonight.getHours(), 20);
  assert.strictEqual(p.tomorrow.getDate(), 18);
  assert.strictEqual(p.tomorrow.getHours(), 9);
  assert.strictEqual(p.monday.getDay(), 1);
  assert.strictEqual(p.monday.getDate(), 21);
  // 19 時を過ぎたら「今夜」は出さない。月曜に開いたら来週の月曜
  assert.ok(!Later.presets(new Date(2026, 11, 17, 19, 5).getTime()).some((x) => x.key === 'tonight'));
  const mon = Later.presets(new Date(2026, 11, 21, 8, 0).getTime()).find((x) => x.key === 'monday');
  assert.strictEqual(new Date(mon.at).getDate(), 28);

  const cards = [
    { id: 'a', later: { at: now + 2 * HOUR, since: 1 } },
    { id: 'b', later: { at: null, since: 5 } },
    { id: 'c', later: { at: now - 1, since: 2 } },
    { id: 'd' },
    { id: 'e', later: { at: null, since: 9 } },
  ];
  assert.deepStrictEqual(Later.due(cards, now).map((c) => c.id), ['c']);
  assert.deepStrictEqual(Later.parkedList(cards).map((c) => c.id), ['c', 'a', 'e', 'b']);

  const ms = new Date(2026, 0, 2, 3, 4).getTime();
  assert.strictEqual(Later.toInputValue(ms), '2026-01-02T03:04');
  assert.strictEqual(Later.fromInputValue('2026-01-02T03:04'), ms);
  assert.ok(Number.isNaN(Later.fromInputValue('')));
});

test('あとでに置く・時刻を変える・手で戻す（通知は出さない）', () => {
  const { agents, notes, card } = setup();
  const c = card();
  const now = Date.now();
  agents.setLater(c.id, now + HOUR, now);
  assert.deepStrictEqual(c.later, { at: now + HOUR, since: now });
  // 置いたまま時刻だけ変える（置いた時刻はそのまま）
  agents.setLater(c.id, null, now + 10);
  assert.deepStrictEqual(c.later, { at: null, since: now });
  assert.throws(() => agents.setLater(c.id, now - 1, now), /過ぎています/);
  agents.returnLater(c.id);
  assert.strictEqual(c.later, null);
  assert.strictEqual(c.status, 'todo', '列（状態）はそのまま');
  assert.strictEqual(notes.length, 0);
  agents.returnLater(c.id); // 置いていなければ何もしない
});

test('置けないタスクはエラー', () => {
  const { agents, card } = setup();
  const r = card({ status: 'running' });
  assert.throws(() => agents.setLater(r.id, null), /止めてから/);
  const d = card({ status: 'done' });
  assert.throws(() => agents.setLater(d.id, null), /完了/);
});

test('時刻が来たら列に戻して知らせる（日時のないものは残す）', () => {
  const { agents, notes, card } = setup();
  const now = Date.now();
  const a = card({ title: 'A' });
  const b = card({ title: 'B', status: 'review' });
  agents.setLater(a.id, now + HOUR, now);
  agents.setLater(b.id, null, now);
  agents.wakeLater(now + HOUR - 1);
  assert.ok(a.later);
  agents.wakeLater(now + HOUR);
  assert.strictEqual(a.later, null);
  assert.ok(b.later, '日時のないものは手で戻すまで残す');
  assert.strictEqual(notes.length, 1);
  assert.strictEqual(notes[0].kind, 'later');
  assert.strictEqual(notes[0].cardId, a.id);
  assert.match(notes[0].title, /A/);
  agents.wakeLater(now + 2 * HOUR);
  assert.strictEqual(notes.length, 1, '2回は知らせない');
});

test('あとでに置いたタスクを開始したら、あとでから戻す', () => {
  const { agents, card } = setup();
  const c = card();
  agents.setLater(c.id, null);
  agents.start(c.id);
  assert.strictEqual(c.later, null);
  assert.notStrictEqual(c.status, 'todo');
});

test('画面・遠隔操作・モバイルにつながっている', () => {
  const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');
  const main = read('main.js');
  for (const ch of ['card:setLater', 'card:returnLater']) {
    assert.ok(main.includes(`handle('${ch}'`), ch);
    assert.ok(read('src/remote.js').includes(`'${ch}'`), ch);
    assert.ok(read('preload.js').includes(`'${ch}'`), ch);
  }
  const html = read('renderer/index.html');
  assert.ok(html.indexOf('later.js') > 0 && html.indexOf('"later.js"') < html.indexOf('renderer.js'));
  assert.ok(html.includes('locales/later.js'));
  assert.ok(read('mobile/assets/board-model.js').includes('!c.later'));
  const model = require('../mobile/assets/board-model.js');
  if (typeof model.model === 'function') {
    const m = model.model([{ id: 'x', status: 'todo', later: { at: null } }, { id: 'y', status: 'todo' }]);
    assert.deepStrictEqual(m.columnCards(m.columns()[0].key).map((c) => c.id), ['y']);
  }
});

test('あとでの文言は4言語に訳され、差し込み名が一致する', () => {
  const keys = new Set();
  const re = /(?:^|[^A-Za-z0-9_$])tr\(\s*'((?:\\.|[^'\\])*)'/g;
  const later = fs.readFileSync(path.join(root, 'renderer/later.js'), 'utf8');
  const renderer = fs.readFileSync(path.join(root, 'renderer/renderer.js'), 'utf8');
  const part = renderer.slice(renderer.indexOf('// ---------------- あとで ----------------'), renderer.indexOf('// タスクに紐づかない会話を始める'));
  for (const src of [later, part]) for (const m of src.matchAll(re)) keys.add(m[1].replace(/\\(.)/g, '$1'));
  keys.delete('タスクが見つかりません');
  keys.delete('閉じる');
  keys.delete('開く');
  keys.delete('キャンセル');
  assert.ok(keys.size > 20);
  const ph = (s) => [...String(s).matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();
  for (const k of keys) {
    for (const lang of ['en', 'es', 'fr', 'zh']) {
      assert.ok(I18n.has(k, lang), `${lang}: ${k}`);
      I18n.setLanguage(lang);
      assert.deepStrictEqual(ph(I18n.tr(k)), ph(k), k);
    }
  }
  I18n.setLanguage('ja');
});
