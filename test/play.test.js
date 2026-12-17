// 遊びの要素（renderer/play.js）: 日ごとの記録・連続日数・実績・レベルと、つなぎ込み
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const P = require('../renderer/play');
const AgentSprite = require('../renderer/agent-sprite');
const I18n = require('../renderer/i18n.js');

const root = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');
const at = (y, m, d, h = 12) => new Date(y, m - 1, d, h).getTime();
const days = (...list) => Object.fromEntries(list.map((k) => [k, { done: 1, merged: 0 }]));

test.afterEach(() => I18n.setLanguage('ja'));

test('日付はその PC の時刻で区切り、月・年をまたいで足し引きできる', () => {
  assert.equal(P.dayKey(at(2026, 12, 17, 0)), '2026-12-17');
  assert.equal(P.dayKey(at(2026, 12, 17, 23)), '2026-12-17');
  assert.equal(P.addDays('2026-12-31', 1), '2027-01-01');
  assert.equal(P.addDays('2026-03-01', -1), '2026-02-28');
  assert.equal(P.addDays('2024-03-01', -1), '2024-02-29');
});

test('連続日数: 今日まで続いた日数。今日がまだ 0 件なら昨日までで数え、1日空いたら切れる', () => {
  const d = days('2026-12-15', '2026-12-16', '2026-12-17');
  assert.equal(P.streak(d, '2026-12-17'), 3);
  assert.equal(P.streak(d, '2026-12-18'), 3); // 今日はまだ。昨日まで 3 日
  assert.equal(P.streak(d, '2026-12-19'), 0); // 昨日も 0 件なので切れた
  assert.equal(P.streak(days('2026-12-13', '2026-12-15', '2026-12-16'), '2026-12-16'), 2);
  assert.equal(P.streak({}, '2026-12-17'), 0);
  assert.equal(P.streak({ '2026-12-17': { done: 0, merged: 3 } }, '2026-12-17'), 0); // マージだけの日は数えない
  assert.equal(P.streak(days('2026-12-30', '2026-12-31', '2027-01-01'), '2027-01-01'), 3);
});

test('いちばん長い連続日数', () => {
  assert.equal(P.longestStreak(days('2026-12-01', '2026-12-02', '2026-12-05', '2026-12-06', '2026-12-07', '2026-12-09')), 3);
  assert.equal(P.longestStreak({}), 0);
  assert.equal(P.longestStreak({ bad: { done: 4 }, '2026-12-01': { done: 1 } }), 1);
});

test('レベル: 完了の合計が L² - 1 件でレベル L（3件で2、8件で3、15件で4）。次までの進みも出す', () => {
  assert.deepEqual(P.levelOf(0), { level: 1, from: 0, to: 3, progress: 0 });
  assert.equal(P.levelOf(2).level, 1);
  assert.equal(P.levelOf(3).level, 2);
  assert.equal(P.levelOf(7).level, 2);
  assert.equal(P.levelOf(8).level, 3);
  assert.equal(P.levelOf(99).level, 10);
  assert.equal(P.levelOf(5).progress, 2 / 5);
  assert.equal(P.levelOf(-4).level, 1);
  assert.equal(P.levelOf('x').level, 1);
  const top = P.levelOf(1e9);
  assert.equal(top.level, P.MAX_LEVEL);
  assert.equal(top.to, null);
  assert.equal(top.progress, 1);
});

test('実績は 8〜12 個以上あり、id が重ならず、名前と条件は 4 言語の訳がある', () => {
  const list = P.ACHIEVEMENTS;
  assert.ok(list.length >= 8 && list.length <= 20, String(list.length));
  assert.equal(new Set(list.map((a) => a.id)).size, list.length);
  const missing = [];
  for (const a of list) for (const k of [a.title, a.desc]) for (const lang of ['en', 'es', 'fr', 'zh']) if (!I18n.has(k, lang)) missing.push(`${lang}: ${k}`);
  assert.deepEqual(missing, []);
});

