// 節目のお祝い: ボードの前の状態と今の状態をくらべて、お祝い（または失敗の音）を出す出来事を見つける
// - diff(prev, next): カードごとの出来事 [{ id, kind }] を返す（純粋な関数）
//   kind: 'merged'（マージした・PR がマージされた・PR を作った）/ 'reviewPassed'（サブタスクをレビューして通した）
//         / 'done'（Done に入った・エージェントが正常に終わった）/ 'error'（失敗した・コンフリクトした）
//   1枚のカードにいくつも当てはまるときは、いちばん大きな節目 1 つだけにする
//   prev がない（アプリを開いて読み込んだだけ）・前になかったカードからは、何も出さない
// - summarize(events, recent, now): 集めた出来事をまとめて、1回分の演出を決める（純粋な関数）
// - collector(fire, opts): 少しのあいだ出来事を集めて、まとめて 1 回 fire する（レンダラで使う）
// レンダラ（<script> で読み込む）とテスト（require）の両方から使う。
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.Milestones = api;
})(typeof self !== 'undefined' ? self : this, function () {
  // 大きい順（1枚のカードの出来事、まとめたときの演出はこの順で選ぶ）
  const RANK = ['merged', 'reviewPassed', 'done', 'error'];
  const KIND_OF = { merged: 'merged', reviewPassed: 'reviewPassed', done: 'done' };
  const SOUND_OF = { merged: 'merge', reviewPassed: 'merge', done: 'success', error: 'error' };
  // 同じカードの同じ節目を、続けて届いた変更で二重に出さないための間
  const COOLDOWN_MS = 10000;

  const RUNNING = ['running', 'queued'];
  const listOf = (v) => (Array.isArray(v) ? v : []);
  // エージェントが止まったけれど、あなたの答え・操作を待っている（正常に終わったとは言えない）
  const waitingYou = (c) => !!(listOf(c.questions).length || listOf(c.permissions).length || c.awaitingReply || c.specState === 'pending' || c.interrupted || c.error);

  // 1枚のカードの、前の値から今の値への変化（当てはまる出来事の一覧。比べられなければ null）
  function cardFound(a, b) {
    if (!a || !b || a.id !== b.id) return null;
    const found = [];
    // マージした（ローカルへのマージ・PR がマージされた）・PR を作った
    const before = new Set(listOf(a.mergedInto));
    if (listOf(b.mergedInto).some((t) => !before.has(t))) found.push('merged');
    if (b.prState === 'MERGED' && a.prState !== 'MERGED') found.push('merged');
    if (b.prUrl && !a.prUrl) found.push('merged');
    // サブタスクをレビューして通した
    if (b.subtaskOf && b.subtaskOf.approved && !(a.subtaskOf && a.subtaskOf.approved)) found.push('reviewPassed');
    // Done に入った・エージェントが正常に終わった（チャットは返事のたびに終わるので祝わない）
    if (b.kind !== 'chat') {
      if (b.status === 'done' && a.status !== 'done') found.push('done');
      if (b.status === 'review' && RUNNING.includes(a.status) && !waitingYou(b)) found.push('done');
    }
    // 失敗した・コンフリクトした（祝わず、音だけ）
    if (b.status === 'failed' && a.status !== 'failed') found.push('error');
    if (b.conflict && !a.conflict) found.push('error');
    return found;
  }

  // 1枚のカードの、前の値から今の値への出来事を全部（重なりを除いて RANK の順）。遊びの要素の記録（play.js）で使う
  function cardEvents(a, b) {
    const found = cardFound(a, b);
    return found ? RANK.filter((k) => found.includes(k)) : [];
  }

  // 1枚のカードの、いちばん大きな節目（なければ null）
  function cardEvent(a, b) {
    const found = cardFound(a, b);
    if (!found || !found.length) return null;
    return RANK.find((k) => found.includes(k));
  }

  /**
   * ボードの前の状態と今の状態から、出来事を見つける
   * @param {{cards?: object[]}|object[]|null} prev 前のボード（またはカードの一覧）。なければ何も出さない
   * @param {{cards?: object[]}|object[]|null} next 今のボード（またはカードの一覧）
   * @returns {{id: string, kind: string}[]}
   */
  function diff(prev, next) {
    const cardsOf = (b) => (Array.isArray(b) ? b : b && Array.isArray(b.cards) ? b.cards : null);
    const pc = cardsOf(prev);
    const nc = cardsOf(next);
    if (!pc || !nc) return [];
    const old = new Map(pc.filter((c) => c && c.id).map((c) => [c.id, c]));
    const out = [];
    for (const c of nc) {
      if (!c || !c.id) continue;
      const kind = cardEvent(old.get(c.id), c);
      if (kind) out.push({ id: c.id, kind });
    }
    return out;
  }

  /**
   * 集めた出来事を、1回分の演出にまとめる
   * @param {{id: string, kind: string}[]} events
   * @param {Map<string, number>} [recent] `${id}:${kind}` → 最後に出した時刻（二重に出さないため。この関数は書き換えない）
   * @param {number} [now]
   * @returns {null | { kind: 'merged'|'reviewPassed'|'done'|'error', celebrate: string|null, sound: string, ids: string[], cheer: string[], count: number, anchor: string|null, keys: string[] }}
   *   celebrate: fx.celebrate に渡す種類（失敗だけのときは null）/ ids: その種類の出来事のカード / cheer: 喜ぶ動きをするカード
   *   count: その種類の出来事の数 / anchor: 演出の起点にするカード（1枚だけのとき）/ keys: recent に記録する鍵
   */
  function summarize(events, recent = new Map(), now = Date.now()) {
    const best = new Map(); // カードごとに、いちばん大きな節目だけ
    for (const e of listOf(events)) {
      if (!e || !e.id || !RANK.includes(e.kind)) continue;
      const at = recent.get(`${e.id}:${e.kind}`);
      if (at != null && now - at < COOLDOWN_MS) continue;
      // マージしたばかりのカードが Done に入っても、もう一度は祝わない
      if (e.kind === 'done' && ['merged', 'reviewPassed'].some((k) => recent.get(`${e.id}:${k}`) != null && now - recent.get(`${e.id}:${k}`) < COOLDOWN_MS)) continue;
      const cur = best.get(e.id);
      if (!cur || RANK.indexOf(e.kind) < RANK.indexOf(cur)) best.set(e.id, e.kind);
    }
    if (!best.size) return null;
    const kinds = [...best.values()];
    const kind = RANK.find((k) => kinds.includes(k));
    const ids = [...best].filter(([, k]) => k === kind).map(([id]) => id);
    // 喜ぶのは、祝う出来事のあったカード（失敗したカードは喜ばない）
    const cheer = [...best].filter(([, k]) => k !== 'error').map(([id]) => id);
    return {
      kind,
      celebrate: KIND_OF[kind] || null,
      sound: SOUND_OF[kind],
      ids,
      cheer,
      count: ids.length,
      anchor: ids.length === 1 ? ids[0] : null,
      keys: [...best].map(([id, k]) => `${id}:${k}`),
    };
  }

  /**
   * 出来事を少しのあいだ集めて、まとめて 1 回だけ fire(summary) する
   * @param {(s: ReturnType<typeof summarize>) => void} fire
   * @param {{ delay?: number, now?: () => number, setTimer?: Function, clearTimer?: Function }} [opts]
   */
  function collector(fire, opts = {}) {
    const delay = opts.delay == null ? 600 : opts.delay;
    const now = opts.now || (() => Date.now());
    const setTimer = opts.setTimer || ((fn, ms) => setTimeout(fn, ms));
    const recent = new Map();
    let pending = [];
    let timer = null;
    function flush() {
      timer = null;
      const t = now();
      const s = summarize(pending, recent, t);
      pending = [];
      for (const [k, at] of recent) if (t - at >= COOLDOWN_MS) recent.delete(k);
      if (!s) return null;
      for (const k of s.keys) recent.set(k, t);
      fire(s);
      return s;
    }
    return {
      // prev → next の変化を見て、出来事があれば集める
      push(prev, next) {
        const ev = diff(prev, next);
        if (!ev.length) return 0;
        pending.push(...ev);
        if (timer == null) timer = setTimer(flush, delay);
        return ev.length;
      },
      flush,
    };
  }

  return { RANK, SOUND_OF, COOLDOWN_MS, waitingYou, cardEvent, cardEvents, diff, summarize, collector };
});
