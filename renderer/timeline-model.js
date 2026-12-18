// 時間の流れで見る表示（タイムライン）のもと。
// - 記録: カードの状態が変わった時刻を c.timeline = [{ p, at }] に足していく（メインプロセスの Store.save から呼ぶ）
// - 描画用: 記録から「走っていた・順番待ち・人待ち（承認／質問）・レビュー待ち」の帯と、マージ（完了）の時点を作る
//   記録が無い前からのカードは、startedAt・finishedAt・マージの時刻からおおまかに作る（est: true）
// 画面の言葉は持たない（timeline-view.js が tr() で作る）。メインプロセス・レンダラ・テストの両方から使う。
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.TimelineModel = api;
})(typeof self !== 'undefined' ? self : this, function () {
  // 状態（p）
  //   run      エージェントが走っている
  //   queue    同時実行の空きを待っている（人待ちではない）
  //   approval 人の答え待ち（ツールの承認・質問・仕様の確認・返事待ち）
  //   review   エージェントが終わって、レビュー・マージ待ち
  //   idle     まだ始めていない・「あとで」に置いている（自分で後回しにしたので、人待ちには数えない）
  //   done     完了
  const PHASES = ['run', 'queue', 'approval', 'review', 'idle', 'done'];
  // 帯にする状態
  const BAND_PHASES = ['run', 'queue', 'approval', 'review'];
  // 人待ち（時間をむだにしているかもしれない）の状態
  const WAIT_PHASES = ['approval', 'review'];
  const MAX_ENTRIES = 300;
  const HOUR = 60 * 60 * 1000;
  const RANGES = { '24h': 24 * HOUR, '3d': 72 * HOUR, '7d': 168 * HOUR };
  const DEFAULT_RANGE = '24h';
  // repo: リポジトリごと（全部のリポジトリを出しているときだけ画面に出す）
  const GROUPS = ['task', 'agent', 'repo'];

  const num = (v) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : 0);
  const isChat = (c) => !!c && c.kind === 'chat';
  const hasItems = (a) => Array.isArray(a) && a.length > 0;

  // 今のカードの状態
  function phaseOf(c) {
    if (!c) return 'idle';
    const asking = hasItems(c.permissions) || hasItems(c.questions);
    if (c.status === 'running') return asking ? 'approval' : 'run';
    if (c.status === 'queued') return 'queue';
    if (c.later && typeof c.later === 'object') return 'idle';
    if (c.status === 'review' || c.status === 'failed') {
      if (asking || c.awaitingReply || c.specState === 'pending') return 'approval';
      return 'review';
    }
    if (c.status === 'done') return 'done';
    return 'idle';
  }

  // 状態が変わっていたら記録に足す。足したら true
  function record(c, now = Date.now()) {
    if (!c || typeof c !== 'object' || isChat(c)) return false;
    const p = phaseOf(c);
    const tl = Array.isArray(c.timeline) ? c.timeline : [];
    const last = tl[tl.length - 1];
    if (last && last.p === p) return false;
    // まだ一度も動いていないカードは記録を作らない（作っただけのカードで記録を増やさない）
    if (!last && p === 'idle') return false;
    const at = last && num(last.at) > now ? num(last.at) : now;
    tl.push({ p, at });
    if (tl.length > MAX_ENTRIES) tl.splice(0, tl.length - MAX_ENTRIES);
    c.timeline = tl;
    return true;
  }

  // 読み込んだ記録を整える（壊れたものは捨てる）
  function cleanEntries(tl) {
    if (!Array.isArray(tl)) return [];
    const out = [];
    for (const e of tl) {
      if (!e || !PHASES.includes(e.p) || !num(e.at)) continue;
      const prev = out[out.length - 1];
      if (prev && num(e.at) < prev.at) continue;
      if (prev && prev.p === e.p) continue;
      out.push({ p: e.p, at: num(e.at) });
    }
    return out;
  }

  // マージ（完了）の時点。{ at, kind: 'merge' | 'done' } か null
  function markerOf(c) {
    const merged = num(c && c.mergedAt) || num(c && c.prMergedAt);
    if (merged) return { at: merged, kind: 'merge' };
    if (c && c.status === 'done') {
      const tl = cleanEntries(c.timeline);
      const last = tl[tl.length - 1];
      const at = num(c.completedAt) || (last && last.p === 'done' ? last.at : 0);
      if (at) return { at, kind: 'done' };
    }
    return null;
  }

  // カードの帯 [{ p, from, to, est }]（to は終わっていなければ now）
  function segmentsOf(c, now = Date.now()) {
    if (!c) return [];
    const tl = cleanEntries(c.timeline);
    const out = [];
    if (tl.length) {
      for (let i = 0; i < tl.length; i++) {
        const e = tl[i];
        if (!BAND_PHASES.includes(e.p)) continue;
        const to = i + 1 < tl.length ? tl[i + 1].at : now;
        if (to > e.at) out.push({ p: e.p, from: e.at, to, est: false });
      }
      return out;
    }
    // 記録が無い前からのカード: 最後の実行と、そのあとのレビュー待ちだけをおおまかに出す
    const start = num(c.startedAt);
    if (!start) return out;
    const phase = phaseOf(c);
    const fin = num(c.finishedAt);
    const marker = markerOf(c);
    if (phase === 'run' || phase === 'queue' || (phase === 'approval' && c.status === 'running')) {
      if (now > start) out.push({ p: 'run', from: start, to: now, est: true });
      return out;
    }
    if (fin && fin > start) out.push({ p: 'run', from: start, to: fin, est: true });
    const reviewFrom = fin && fin > start ? fin : 0;
    if (reviewFrom) {
      const end = phase === 'done' ? (marker ? marker.at : 0) : now;
      if (end > reviewFrom) out.push({ p: phase === 'approval' ? 'approval' : 'review', from: reviewFrom, to: end, est: true });
    }
    return out;
  }

  // 帯を [from, to] で切る
  function clip(segs, from, to) {
    const out = [];
    for (const s of segs) {
      const a = Math.max(s.from, from);
      const b = Math.min(s.to, to);
      if (b > a) out.push({ ...s, from: a, to: b });
    }
    return out;
  }

  // 状態ごとの合計時間（ms）
  function totals(segs) {
    const t = { run: 0, queue: 0, approval: 0, review: 0, wait: 0 };
    for (const s of segs) {
      const d = Math.max(0, s.to - s.from);
      t[s.p] = (t[s.p] || 0) + d;
      if (WAIT_PHASES.includes(s.p)) t.wait += d;
    }
    return t;
  }

  const normalizeRange = (r) => (Object.prototype.hasOwnProperty.call(RANGES, r) ? r : DEFAULT_RANGE);
  const normalizeGroup = (g) => (GROUPS.includes(g) ? g : 'task');

  /**
   * 画面に出す行を作る
   * @param {object[]} cards
   * @param {{ range?: string, group?: string, now?: number, agentOf?: (c) => string }} opts
   * @returns {{ from, to, rows: object[], groups: object[], totals: object }}
   *   rows:   [{ id, title, status, agent, repo, segs, marker, totals }]（期間に何もないタスクは入れない）
   *   groups: group が agent / repo のとき [{ key, agent | repo, rows, totals }]（人待ちの長い順）。task のときは []
   */
  function build(cards, opts = {}) {
    const now = num(opts.now) || Date.now();
    const span = RANGES[normalizeRange(opts.range)];
    const from = now - span;
    const to = now;
    const agentOf = typeof opts.agentOf === 'function' ? opts.agentOf : (c) => c.agent || 'claude';
    const rows = [];
    for (const c of cards || []) {
      if (!c || isChat(c)) continue;
      const segs = clip(segmentsOf(c, now), from, to);
      let marker = markerOf(c);
      if (marker && (marker.at < from || marker.at > to)) marker = null;
      if (!segs.length && !marker) continue;
      rows.push({ id: c.id, title: c.title || '', status: c.status || '', agent: agentOf(c), repo: c.repoPath || '', segs, marker, totals: totals(segs), firstAt: segs.length ? segs[0].from : marker.at });
    }
    // 始まった順（古いものが上）。同じなら名前順
    rows.sort((a, b) => a.firstAt - b.firstAt || String(a.title).localeCompare(String(b.title)));
    const all = totals(rows.flatMap((r) => r.segs));
    const groups = [];
    const group = normalizeGroup(opts.group);
    if (group !== 'task') {
      const keyOf = group === 'repo' ? (r) => r.repo : (r) => r.agent;
      const by = new Map();
      for (const r of rows) {
        const k = keyOf(r);
        if (!by.has(k)) by.set(k, []);
        by.get(k).push(r);
      }
      for (const [key, list] of by) groups.push({ key, ...(group === 'repo' ? { repo: key } : { agent: key }), rows: list, totals: totals(list.flatMap((r) => r.segs)) });
      groups.sort((a, b) => b.totals.wait - a.totals.wait || String(a.key).localeCompare(String(b.key)));
    }
    return { from, to, rows, groups, totals: all };
  }

  // 人待ちが長かったタスクの上位（見直すきっかけにする）
  function topWaits(rows, n = 3) {
    return rows
      .filter((r) => r.totals.wait > 0)
      .slice()
      .sort((a, b) => b.totals.wait - a.totals.wait)
      .slice(0, n);
  }

  // 目盛り。期間に合わせて 1・2・3・6・12・24 時間おき（ローカル時刻のちょうど）
  function ticks(from, to, maxTicks = 12) {
    const steps = [1, 2, 3, 6, 12, 24].map((h) => h * HOUR);
    const step = steps.find((s) => (to - from) / s <= maxTicks) || 24 * HOUR;
    const d = new Date(from);
    d.setMinutes(0, 0, 0);
    if (step >= 24 * HOUR) d.setHours(0);
    else d.setHours(Math.floor(d.getHours() / (step / HOUR)) * (step / HOUR));
    const out = [];
    for (let t = d.getTime(); t <= to; ) {
      if (t >= from) out.push(t);
      const n = new Date(t);
      n.setHours(n.getHours() + step / HOUR);
      t = n.getTime();
    }
    return out;
  }

  return { PHASES, BAND_PHASES, WAIT_PHASES, RANGES, DEFAULT_RANGE, GROUPS, MAX_ENTRIES, phaseOf, record, cleanEntries, markerOf, segmentsOf, clip, totals, build, topWaits, ticks, normalizeRange, normalizeGroup };
});