test('実績の判定: 記録の数から、条件を満たした実績を返す', () => {
  const p = P.emptyPlay();
  assert.deepEqual(P.earned(p), []);
  p.totals = { done: 1, merged: 0 };
  assert.deepEqual(P.earned(p), ['firstDone']);
  p.totals.merged = 1;
  p.days = { '2026-12-15': { done: 5, merged: 0 }, '2026-12-16': { done: 1, merged: 0 }, '2026-12-17': { done: 1, merged: 0 } };
  p.maxParallel = 3;
  p.reviewFixed = 1;
  p.comebacks = 1;
  p.nightDone = 1;
  assert.deepEqual(P.earned(p).sort(), ['comeback', 'day5', 'firstDone', 'firstMerge', 'nightOwl', 'parallel3', 'reviewFixed', 'streak3'].sort());
  p.totals.done = 100;
  p.maxParallel = 5;
  const all = P.earned(p);
  for (const id of ['done50', 'done100', 'parallel5']) assert.ok(all.includes(id), id);
  assert.ok(!all.includes('streak7') && !all.includes('day10'));
});

test('取ったばかりの実績: 前になくて今ある id だけ。前がなければ（開いたばかり）出さない', () => {
  assert.deepEqual(P.newlyUnlocked({ achievements: { firstDone: 1 } }, { achievements: { firstDone: 1, firstMerge: 2 } }), ['firstMerge']);
  assert.deepEqual(P.newlyUnlocked(null, { achievements: { firstDone: 1 } }), []);
  assert.deepEqual(P.newlyUnlocked({ achievements: {} }, { achievements: { nope: 1 } }), []);
});

test('ファイルの値を整える: 壊れていても落ちず、知らない実績・変な日付は捨てる', () => {
  assert.deepEqual(P.cleanPlay(null), P.emptyPlay());
  assert.deepEqual(P.cleanPlay('x'), P.emptyPlay());
  const p = P.cleanPlay({ days: { '2026-12-17': { done: 2, merged: '1' }, nope: { done: 3 }, '2026-12-16': { done: 0, merged: 0 } }, totals: { done: -3, merged: 4.7 }, maxParallel: 'a', achievements: { firstDone: 123, unknown: 5 }, counted: { done: ['a', 1, null] } });
  assert.deepEqual(p.days, { '2026-12-17': { done: 2, merged: 1 } });
  assert.deepEqual(p.totals, { done: 0, merged: 4 });
  assert.equal(p.maxParallel, 0);
  assert.deepEqual(p.achievements, { firstDone: 123 });
  assert.deepEqual(p.counted, { done: ['a'], merged: [] });
});

// ---- カードの変化から記録する ----
const card = (id, o = {}) => ({ id, status: 'running', ...o });
function run(steps, now = at(2026, 12, 17)) {
  let snaps = null;
  let play = P.emptyPlay();
  const unlocked = [];
  for (const cards of steps) {
    const r = P.step(snaps, cards, play, typeof now === 'function' ? now() : now);
    snaps = r.snaps;
    play = r.play;
    unlocked.push(...r.unlocked);
  }
  return { play, unlocked };
}

test('開いたばかり（前の写しがない）では数えない。完了したら今日の完了に 1 足し、同じカードは 2 度数えない', () => {
  const first = run([[card('a', { status: 'done' })]]);
  assert.equal(first.play.totals.done, 0);
  const r = run([[card('a')], [card('a', { status: 'review' })], [card('a', { status: 'done' })], [card('a', { status: 'running' })], [card('a', { status: 'review' })]]);
  assert.equal(r.play.totals.done, 1);
  assert.deepEqual(r.play.days, { '2026-12-17': { done: 1, merged: 0 } });
  assert.deepEqual(r.unlocked, ['firstDone']);
  assert.ok(r.play.achievements.firstDone > 0);
});

test('止まっても質問・承認待ちなら完了に数えない。チャットは数えない', () => {
  const r = run([[card('a'), card('c', { kind: 'chat' })], [card('a', { status: 'review', questions: [{}] }), card('c', { kind: 'chat', status: 'done' })]]);
  assert.equal(r.play.totals.done, 0);
});

test('マージしたら、完了とマージの両方に数える。PR を作っただけはマージに数えない', () => {
  const r = run([[card('a', { status: 'review' }), card('b', { status: 'review' })], [card('a', { status: 'review', mergedInto: ['main'] }), card('b', { status: 'review', prUrl: 'u', prState: 'OPEN' })]]);
  assert.equal(r.play.totals.merged, 1);
  assert.equal(r.play.totals.done, 1); // a はマージで完了に数える。b は review のまま（前から止まっていた）
  assert.deepEqual(r.unlocked.sort(), ['firstDone', 'firstMerge']);
  const pr = run([[card('b', { status: 'review', prUrl: 'u', prState: 'OPEN' })], [card('b', { status: 'done', prUrl: 'u', prState: 'MERGED' })]]);
  assert.equal(pr.play.totals.merged, 1);
});

