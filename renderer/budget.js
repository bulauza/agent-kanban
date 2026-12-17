// タスクの予算（金額・時間）の上限
// - 金額（budgetUsd）: タスクの costUsd が上限に届いたら、エージェントを止めて確認する
// - 時間（budgetMinutes）: タスクが動いた時間の合計が目安を超えたら知らせる（止めない）
// プロジェクトの設定（budgetUsd / budgetMinutes）が、そのプロジェクトのタスクの既定。
// タスクごとに c.budgetUsd / c.budgetMinutes で上書きできる（undefined / null: プロジェクトの設定に従う、0: 上限なし）
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.Budget = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  const MAX_USD = 100000;
  const MAX_MINUTES = 100000;

  // 入力された金額を、0（上限なし）か正の数（セント単位に丸める）にする
  function cleanUsd(v) {
    const n = Number(v);
    if (!Number.isFinite(n) || n <= 0) return 0;
    return Math.min(MAX_USD, Math.round(n * 100) / 100);
  }

  // 入力された分を、0（上限なし）か正の整数にする
  function cleanMinutes(v) {
    const n = Number(v);
    if (!Number.isFinite(n) || n <= 0) return 0;
    return Math.min(MAX_MINUTES, Math.max(1, Math.round(n)));
  }

  // タスクで決めた上限（null / undefined / '' はプロジェクトの設定に従う）
  function cleanCardValue(v, clean) {
    if (v === null || v === undefined || v === '') return null;
    return clean(v);
  }

  /**
   * そのタスクに効いている上限
   * @returns {{ usd: number, minutes: number, usdFrom: 'task'|'project', minutesFrom: 'task'|'project' }}
   */
  function limitsOf(c, repoSettings) {
    const s = repoSettings || {};
    const own = (k, clean) => (c && c[k] !== null && c[k] !== undefined ? clean(c[k]) : null);
    const usd = own('budgetUsd', cleanUsd);
    const minutes = own('budgetMinutes', cleanMinutes);
    return {
      usd: usd !== null ? usd : cleanUsd(s.budgetUsd),
      minutes: minutes !== null ? minutes : cleanMinutes(s.budgetMinutes),
      usdFrom: usd !== null ? 'task' : 'project',
      minutesFrom: minutes !== null ? 'task' : 'project',
    };
  }

  // タスクが動いた時間の合計（ミリ秒）。動いている今の分も足す
  function runMsOf(c, now = Date.now()) {
    const done = Number(c && c.runMs) || 0;
    const live = c && c.status === 'running' && c.startedAt ? Math.max(0, now - c.startedAt) : 0;
    return done + live;
  }

  // 金額の上限に届いたか
  function overUsd(c, limits) {
    return !!(limits && limits.usd > 0 && (Number(c && c.costUsd) || 0) >= limits.usd);
  }

  // 時間の目安を超えたか
  function overMinutes(c, limits, now = Date.now()) {
    return !!(limits && limits.minutes > 0 && runMsOf(c, now) >= limits.minutes * 60000);
  }

  // 上限を上げて続けるときの、最初に出しておく新しい上限（今の金額の 2 倍くらい・きりのよい数）
  function suggestRaise(spent, limit) {
    const base = Math.max(Number(spent) || 0, Number(limit) || 0);
    if (base <= 0) return 1;
    const target = base * 2;
    const step = target < 10 ? 1 : target < 100 ? 5 : 50;
    return Math.ceil(target / step) * step;
  }

  return { cleanUsd, cleanMinutes, cleanCardValue, limitsOf, runMsOf, overUsd, overMinutes, suggestRaise, MAX_USD, MAX_MINUTES };
});
