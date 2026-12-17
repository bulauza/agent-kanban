// 古い worktree の片付け: worktree ごとのディスク使用量（node_modules を含む）を数え、
// 完了・放置・持ち主のいない worktree を見分ける。消すのは AgentManager（src/agent.js）が行う
const fs = require('fs');
const path = require('path');

const STALE_DAYS = 7; // レビュー・失敗のまま、これより長く動きがなければ「放置」
const DAY_MS = 24 * 60 * 60 * 1000;
const STAT_CONCURRENCY = 64;

// 同時に動かす数をしぼる（大きな node_modules でファイルを開きすぎないように）
function limiter(n) {
  let active = 0;
  const queue = [];
  const next = () => {
    if (active >= n || !queue.length) return;
    active++;
    const { fn, resolve, reject } = queue.shift();
    Promise.resolve()
      .then(fn)
      .then(resolve, reject)
      .finally(() => {
        active--;
        next();
      });
  };
  return (fn) =>
    new Promise((resolve, reject) => {
      queue.push({ fn, resolve, reject });
      next();
    });
}

// 実際にディスクで使っている大きさ（Windows など blocks が無いときはファイルの大きさ）
function diskBytes(st) {
  return typeof st.blocks === 'number' && st.blocks >= 0 && process.platform !== 'win32' ? st.blocks * 512 : st.size;
}

/**
 * フォルダの使用量を数える。シンボリックリンクはたどらず、ハードリンク（pnpm など）は1回だけ数える
 * @returns {Promise<{ bytes: number, nodeModules: number, files: number }>}
 */
async function dirUsage(dir, { concurrency = STAT_CONCURRENCY } = {}) {
  const limit = limiter(concurrency);
  const seen = new Set();
  const total = { bytes: 0, nodeModules: 0, files: 0 };
  const add = (st, inNm) => {
    if (st.nlink > 1) {
      const key = `${st.dev}:${st.ino}`;
      if (seen.has(key)) return;
      seen.add(key);
    }
    const b = diskBytes(st);
    total.bytes += b;
    if (inNm) total.nodeModules += b;
  };
  const walk = async (p, inNm) => {
    let st;
    try {
      st = await limit(() => fs.promises.lstat(p));
    } catch {
      return;
    }
    add(st, inNm);
    if (!st.isDirectory()) {
      total.files++;
      return;
    }
    let names;
    try {
      names = await limit(() => fs.promises.readdir(p));
    } catch {
      return;
    }
    await Promise.all(names.map((n) => walk(path.join(p, n), inNm || n === 'node_modules')));
  };
  await walk(dir, path.basename(dir) === 'node_modules');
  return total;
}

// 比べるためのパス（実在すれば実体のパス。Mac・Windows は大文字小文字を区別しない）
function samePathKey(p) {
  if (!p) return '';
  let s = path.resolve(String(p));
  try {
    s = fs.realpathSync.native(s);
  } catch {
    /* もう無いフォルダ */
  }
  return process.platform === 'darwin' || process.platform === 'win32' ? s.toLowerCase() : s;
}

// カードで最後に動きがあった時刻
function lastActivity(card) {
  if (!card) return 0;
  const logs = Array.isArray(card.logs) ? card.logs : [];
  const lastLog = logs.length ? Number(logs[logs.length - 1].t) || 0 : 0;
  return Math.max(lastLog, ...['finishedAt', 'completedAt', 'startedAt', 'createdAt', 'afterDoneAt', 'queuedAt'].map((k) => Number(card[k]) || 0));
}

/**
 * worktree の種類を決める
 * - done: 完了したタスクに worktree が残っている
 * - stale: レビュー・失敗のまま staleDays 日より長く動きがない
 * - orphan: アプリの worktree 置き場（<repo>.worktrees）にあるのに、持ち主のタスクがない
 * - external: アプリの置き場の外にある、タスクと関係ない worktree（自分で作ったものなど）
 * - active: 作業中・新しいレビュー待ちなど（消さない）
 * @param {{ card?: object, busy?: boolean, related?: boolean, inStore?: boolean, now?: number, staleDays?: number }} o
 */
function classify({ card, busy = false, related = false, inStore = true, now = Date.now(), staleDays = STALE_DAYS } = {}) {
  if (!card) return inStore ? 'orphan' : 'external';
  if (busy || related) return 'active';
  if (card.status === 'done' && !card.afterDone) return 'done';
  if (['review', 'failed'].includes(card.status) && !card.conflict) {
    const last = lastActivity(card);
    if (last && now - last > staleDays * DAY_MS) return 'stale';
  }
  return 'active';
}

const CLEANABLE = new Set(['done', 'stale', 'orphan', 'external']);

module.exports = { STALE_DAYS, DAY_MS, dirUsage, samePathKey, lastActivity, classify, CLEANABLE, limiter };