test('同時に動いた数のいちばん多い数を覚え、3 つで「並列の達人」', () => {
  const r = run([[card('a'), card('b'), card('c'), card('d', { kind: 'chat' })]]);
  assert.equal(r.play.maxParallel, 3);
  assert.deepEqual(r.unlocked, ['parallel3']);
});

test('レビューで直すよう言われた（reviewFix・PR のレビューコメント）カードをマージしたら「差し戻しからの合格」', () => {
  const r = run([
    [card('a', { status: 'review', prUrl: 'u', prState: 'OPEN', prReview: { items: [{ key: 'k' }] } })],
    [card('a', { status: 'running', prUrl: 'u', prState: 'OPEN', reviewFix: { running: true } })],
    [card('a', { status: 'review', prUrl: 'u', prState: 'OPEN' })],
    [card('a', { status: 'done', prUrl: 'u', prState: 'MERGED' })],
  ]);
  assert.equal(r.play.reviewFixed, 1);
  assert.ok(r.unlocked.includes('reviewFixed'));
  // 直すよう言われていないカードのマージでは取れない
  const plain = run([[card('b', { status: 'review' })], [card('b', { status: 'review', mergedInto: ['main'] })]]);
  assert.equal(plain.play.reviewFixed, 0);
});

test('失敗したカードをやり直して完了させたら「転んでも起きる」', () => {
  const r = run([[card('a')], [card('a', { status: 'failed' })], [card('a', { status: 'running' })], [card('a', { status: 'review' })]]);
  assert.equal(r.play.comebacks, 1);
  assert.ok(r.unlocked.includes('comeback'));
});

test('深夜に完了したら「夜ふかし」。日をまたいで続けると連続日数が伸びる', () => {
  const night = run([[card('a')], [card('a', { status: 'done' })]], at(2026, 12, 17, 2));
  assert.ok(night.unlocked.includes('nightOwl'));
  let t = at(2026, 12, 15);
  let snaps = null;
  let play = P.emptyPlay();
  for (const id of ['a', 'b', 'c']) {
    for (const st of ['running', 'done']) ({ snaps, play } = P.step(snaps, [card(id, { status: st })], play, t));
    t += 24 * 60 * 60 * 1000;
  }
  assert.equal(P.summary(play, at(2026, 12, 17)).streak, 3);
  assert.ok(play.achievements.streak3);
  const s = P.summary(play, at(2026, 12, 17));
  assert.equal(s.today, 1);
  assert.equal(s.total, 3);
  assert.equal(s.level.level, 2);
});

test('step は渡した記録を書き換えず、変わらなければ changed は false', () => {
  const play = P.emptyPlay();
  const r1 = P.step(null, [card('a', { status: 'review' })], play, at(2026, 12, 17));
  const r2 = P.step(r1.snaps, [card('a', { status: 'review' })], r1.play, at(2026, 12, 17));
  assert.equal(r2.changed, false);
  const r3 = P.step(r2.snaps, [card('a', { status: 'done' })], r2.play, at(2026, 12, 17));
  assert.equal(r3.changed, true);
  assert.equal(r2.play.totals.done, 0);
  assert.deepEqual(play, P.emptyPlay());
});

test('ロボットの飾り: レベルが上がるほど増え、10 で王冠', () => {
  const d1 = AgentSprite.decorFor(1);
  assert.deepEqual(d1, { hat: null, tool: null, tip: null, badge: false, twin: null, sparkle: false, scarf: false, crown: false });
  assert.ok(AgentSprite.decorFor(2).tip);
  assert.ok(AgentSprite.decorFor(3).badge);
  assert.ok(AgentSprite.decorFor(5).twin);
  assert.ok(AgentSprite.decorFor(7).sparkle);
  assert.ok(AgentSprite.decorFor(8).scarf);
  const top = AgentSprite.decorFor(10);
  assert.ok(top.crown && !top.twin);
  assert.deepEqual(AgentSprite.decorFor('x'), d1);
});

