// タイムライン（横が時間、縦がタスク）の記録と帯の計算・画面の組み込み
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const I18n = require('../renderer/i18n.js');
const M = require('../renderer/timeline-model.js');

const MIN = 60 * 1000;
const HOUR = 60 * MIN;
const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');

test('phaseOf: 走っている・承認待ち・レビュー待ち・完了を見分ける', () => {
  assert.strictEqual(M.phaseOf({ status: 'running' }), 'run');
  assert.strictEqual(M.phaseOf({ status: 'running', permissions: [{ id: 'a' }] }), 'approval');
  assert.strictEqual(M.phaseOf({ status: 'running', questions: [{ id: 'q' }] }), 'approval');
  assert.strictEqual(M.phaseOf({ status: 'queued' }), 'queue');
  assert.strictEqual(M.phaseOf({ status: 'review' }), 'review');
  assert.strictEqual(M.phaseOf({ status: 'failed' }), 'review');
  assert.strictEqual(M.phaseOf({ status: 'review', awaitingReply: true }), 'approval');
  assert.strictEqual(M.phaseOf({ status: 'review', specState: 'pending' }), 'approval');
  assert.strictEqual(M.phaseOf({ status: 'done' }), 'done');
  assert.strictEqual(M.phaseOf({ status: 'todo' }), 'idle');
  assert.strictEqual(M.phaseOf(null), 'idle');
  assert.strictEqual(M.phaseOf({ status: 'review', later: { at: null, since: 1 } }), 'idle', '「あとで」に置いたものは人待ちに数えない');
});

test('record: 状態が変わったときだけ足し、会話や始めていないカードは記録しない', () => {
  const c = { status: 'todo' };
  assert.strictEqual(M.record(c, 1000), false);
  assert.strictEqual(c.timeline, undefined);
  c.status = 'running';
  assert.strictEqual(M.record(c, 2000), true);
  assert.strictEqual(M.record(c, 3000), false);
  c.permissions = [{ id: 'x' }];
  M.record(c, 4000);
  c.permissions = [];
  M.record(c, 5000);
  c.status = 'review';
  M.record(c, 6000);
  assert.deepStrictEqual(c.timeline.map((e) => e.p), ['run', 'approval', 'run', 'review']);
  // 時計が戻っても、前の記録より前にはしない
  c.status = 'done';
  M.record(c, 10);
  assert.strictEqual(c.timeline[c.timeline.length - 1].at, 6000);

  const chat = { kind: 'chat', status: 'running' };
  assert.strictEqual(M.record(chat, 1), false);
  assert.strictEqual(chat.timeline, undefined);
});

test('record: 記録は上限までで、古いものから消す', () => {
  const c = { status: 'running' };
  for (let i = 0; i < M.MAX_ENTRIES + 20; i++) {
    c.status = i % 2 ? 'running' : 'review';
    M.record(c, 1000 + i);
  }
  assert.strictEqual(c.timeline.length, M.MAX_ENTRIES);
  assert.strictEqual(c.timeline[c.timeline.length - 1].at, 1000 + M.MAX_ENTRIES + 19);
});

test('segmentsOf: 記録から帯を作り、終わっていない帯は今まで伸ばす', () => {
  const c = { status: 'review', timeline: [{ p: 'queue', at: 1 }, { p: 'run', at: 10 }, { p: 'approval', at: 40 }, { p: 'run', at: 50 }, { p: 'review', at: 90 }] };
  const segs = M.segmentsOf(c, 200);
  assert.deepStrictEqual(segs.map((s) => [s.p, s.from, s.to]), [['queue', 1, 10], ['run', 10, 40], ['approval', 40, 50], ['run', 50, 90], ['review', 90, 200]]);
  const t = M.totals(segs);
  assert.strictEqual(t.run, 70);
  assert.strictEqual(t.approval, 10);
  assert.strictEqual(t.review, 110);
  assert.strictEqual(t.wait, 120);
  // 完了したら帯は止まる
  const done = { status: 'done', mergedAt: 150, timeline: [{ p: 'run', at: 1 }, { p: 'review', at: 100 }, { p: 'done', at: 150 }] };
  assert.deepStrictEqual(M.segmentsOf(done, 1000).map((s) => [s.p, s.to]), [['run', 100], ['review', 150]]);
  assert.deepStrictEqual(M.markerOf(done), { at: 150, kind: 'merge' });
});

