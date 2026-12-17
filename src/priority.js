'use strict';
// タスクの優先度（高・中・低）と、実行の順番・席を譲るタスクの選び方。
// メインプロセス（src/agent.js の pump）と、レンダラ（カードの印・「今すぐ始める」ボタン）の両方から使う。
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.Priority = api;
})(typeof self !== 'undefined' ? self : this, function () {
  const LEVELS = ['high', 'normal', 'low'];
  const RANK = { high: 2, normal: 1, low: 0 };
  const DEFAULT = 'normal';

  // 知らない値・空は「中」
  function clean(v) {
    const s = String(v || '').trim().toLowerCase();
    return LEVELS.includes(s) ? s : DEFAULT;
  }

  function rank(p) {
    return RANK[clean(p)];
  }

  // 待機中のタスクを始める順: 優先度の高い順、同じなら待ち始めた順
  // priorityOf: カードの優先度を返す関数（サブタスクが親の優先度を引き継ぐときなど）
  function compareQueue(a, b, priorityOf = (c) => c.priority) {
    return rank(priorityOf(b)) - rank(priorityOf(a)) || (Number(a.queuedAt) || 0) - (Number(b.queuedAt) || 0);
  }

  // 席を譲ってもらうタスクを1つ選ぶ: 待っているタスクより優先度が低いもののうち、いちばん低いもの。
  // 同じなら、いちばん新しく始めたもの（やり直しになる作業が少ない）
  // running: 席を譲れる実行中のカード（呼ぶ側で、会話・一時停止中などは外しておく）
  function pickYield(running, waitingPriority, priorityOf = (c) => c.priority) {
    const need = rank(waitingPriority);
    const list = running.filter((c) => rank(priorityOf(c)) < need);
    list.sort((a, b) => rank(priorityOf(a)) - rank(priorityOf(b)) || (Number(b.startedAt) || 0) - (Number(a.startedAt) || 0));
    return list[0] || null;
  }

  return { LEVELS, DEFAULT, clean, rank, compareQueue, pickYield };
});