test('ロボットの飾りは描くときに重なり、レベル 0 では何も足さない', () => {
  const th = { warn: '#f00', run: '#0f0', ok: '#0f0', err: '#f00', line: '#333', accent: '#00f' };
  const paint = () => {
    const cells = [];
    AgentSprite.drawCharacter((x, y, w, h, c) => cells.push([x, y, w, h, c].join()), 0, 0, 'robot', '#d97757', 'idle', 1, th);
    return cells;
  };
  AgentSprite.setLevel(0);
  const plain = paint();
  AgentSprite.setLevel(10);
  const crowned = paint();
  AgentSprite.setLevel(0);
  assert.ok(crowned.some((c) => c.endsWith('#f2cc60')), '王冠の金色');
  assert.ok(!plain.some((c) => c.endsWith('#f2cc60')));
  assert.deepEqual(paint(), plain);
});

test('装備: マージした数で帽子、差し戻しなしでマージした数で道具。同じ場所はいちばん上のものを付ける', () => {
  const p = P.emptyPlay();
  assert.deepEqual([P.gearOf(p).hat, P.gearOf(p).tool], [null, null]);
  p.totals.merged = 3;
  p.cleanMerged = 1;
  assert.deepEqual([P.gearOf(p).hat, P.gearOf(p).tool], ['cap', 'wrench']);
  p.totals.merged = 40;
  p.cleanMerged = 20;
  const g = P.gearOf(p);
  assert.deepEqual([g.hat, g.tool], ['wizard', 'pen']);
  assert.ok(g.items.every((x) => x.got));
  assert.equal(new Set(P.GEAR.map((x) => x.id)).size, P.GEAR.length);
  const missing = [];
  for (const x of P.GEAR) for (const k of [x.title, x.desc]) for (const lang of ['en', 'es', 'fr', 'zh']) if (!I18n.has(k, lang)) missing.push(`${lang}: ${k}`);
  assert.deepEqual(missing, []);
  // 付いたばかりの装備
  const before = P.emptyPlay();
  before.totals.merged = 2;
  const after = P.cleanPlay(before);
  after.totals.merged = 3;
  assert.deepEqual(P.newGear(before, after), ['cap']);
  assert.deepEqual(P.newGear(null, after), []);
});

test('差し戻しなしのマージ: レビューで直したものは数えず、前の記録からは覚えているマージで数え直す', () => {
  const { play } = run([
    [card('a', { status: 'review' }), card('b', { status: 'review' })],
    [card('a', { status: 'review' }), card('b', { status: 'review', reviewFix: true })],
    [card('a', { status: 'done', mergedInto: ['main'] }), card('b', { status: 'done', mergedInto: ['main'] })],
  ]);
  assert.equal(play.totals.merged, 2);
  assert.equal(play.cleanMerged, 1);
  assert.equal(play.reviewFixed, 1);
  assert.equal(P.cleanPlay({ counted: { merged: ['a', 'b', 'c'] }, reworked: ['b'] }).cleanMerged, 2);
  assert.equal(P.cleanPlay({ cleanMerged: 7, counted: { merged: ['a'] } }).cleanMerged, 7);
});

test('練習を最後までやると、最初の実績「はじめの一歩」を取る。2 度目は何もしない', () => {
  const r = P.completePractice(P.emptyPlay(), 5);
  assert.equal(r.changed, true);
  assert.deepEqual(r.unlocked, ['practice']);
  assert.equal(r.play.achievements.practice, 5);
  assert.equal(P.ACHIEVEMENTS[0].id, 'practice');
  const again = P.completePractice(r.play, 9);
  assert.equal(again.changed, false);
  assert.equal(again.play.achievements.practice, 5);
  assert.equal(P.cleanPlay({ practice: 3 }).practice, 1);
});

test('つなぎ込み: 練習を終えたら main に知らせて記録する', () => {
  assert.match(read('preload.js'), /practiceDone: \(\) => call\('onboarding:practiceDone'\)/);
  assert.match(read('main.js'), /handle\('onboarding:practiceDone'[\s\S]{0,120}store\.completePractice\(\)/);
  assert.match(read('renderer/onboarding.js'), /step === 'finish' && !tour\.finished\)[\s\S]{0,200}practiceDone\(\)/);
  const { Store } = require('../src/store');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'play-'));
  const st = new Store(path.join(dir, 'board.json'));
  assert.deepEqual(st.completePractice(1).unlocked, ['practice']);
  assert.equal(st.completePractice(2).changed, false);
});

