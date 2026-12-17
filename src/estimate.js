'use strict';
// 始める前の見積もり。似たタスク探し（similar.js）で見つけた、前に完了した似たタスクの
// かかった時間・金額・差し戻しの回数から「だいたい 15 分・$0.8・差し戻し率 30%」を出す。
// - 時間・金額は真ん中の値（中央値）。1つだけ大きく外れたタスクに引っぱられないように
// - 差し戻し率は、差し戻しの回数を数えているタスク（sendBacks がある）のうち、1回以上差し戻したものの割合
// - 見積もりが大きいときは、サブタスクに分ける・より強いモデルを使う、を勧める

const { findSimilarTasks } = require('./similar');

const BIG_MINUTES = 45; // これ以上かかりそうなら「大きい」
const BIG_USD = 3; // これ以上かかりそうなら「大きい」
const HIGH_SENDBACK = 0.5; // これ以上差し戻していたら「差し戻しが多い」
const MIN_PROMPT = 8; // 指示がこれより短いうちは比べない（似ている・似ていないを決められない）

function median(xs) {
  const v = xs.filter((x) => Number.isFinite(x) && x > 0).sort((a, b) => a - b);
  if (!v.length) return null;
  const m = Math.floor(v.length / 2);
  return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2;
}

// きりのよい分（10 分までは 1 分きざみ、60 分までは 5 分、その先は 10 分）
function roundMinutes(min) {
  if (!(min > 0)) return null;
  if (min < 1) return 1;
  if (min <= 10) return Math.round(min);
  if (min <= 60) return Math.round(min / 5) * 5;
  return Math.round(min / 10) * 10;
}

// きりのよい金額（$1 未満は 2 桁、$10 未満は 1 桁、その先は整数）
function roundUsd(usd) {
  if (!(usd > 0)) return null;
  if (usd < 0.01) return 0.01;
  if (usd < 1) return Math.round(usd * 100) / 100;
  if (usd < 10) return Math.round(usd * 10) / 10;
  return Math.round(usd);
}

/**
 * 似たタスク（完了したもの）から見積もりを作る
 * @param {object[]} cards 似たタスクのカード（似ている順）
 * @returns {object|null} 似たタスクが無ければ null
 */
function estimateFrom(cards) {
  const list = (cards || []).filter(Boolean);
  if (!list.length) return null;
  const minutes = roundMinutes(median(list.map((c) => (Number(c.runMs) || 0) / 60000)));
  const usd = roundUsd(median(list.map((c) => Number(c.costUsd) || 0)));
  const counted = list.filter((c) => Number.isFinite(c.sendBacks));
  const sendBackRate = counted.length ? counted.filter((c) => c.sendBacks > 0).length / counted.length : null;
  const big = (minutes != null && minutes >= BIG_MINUTES) || (usd != null && usd >= BIG_USD);
  const manySendBacks = sendBackRate != null && counted.length >= 2 && sendBackRate >= HIGH_SENDBACK;
  return {
    count: list.length,
    minutes,
    usd,
    sendBackRate: sendBackRate == null ? null : Math.round(sendBackRate * 100) / 100,
    sendBackCounted: counted.length,
    suggestSplit: big,
    suggestStrongerModel: big || manySendBacks,
    similar: list.slice(0, 3).map((c) => ({ id: c.id, title: c.title })),
  };
}

/**
 * これから作るタスク（タイトルと指示）の見積もり
 * @param {{title?: string, prompt?: string}} draft
 * @param {object[]} cards ボードのカード（同じリポジトリの、完了した、会話でないものだけを比べる）
 * @param {{repoPath?: string, isChat?: (c: object) => boolean}} opts
 */
function estimateTask(draft, cards, { repoPath, isChat = (c) => c.kind === 'chat' } = {}) {
  const title = String((draft && draft.title) || '');
  const prompt = String((draft && draft.prompt) || '');
  if ((title + prompt).replace(/\s+/g, '').length < MIN_PROMPT) return null;
  const pool = (cards || []).filter((c) => c && c.status === 'done' && (!repoPath || c.repoPath === repoPath) && !isChat(c));
  if (!pool.length) return null;
  const target = { id: '\0draft', title, prompt };
  return estimateFrom(findSimilarTasks(target, pool).map((r) => r.card));
}

module.exports = { estimateTask, estimateFrom, roundMinutes, roundUsd, median, BIG_MINUTES, BIG_USD, HIGH_SENDBACK };
