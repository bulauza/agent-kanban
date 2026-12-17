// 不安定なテスト（CI のチェック・ジョブ）を見分ける。
// CI の自動修正やマージキューで出たチェックの結果（落ちた・通った）をリポジトリごとに記録し、
// タスクと関係なく落ちたり通ったりするものを「不安定」とする。
//
// 記録: { repo, name, card, sha, ok, at, workAt, src }
//   - name: チェック（ジョブ）の名前。マージキューでは「run」などのスクリプトの名前
//   - workAt: 通ったときの記録だけ。そのタスクでエージェントが最後に動き出した時刻（コードを変えたかの目安）
//   - src: 'ci'（PR の CI）/ 'queue'（マージキューのテスト）
//
// 「不安定」とするのは、直近 30 日（一覧から外したあとの分だけ）の記録で、次のどちらかに当たるもの
//   1. 同じコミットで、落ちたあとに通った（やり直しで通った）
//   2. 2 つ以上の別のタスクで落ちていて、そのうちどこかで、コードを変えずに通った
//      （同じコミットで通った、または落ちたあとにエージェントが動かないまま通った）

const WINDOW_MS = 30 * 24 * 60 * 60 * 1000;
const MAX_RUNS = 3000;
const MIN_TASKS = 2;

const str = (v, n = 300) => String(v ?? '').slice(0, n);

/** 保存されていた記録を整える（形の違うもの・古すぎるものは捨てる） */
function cleanRuns(raw, now = Date.now()) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  for (const r of raw) {
    if (!r || typeof r !== 'object' || !r.repo || !r.name || !r.card) continue;
    const at = Number(r.at) || 0;
    if (!at || now - at > WINDOW_MS) continue;
    const x = { repo: str(r.repo, 1000), name: str(r.name), card: str(r.card, 100), sha: str(r.sha, 80), ok: r.ok === true, at, src: r.src === 'queue' ? 'queue' : 'ci' };
    if (x.ok) x.workAt = Number(r.workAt) || 0;
    out.push(x);
  }
  return out.slice(-MAX_RUNS);
}

/** 一覧から外した時刻 { [repo]: { [name]: at } } を整える */
function cleanDismissed(raw) {
  const out = {};
  if (!raw || typeof raw !== 'object') return out;
  for (const [repo, m] of Object.entries(raw)) {
    if (!m || typeof m !== 'object') continue;
    const x = {};
    for (const [name, at] of Object.entries(m)) if (Number(at) > 0) x[name] = Number(at);
    if (Object.keys(x).length) out[repo] = x;
  }
  return out;
}

/**
 * 1 つの結果を記録する。同じタスク・同じチェックの直前の記録と、コミットも結果も同じなら記録しない（見回りで何度も見るため）
 * @returns {boolean} 記録したら true
 */
function recordRun(runs, { repo, name, card, sha, ok, at = Date.now(), workAt = 0, src = 'ci' }) {
  if (!repo || !name || !card) return false;
  let last = null;
  for (let i = runs.length - 1; i >= 0; i--) {
    const r = runs[i];
    if (r.repo === repo && r.name === name && r.card === card) {
      last = r;
      break;
    }
  }
  if (last && last.sha === String(sha || '') && last.ok === !!ok) return false;
  const x = { repo, name: str(name), card: String(card), sha: String(sha || ''), ok: !!ok, at, src: src === 'queue' ? 'queue' : 'ci' };
  if (x.ok) x.workAt = Number(workAt) || 0;
  runs.push(x);
  if (runs.length > MAX_RUNS) runs.splice(0, runs.length - MAX_RUNS);
  return true;
}

/** 古い記録を消す */
function prune(runs, now = Date.now()) {
  const keep = runs.filter((r) => now - r.at <= WINDOW_MS);
  if (keep.length === runs.length) return false;
  runs.splice(0, runs.length, ...keep);
  return true;
}

/**
 * 1 つのチェックが不安定か
 * @returns {{ name: string, flaky: boolean, sameCommit: boolean, acrossTasks: boolean, tasks: number, fails: number, passes: number, lastAt: number }}
 */
function flakyInfo(runs, repo, name, { now = Date.now(), since = 0 } = {}) {
  const from = Math.max(now - WINDOW_MS, Number(since) || 0);
  const mine = runs.filter((r) => r.repo === repo && r.name === name && r.at > from);
  const failTasks = new Set();
  let sameCommit = false;
  let unchanged = false;
  let fails = 0;
  let passes = 0;
  let lastAt = 0;
  const lastFail = new Map(); // タスクごとの、直前に落ちた記録
  for (const r of mine.slice().sort((a, b) => a.at - b.at)) {
    lastAt = Math.max(lastAt, r.at);
    if (!r.ok) {
      fails++;
      failTasks.add(r.card);
      lastFail.set(r.card, r);
      continue;
    }
    passes++;
    const f = lastFail.get(r.card);
    if (!f) continue;
    if (f.sha && f.sha === r.sha) {
      sameCommit = true;
      unchanged = true;
    } else if ((r.workAt || 0) <= f.at) {
      unchanged = true;
    }
    lastFail.delete(r.card);
  }
  const acrossTasks = failTasks.size >= MIN_TASKS && unchanged;
  return { name, flaky: sameCommit || acrossTasks, sameCommit, acrossTasks, tasks: failTasks.size, fails, passes, lastAt };
}

/** リポジトリの不安定なチェックの一覧（新しい順） */
function flakyList(runs, repo, { now = Date.now(), dismissed = {} } = {}) {
  const names = [...new Set(runs.filter((r) => r.repo === repo).map((r) => r.name))];
  return names
    .map((name) => flakyInfo(runs, repo, name, { now, since: (dismissed[repo] || {})[name] }))
    .filter((x) => x.flaky)
    .sort((a, b) => b.lastAt - a.lastAt);
}

function isFlaky(runs, repo, name, opts = {}) {
  const dismissed = opts.dismissed || {};
  return flakyInfo(runs, repo, name, { now: opts.now, since: (dismissed[repo] || {})[name] }).flaky;
}

/** そのタスクで前に落ちたことのあるチェックの名前 */
function failedBefore(runs, repo, card) {
  return [...new Set(runs.filter((r) => r.repo === repo && r.card === card && !r.ok).map((r) => r.name))];
}

module.exports = { WINDOW_MS, MAX_RUNS, MIN_TASKS, cleanRuns, cleanDismissed, recordRun, prune, flakyInfo, flakyList, isFlaky, failedBefore };
