// 遊びの要素: 日ごとの完了・マージの記録、連続日数、実績、ロボットのレベルと装備（帽子・道具）
// - 記録はアプリ本体（main.js）がボードの変化を見て store（board.json の play）に残す。外部には送らない
// - 画面はボードと一緒に届く play を見て、ヘッダーの「今日 N 件完了」「連続 N 日」（炎のアイコン付き）・実績の一覧・レベルを出す
// - ここにあるのは全部、純粋な関数（step だけは渡した play の写しを返す）。テストは test/play.test.js
// レンダラ（<script> で読み込む。グローバルの Play）とアプリ本体・テスト（require）の両方から使う。
(function (root, factory) {
  const M = typeof module === 'object' && module.exports ? require('./milestones') : root.Milestones;
  const api = factory(M);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.Play = api;
})(typeof self !== 'undefined' ? self : this, function (Milestones) {
  const KEEP_DAYS = 400; // これより古い日の記録は捨てる
  const KEEP_IDS = 1000; // 数えたカードの id などを覚えておく数
  const NIGHT_HOURS = [0, 1, 2, 3, 4]; // 深夜（実績「夜ふかし」）
  const MAX_LEVEL = 99;
  const listOf = (v) => (Array.isArray(v) ? v : []);
  const num = (v) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Math.floor(Number(v)) : 0);
  const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

  // ---- 日付（その PC の時刻で日を区切る） ----
  const pad = (n) => String(n).padStart(2, '0');
  /** 時刻（ミリ秒）→ 'YYYY-MM-DD'（その PC の時刻の日付） */
  function dayKey(ms) {
    const d = new Date(ms);
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  }
  /** 'YYYY-MM-DD' の n 日後（負なら前） */
  function addDays(key, n) {
    const [y, m, d] = key.split('-').map(Number);
    return dayKey(new Date(y, m - 1, d + n, 12).getTime());
  }

  // ---- 記録の形 ----
  function emptyPlay() {
    return { days: {}, totals: { done: 0, merged: 0 }, maxParallel: 0, reviewFixed: 0, comebacks: 0, nightDone: 0, cleanMerged: 0, practice: 0, achievements: {}, counted: { done: [], merged: [] }, failed: [], reworked: [] };
  }
  const ids = (v) => listOf(v).filter((x) => typeof x === 'string' && x).slice(-KEEP_IDS);
  /** ファイルから読んだ値を整える（壊れていても落ちない） */
  function cleanPlay(raw) {
    const p = emptyPlay();
    if (!raw || typeof raw !== 'object') return p;
    const days = raw.days && typeof raw.days === 'object' ? raw.days : {};
    const keys = Object.keys(days).filter((k) => DAY_RE.test(k)).sort().slice(-KEEP_DAYS);
    for (const k of keys) {
      const d = { done: num(days[k] && days[k].done), merged: num(days[k] && days[k].merged) };
      if (d.done || d.merged) p.days[k] = d;
    }
    const t = raw.totals || {};
    p.totals = { done: num(t.done), merged: num(t.merged) };
    for (const k of ['maxParallel', 'reviewFixed', 'comebacks', 'nightDone', 'practice']) p[k] = num(raw[k]);
    p.practice = Math.min(1, p.practice);
    const a = raw.achievements && typeof raw.achievements === 'object' ? raw.achievements : {};
    for (const id of Object.keys(a)) if (ACHIEVEMENTS.some((x) => x.id === id)) p.achievements[id] = num(a[id]) || 1;
    p.counted = { done: ids(raw.counted && raw.counted.done), merged: ids(raw.counted && raw.counted.merged) };
    p.failed = ids(raw.failed);
    p.reworked = ids(raw.reworked);
    // 差し戻しなしでマージした数。この数を記録する前の記録なら、覚えているマージから数え直す
    p.cleanMerged = raw.cleanMerged == null ? p.counted.merged.filter((id) => !p.reworked.includes(id)).length : num(raw.cleanMerged);
    return p;
  }

  // ---- 連続日数 ----
  const doneOn = (days, k) => num(days && days[k] && days[k].done);
  /**
   * 今日まで、1日に1件以上完了した日が何日続いているか。今日がまだ 0 件なら、昨日までで数える（今日のうちに完了すれば続く）
   * @param {Record<string, {done:number}>} days
   * @param {string} today 'YYYY-MM-DD'
   */
  function streak(days, today) {
    let k = doneOn(days, today) ? today : addDays(today, -1);
    let n = 0;
    while (doneOn(days, k) && n <= KEEP_DAYS) {
      n++;
      k = addDays(k, -1);
    }
    return n;
  }
  /** いちばん長く続いた連続日数 */
  function longestStreak(days) {
    const keys = Object.keys(days || {}).filter((k) => DAY_RE.test(k) && doneOn(days, k)).sort();
    let best = 0;
    let run = 0;
    let prev = null;
    for (const k of keys) {
      run = prev && addDays(prev, 1) === k ? run + 1 : 1;
      best = Math.max(best, run);
      prev = k;
    }
    return best;
  }
  const bestDay = (days) => Math.max(0, ...Object.keys(days || {}).map((k) => doneOn(days, k)));

  // ---- レベル（完了した数の合計で上がる。レベル L になるのは合計が L² - 1 件のとき: 3件で2、8件で3、15件で4…） ----
  /**
   * @param {number} total 完了した数の合計
   * @returns {{ level: number, from: number, to: number|null, progress: number }} from: このレベルになった数 / to: 次のレベルになる数 / progress: 次までの進み（0〜1）
   */
  function levelOf(total) {
    const t = num(total);
    const level = Math.min(MAX_LEVEL, Math.max(1, Math.floor(Math.sqrt(t + 1))));
    const from = level * level - 1;
    const to = level >= MAX_LEVEL ? null : (level + 1) * (level + 1) - 1;
    return { level, from, to, progress: to == null ? 1 : Math.min(1, (t - from) / (to - from)) };
  }

  // ---- 実績 ----
  // s: stats(play) の結果。並びは一覧に出す順。icon は renderer/icons.js の名前、color は取ったときのバッジの色
  const ACHIEVEMENTS = [
    { id: 'practice', icon: 'flag', color: '#5cc8ff', title: 'はじめの一歩', desc: '練習用のリポジトリで、練習を最後までやる', test: (s) => s.practice >= 1 },
    { id: 'firstDone', icon: 'checkCircle', color: '#3fe0a5', title: 'はじめての完了', desc: 'タスクを 1 件完了する', test: (s) => s.done >= 1 },
    { id: 'firstMerge', icon: 'merge', color: '#b9adff', title: 'はじめてのマージ', desc: 'タスクを 1 件マージする', test: (s) => s.merged >= 1 },
    { id: 'day5', icon: 'rocket', color: '#5cc8ff', title: '絶好調', desc: '1日に 5 件完了する', test: (s) => s.bestDay >= 5 },
    { id: 'day10', icon: 'zap', color: '#ffbf5c', title: '止まらない', desc: '1日に 10 件完了する', test: (s) => s.bestDay >= 10 },
    { id: 'streak3', icon: 'flame', color: '#ff8a4c', title: '3日坊主じゃない', desc: '3 日続けて完了する', test: (s) => s.longest >= 3 },
    { id: 'streak7', icon: 'star', color: '#f2cc60', title: '1週間皆勤', desc: '7 日続けて完了する', test: (s) => s.longest >= 7 },
    { id: 'parallel3', icon: 'users', color: '#44d4e4', title: '並列の達人', desc: 'エージェントを 3 つ同時に動かす', test: (s) => s.maxParallel >= 3 },
    { id: 'parallel5', icon: 'bot', color: '#c99bff', title: '手が足りない', desc: 'エージェントを 5 つ同時に動かす', test: (s) => s.maxParallel >= 5 },
    { id: 'merge10', icon: 'branch', color: '#b9adff', title: 'マージ職人', desc: 'タスクを合計 10 件マージする', test: (s) => s.merged >= 10 },
    { id: 'clean5', icon: 'checkCircle', color: '#7ee787', title: '一発合格', desc: '差し戻しなしで 5 件マージする', test: (s) => s.cleanMerged >= 5 },
    { id: 'reviewFixed', icon: 'wrench', color: '#7ee787', title: '差し戻しからの合格', desc: 'レビューで直すよう言われたのを直して、マージする', test: (s) => s.reviewFixed >= 1 },
    { id: 'comeback', icon: 'refresh', color: '#ff6f8e', title: '転んでも起きる', desc: '失敗したタスクを、やり直して完了させる', test: (s) => s.comebacks >= 1 },
    { id: 'nightOwl', icon: 'moon', color: '#9d8bff', title: '夜ふかし', desc: '深夜（0時〜5時）にタスクを完了する', test: (s) => s.nightDone >= 1 },
    { id: 'done50', icon: 'medal', color: '#f2cc60', title: '50件の完了', desc: 'タスクを合計 50 件完了する', test: (s) => s.done >= 50 },
    { id: 'done100', icon: 'trophy', color: '#ffbf5c', title: '100件の完了', desc: 'タスクを合計 100 件完了する', test: (s) => s.done >= 100 },
  ];
  /** 実績の判定に使う数 */
  function stats(play) {
    const p = play || emptyPlay();
    return { done: num(p.totals && p.totals.done), merged: num(p.totals && p.totals.merged), bestDay: bestDay(p.days), longest: longestStreak(p.days), maxParallel: num(p.maxParallel), reviewFixed: num(p.reviewFixed), comebacks: num(p.comebacks), nightDone: num(p.nightDone), cleanMerged: num(p.cleanMerged), practice: num(p.practice) };
  }

  // ---- ロボットの装備（マージした数で帽子、差し戻しなしでマージした数で道具が付く） ----
  // slot: 付ける場所（hat: 頭 / tool: 手）。stat: 数える数（stats の名前）。need: その数になったら付く。並びは slot ごとに need の小さい順
  // 同じ slot では、取ったうちいちばん上のものを付ける。見た目は renderer/agent-sprite.js の drawDecor
  const GEAR = [
    { id: 'cap', slot: 'hat', stat: 'merged', need: 3, title: 'キャップ', desc: 'タスクを合計 3 件マージする' },
    { id: 'helmet', slot: 'hat', stat: 'merged', need: 15, title: '作業用ヘルメット', desc: 'タスクを合計 15 件マージする' },
    { id: 'wizard', slot: 'hat', stat: 'merged', need: 40, title: '魔法使いの帽子', desc: 'タスクを合計 40 件マージする' },
    { id: 'wrench', slot: 'tool', stat: 'cleanMerged', need: 1, title: 'スパナ', desc: '差し戻しなしで 1 件マージする' },
    { id: 'hammer', slot: 'tool', stat: 'cleanMerged', need: 5, title: 'ハンマー', desc: '差し戻しなしで 5 件マージする' },
    { id: 'pen', slot: 'tool', stat: 'cleanMerged', need: 20, title: '光るペン', desc: '差し戻しなしで 20 件マージする' },
  ];
  /**
   * 今の記録で付く装備
   * @returns {{ hat: string|null, tool: string|null, items: Array<{ id: string, slot: string, title: string, desc: string, need: number, have: number, got: boolean }> }}
   */
  function gearOf(play) {
    const s = stats(play);
    const items = GEAR.map((g) => ({ id: g.id, slot: g.slot, title: g.title, desc: g.desc, need: g.need, have: s[g.stat], got: s[g.stat] >= g.need }));
    const top = (slot) => {
      const got = items.filter((g) => g.slot === slot && g.got);
      return got.length ? got[got.length - 1].id : null;
    };
    return { hat: top('hat'), tool: top('tool'), items };
  }
  /** 前の記録になくて、今の記録で付いた装備の id（お祝いに使う）。前がなければ出さない */
  function newGear(prev, next) {
    if (!prev || !next) return [];
    const a = new Set(gearOf(prev).items.filter((g) => g.got).map((g) => g.id));
    return gearOf(next).items.filter((g) => g.got && !a.has(g.id)).map((g) => g.id);
  }
  /**
   * 練習（初めて使う人の案内）を最後までやった。実績「はじめの一歩」を取る
   * @returns {{ play: object, changed: boolean, unlocked: string[] }} play は写し
   */
  function completePractice(play, now) {
    const p = cleanPlay(play);
    if (p.practice) return { play: p, changed: false, unlocked: [] };
    p.practice = 1;
    const unlocked = earned(p).filter((id) => !(id in p.achievements));
    for (const id of unlocked) p.achievements[id] = now;
    return { play: p, changed: true, unlocked };
  }
  /** 今の記録で条件を満たしている実績の id（取ったかどうかは見ない） */
  function earned(play) {
    const s = stats(play);
    return ACHIEVEMENTS.filter((a) => a.test(s)).map((a) => a.id);
  }
  /** 前の記録になくて、今の記録で取った実績の id（画面でお祝いを出すのに使う）。前がなければ（開いたばかり）出さない */
  function newlyUnlocked(prev, next) {
    if (!prev || !next) return [];
    const a = (prev.achievements) || {};
    return Object.keys((next.achievements) || {}).filter((id) => !(id in a) && ACHIEVEMENTS.some((x) => x.id === id));
  }

  // ---- カードの変化から記録する ----
  const RUNNING = ['running'];
  /** 比べるのに使うところだけ、カードの写しを取る（カードはその場で書き換わるので） */
  function snapshot(c) {
    return {
      id: c.id,
      kind: c.kind,
      status: c.status,
      mergedInto: listOf(c.mergedInto).slice(),
      prState: c.prState,
      prUrl: c.prUrl,
      subtaskOf: c.subtaskOf ? { approved: !!c.subtaskOf.approved } : null,
      questions: listOf(c.questions).length ? [1] : [],
      permissions: listOf(c.permissions).length ? [1] : [],
      awaitingReply: !!c.awaitingReply,
      specState: c.specState,
      interrupted: !!c.interrupted,
      error: c.error ? 1 : 0,
      conflict: c.conflict ? 1 : 0,
      reworked: !!(c.reviewFix || (c.prReview && listOf(c.prReview.items).length)),
    };
  }
  // 本当にマージした（ローカルへのマージ・PR がマージされた）。PR を作っただけは数えない
  function mergedNow(a, b) {
    const before = new Set(listOf(a.mergedInto));
    return listOf(b.mergedInto).some((t) => !before.has(t)) || (b.prState === 'MERGED' && a.prState !== 'MERGED');
  }
  const remember = (list, id) => {
    if (!list.includes(id)) list.push(id);
    if (list.length > KEEP_IDS) list.splice(0, list.length - KEEP_IDS);
  };

  /**
   * カードの前の写しと今のカードをくらべて、記録を進める
   * @param {Map<string, object>|null} snaps 前の写し（id → snapshot）。null なら（開いたばかり）写しを取るだけで記録しない
   * @param {object[]} cards 今のカード（全部のリポジトリの分）
   * @param {object} play 今の記録（書き換えない）
   * @param {number} now
   * @returns {{ snaps: Map<string, object>, play: object, changed: boolean, unlocked: string[] }}
   */
  function step(snaps, cards, play, now) {
    const p = cleanPlay(play);
    const next = new Map();
    let changed = false;
    const today = dayKey(now);
    const day = () => (p.days[today] = p.days[today] || { done: 0, merged: 0 });
    const hour = new Date(now).getHours();
    let running = 0;
    for (const c of listOf(cards)) {
      if (!c || !c.id) continue;
      const b = snapshot(c);
      next.set(c.id, b);
      if (b.kind === 'chat') continue;
      if (RUNNING.includes(b.status)) running++;
      const a = snaps && snaps.get(c.id);
      if (b.reworked && !p.reworked.includes(c.id)) {
        remember(p.reworked, c.id);
        changed = true;
      }
      if (!a) continue;
      const ev = Milestones.cardEvents(a, b);
      const merged = mergedNow(a, b);
      const done = ev.includes('done') || merged;
      if (ev.includes('error') && b.status === 'failed' && !p.failed.includes(c.id)) {
        remember(p.failed, c.id);
        changed = true;
      }
      if (done && !p.counted.done.includes(c.id)) {
        remember(p.counted.done, c.id);
        p.totals.done++;
        day().done++;
        if (NIGHT_HOURS.includes(hour)) p.nightDone++;
        if (p.failed.includes(c.id)) {
          p.comebacks++;
          p.failed = p.failed.filter((x) => x !== c.id);
        }
        changed = true;
      }
      if (merged && !p.counted.merged.includes(c.id)) {
        remember(p.counted.merged, c.id);
        p.totals.merged++;
        day().merged++;
        if (p.reworked.includes(c.id)) p.reviewFixed++;
        else p.cleanMerged++;
        changed = true;
      }
    }
    if (running > p.maxParallel) {
      p.maxParallel = running;
      changed = true;
    }
    const unlocked = earned(p).filter((id) => !(id in p.achievements));
    for (const id of unlocked) p.achievements[id] = now;
    if (unlocked.length) changed = true;
    // 古い日の記録を捨てる
    const keys = Object.keys(p.days).sort();
    if (keys.length > KEEP_DAYS) for (const k of keys.slice(0, keys.length - KEEP_DAYS)) delete p.days[k];
    return { snaps: next, play: p, changed, unlocked };
  }

  /**
   * ヘッダーに出す数
   * @returns {{ today: number, todayMerged: number, streak: number, level: ReturnType<typeof levelOf>, total: number, unlocked: number, all: number }}
   */
  function summary(play, now) {
    const p = play || emptyPlay();
    const today = dayKey(now);
    const d = (p.days && p.days[today]) || {};
    const total = num(p.totals && p.totals.done);
    return { today: num(d.done), todayMerged: num(d.merged), streak: streak(p.days, today), level: levelOf(total), total, unlocked: Object.keys(p.achievements || {}).length, all: ACHIEVEMENTS.length };
  }

  return { KEEP_DAYS, MAX_LEVEL, ACHIEVEMENTS, GEAR, gearOf, newGear, completePractice, dayKey, addDays, emptyPlay, cleanPlay, streak, longestStreak, levelOf, stats, earned, newlyUnlocked, snapshot, step, summary };
});