test('segmentsOf: 記録が無い前からのカードは、開始・終了・マージからおおまかに作る', () => {
  const c = { status: 'done', startedAt: 100, finishedAt: 300, mergedAt: 500 };
  const segs = M.segmentsOf(c, 1000);
  assert.deepStrictEqual(segs.map((s) => [s.p, s.from, s.to, s.est]), [['run', 100, 300, true], ['review', 300, 500, true]]);
  assert.deepStrictEqual(M.segmentsOf({ status: 'running', startedAt: 100 }, 400).map((s) => [s.p, s.from, s.to]), [['run', 100, 400]]);
  assert.deepStrictEqual(M.segmentsOf({ status: 'todo' }, 400), []);
  // PR のマージだけ分かっているとき
  assert.deepStrictEqual(M.markerOf({ status: 'done', prMergedAt: 700 }), { at: 700, kind: 'merge' });
  assert.deepStrictEqual(M.markerOf({ status: 'done', completedAt: 800 }), { at: 800, kind: 'done' });
  assert.strictEqual(M.markerOf({ status: 'review' }), null);
});

test('cleanEntries: 壊れた記録・順番の狂った記録は捨てる', () => {
  assert.deepStrictEqual(M.cleanEntries([{ p: 'run', at: 10 }, { p: 'nope', at: 20 }, null, { p: 'review', at: 5 }, { p: 'run', at: 30 }, { p: 'review', at: 40 }]), [{ p: 'run', at: 10 }, { p: 'review', at: 40 }]);
  assert.deepStrictEqual(M.cleanEntries('x'), []);
});

test('build: 期間で切り、期間に何もないタスクと会話は出さない', () => {
  const now = 100 * HOUR;
  const cards = [
    { id: 'a', title: 'A', agent: 'claude', status: 'review', timeline: [{ p: 'run', at: now - 2 * HOUR }, { p: 'review', at: now - HOUR }] },
    { id: 'old', title: 'Old', agent: 'claude', status: 'done', timeline: [{ p: 'run', at: now - 50 * HOUR }, { p: 'done', at: now - 49 * HOUR }], completedAt: now - 49 * HOUR },
    { id: 'b', title: 'B', agent: 'codex', status: 'running', timeline: [{ p: 'run', at: now - 30 * HOUR }, { p: 'approval', at: now - 3 * HOUR }, { p: 'run', at: now - 2.5 * HOUR }] },
    { id: 'c', kind: 'chat', status: 'running', timeline: [{ p: 'run', at: now - HOUR }] },
    { id: 'm', title: 'M', agent: 'codex', status: 'done', mergedAt: now - 10 * MIN, timeline: [{ p: 'done', at: now - 10 * MIN }] },
  ];
  const d = M.build(cards, { range: '24h', now });
  assert.strictEqual(d.from, now - 24 * HOUR);
  assert.deepStrictEqual(d.rows.map((r) => r.id), ['b', 'a', 'm']);
  const b = d.rows.find((r) => r.id === 'b');
  assert.strictEqual(b.segs[0].from, d.from, '期間の前から走っていた帯は、期間の始まりで切る');
  assert.strictEqual(b.totals.approval, 0.5 * HOUR);
  assert.deepStrictEqual(d.rows.find((r) => r.id === 'm').marker, { at: now - 10 * MIN, kind: 'merge' });
  assert.strictEqual(d.totals.wait, HOUR + 0.5 * HOUR);
  assert.deepStrictEqual(d.groups, []);

  const wide = M.build(cards, { range: '3d', now });
  assert.ok(wide.rows.some((r) => r.id === 'old'));

  const byAgent = M.build(cards, { range: '24h', group: 'agent', now });
  assert.deepStrictEqual(byAgent.groups.map((g) => [g.agent, g.rows.map((r) => r.id)]), [['claude', ['a']], ['codex', ['b', 'm']]]);
  assert.deepStrictEqual(M.topWaits(d.rows, 1).map((r) => r.id), ['a']);
});