test('ロボットの装備は描くときに重なり、王冠があるときは帽子より王冠', () => {
  const th = { warn: '#f00', run: '#0f0', ok: '#0f0', err: '#f00', line: '#333', accent: '#00f' };
  const paint = (decor) => {
    const cells = [];
    AgentSprite.drawCharacter((x, y, w, h, c) => cells.push([x, y, w, h, c].join()), 0, 0, 'robot', '#d97757', 'idle', 1, th, { decor });
    return cells;
  };
  const plain = paint({ level: 1 });
  const capped = paint({ level: 1, hat: 'cap', tool: 'hammer' });
  assert.ok(capped.some((c) => c.endsWith('#3b82f6')), 'キャップの青');
  assert.ok(capped.some((c) => c.endsWith('#a0703c')), 'ハンマーの柄');
  assert.ok(!plain.some((c) => c.endsWith('#3b82f6')));
  assert.equal(AgentSprite.decorFor(10, { hat: 'cap' }).hat, null);
  assert.equal(AgentSprite.decorFor(1, { hat: 'nope', tool: 'pen' }).hat, null);
  assert.equal(AgentSprite.decorFor(1, { tool: 'pen' }).tool, 'pen');
  AgentSprite.setLevel(1, { hat: 'helmet' });
  const cells = [];
  AgentSprite.drawCharacter((x, y, w, h, c) => cells.push(c), 0, 0, 'cat', '#d97757', 'idle', 1, th);
  AgentSprite.setLevel(0);
  assert.ok(cells.includes('#f2b705'), 'ほかのキャラクターにも帽子');
});

test('store: play を board.json に残し、読み直しても同じ。壊れた値でも読める', () => {
  const { Store } = require('../src/store');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'play-'));
  const file = path.join(dir, 'board.json');
  const st = new Store(file);
  assert.deepEqual(st.play, P.emptyPlay());
  assert.equal(st.settings.playOn, true);
  st.data.cards = [card('a')];
  let snaps = st.observePlay(null, at(2026, 12, 17)).snaps;
  st.data.cards[0].status = 'done';
  snaps = st.observePlay(snaps, at(2026, 12, 17)).snaps;
  st.flush();
  const again = new Store(file);
  assert.equal(again.play.totals.done, 1);
  assert.ok(again.play.achievements.firstDone);
  fs.writeFileSync(file, JSON.stringify({ settings: {}, cards: [], play: 'broken' }));
  assert.deepEqual(new Store(file).play, P.emptyPlay());
});

test('つなぎ込み: main がボードを送る前に記録し、ボードに play を載せ、設定 playOn を保存できる', () => {
  const main = read('main.js');
  assert.match(main, /playSnaps = store\.observePlay\(playSnaps\)\.snaps/);
  assert.match(main, /play: store\.play/);
  assert.match(main, /'playOn'/);
  const html = read('renderer/index.html');
  const order = [...html.matchAll(/<script src="([^"]+)"/g)].map((m) => m[1]);
  assert.ok(order.indexOf('milestones.js') < order.indexOf('play.js'));
  assert.ok(order.indexOf('play.js') < order.indexOf('renderer.js'));
  assert.ok(order.includes('locales/play.js'));
  assert.match(html, /id="playInfo"/);
  const r = read('renderer/renderer.js');
  assert.match(r, /playFx\.push\(before, board\)/);
  assert.match(r, /id="sPlayOn"/);
  assert.match(r, /Fx\.celebrate\('achievement'/);
});

test('画面の文言（tr）は 4 言語とも訳があり、差し込みが一致する', () => {
  const src = read('renderer/renderer.js');
  const a = src.indexOf('// ---- 遊びの要素');
  const b = src.indexOf('$(\'playInfo\')?.addEventListener', a);
  const part = src.slice(a, b) + src.slice(src.indexOf('id="sPlayOn"') - 200, src.indexOf('id="sPlayOn"') + 600);
  const keys = [...part.matchAll(/\btr\(\s*'((?:\\'|[^'])*)'/g)].map((m) => m[1]);
  assert.ok(keys.length >= 15, String(keys.length));
  const bad = [];
  for (const k of keys) {
    const names = [...k.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort().join();
    for (const lang of ['en', 'es', 'fr', 'zh']) {
      if (!I18n.has(k, lang)) bad.push(`missing ${lang}: ${k}`);
      I18n.setLanguage(lang);
      const got = [...I18n.tr(k).matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort().join();
      if (got !== names) bad.push(`ph ${lang}: ${k}`);
    }
    I18n.setLanguage('ja');
  }
  assert.deepEqual(bad, []);
});