test('normalizeRange / normalizeGroup / ticks', () => {
  assert.strictEqual(M.normalizeRange('7d'), '7d');
  assert.strictEqual(M.normalizeRange('nope'), '24h');
  assert.strictEqual(M.normalizeRange('__proto__'), '24h');
  assert.strictEqual(M.normalizeGroup('agent'), 'agent');
  assert.strictEqual(M.normalizeGroup(null), 'task');
  const to = new Date(2026, 11, 17, 15, 30).getTime();
  const t = M.ticks(to - 24 * HOUR, to);
  assert.ok(t.length >= 4 && t.length <= 13, String(t.length));
  for (const x of t) {
    assert.strictEqual(new Date(x).getMinutes(), 0);
    assert.ok(x >= to - 24 * HOUR && x <= to);
  }
  assert.ok(M.ticks(to - 168 * HOUR, to).every((x) => new Date(x).getHours() === 0), '7日は日の変わり目に目盛り');
});

test('Store.save で状態の変わった時刻を残す', () => {
  const Store = require('../src/store.js');
  const S = Store.Store || Store;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tl-store-'));
  const s = new S(path.join(dir, 'board.json'));
  const c = { id: 'x', title: 'X', status: 'running', repoPath: dir };
  s.data.cards.push(c);
  s.save();
  assert.deepStrictEqual(c.timeline.map((e) => e.p), ['run']);
  c.status = 'review';
  s.save();
  assert.deepStrictEqual(c.timeline.map((e) => e.p), ['run', 'review']);
  s.flush();
  const saved = JSON.parse(fs.readFileSync(path.join(dir, 'board.json'), 'utf8'));
  assert.deepStrictEqual(saved.cards[0].timeline.map((e) => e.p), ['run', 'review']);
});

test('画面: メニュー・画面の切り替え・読み込み順に入っている', () => {
  const html = read('renderer/index.html');
  assert.match(html, /data-view="timeline"/);
  assert.match(html, /id="timelineView"/);
  const order = [...html.matchAll(/<script src="([^"]+)"/g)].map((m) => m[1]);
  assert.ok(order.indexOf('locales/timeline.js') < order.indexOf('timeline-view.js'));
  assert.ok(order.indexOf('timeline-model.js') < order.indexOf('timeline-view.js'));
  assert.ok(html.includes('href="timeline.css"'));
  assert.ok(require('../renderer/app-view.js').VIEWS.includes('timeline'));
  const r = read('renderer/renderer.js');
  assert.match(r, /state\.view === 'timeline'\) return renderTimelineView\(\)/);
  assert.match(r, /\$\('timelineView'\)\.classList\.toggle\('hidden', state\.view !== 'timeline'\)/);
});

test('画面の文言は4言語とも訳があり、差し込みがそろう', () => {
  const src = read('renderer/timeline-view.js');
  const keys = [...new Set([...src.matchAll(/tr\('((?:[^'\\]|\\.)*)'/g)].map((m) => m[1]))];
  assert.ok(keys.length > 20);
  const PH = /\{(\w+)\}/g;
  for (const key of keys) {
    for (const lang of ['en', 'es', 'fr', 'zh']) {
      assert.ok(I18n.has(key, lang), `${lang}: ${key}`);
      I18n.setLanguage(lang);
      const got = [...I18n.tr(key).matchAll(PH)].map((m) => m[1]).sort().join();
      assert.strictEqual(got, [...key.matchAll(PH)].map((m) => m[1]).sort().join(), `${lang}: ${key}`);
    }
  }
  I18n.setLanguage('ja');
});
