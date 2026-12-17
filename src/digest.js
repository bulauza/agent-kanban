// 日・週のまとめ: 期間のあいだにマージしたもの・今レビュー待ちのもの・今止まっているもの・使った金額を文章にする。
// 設定の「日・週のまとめを使う」（settings.digestEnabled。既定はオフ）がオンのときだけ使う。
// - buildDigest は store の中身から、まとめ（項目ごとの一覧）を作るだけ（ファイルやネットワークは触らない）
// - digestText は、コピーや Slack への投稿に使う文章にする（Notion は src/notion.js がまとめから直接ブロックを作る）
// - DigestRunner は画面とタスクスケジューラから呼ばれ、まとめを作って Slack・Notion に投稿する
const { tr } = require('../renderer/i18n');

const DAY_MS = 24 * 60 * 60 * 1000;
const PERIODS = { day: DAY_MS, week: 7 * DAY_MS };
const SCOPES = ['repo', 'all'];
const TARGETS = ['slack', 'notion'];
const MAX_ITEMS = 50; // 1つの項目に並べる上限（超えた分は「ほか N 件」にする）

const cleanPeriod = (v) => (Object.prototype.hasOwnProperty.call(PERIODS, v) ? v : 'day');
const cleanScope = (v) => (SCOPES.includes(v) ? v : 'repo');
const folderName = (p) => String(p || '').replace(/[\\/]+$/, '').split(/[\\/]/).pop() || String(p || '');
const pad2 = (n) => String(n).padStart(2, '0');
const fmtAt = (ms) => {
  const d = new Date(ms);
  return `${d.getFullYear()}/${pad2(d.getMonth() + 1)}/${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
};

// 止まっている理由（止まっていなければ空文字）
function stopReason(c) {
  if (c.status === 'failed') return tr('失敗');
  if (c.conflict) return tr('コンフリクト');
  if ((c.permissions || []).length) return tr('承認待ち');
  if (['review', 'running'].includes(c.status) && (c.awaitingReply || c.specState === 'pending')) return tr('回答待ち');
  return '';
}

const mergedAtOf = (c) => Number(c.mergedAt) || Number(c.prMergedAt) || 0;

/**
 * まとめを作る
 * @param {object} p
 * @param {object[]} p.cards すべてのカード（store.cards）
 * @param {{ at: number, repo: string, usd: number }[]} p.costLog 使った金額の記録
 * @param {'day'|'week'} p.period この24時間 / この7日間
 * @param {'repo'|'all'} p.scope このプロジェクトだけ / すべてのプロジェクト
 * @param {string} p.repoPath scope が repo のときのプロジェクト
 * @param {number} [p.now]
 */
function buildDigest({ cards = [], costLog = [], period, scope, repoPath = '', now = Date.now() }) {
  const per = cleanPeriod(period);
  const sc = cleanScope(scope);
  if (sc === 'repo' && !repoPath) throw new Error(tr('先にリポジトリを開いてください'));
  const end = now;
  const start = now - PERIODS[per];
  const inScope = (repo) => sc === 'all' || repo === repoPath;
  const list = cards.filter((c) => c && c.kind !== 'chat' && inScope(c.repoPath));
  const item = (c, extra = {}) => ({ title: String(c.title || tr('（名前なし）')), repo: folderName(c.repoPath), url: c.prUrl || '', ...extra });
  const merged = list
    .filter((c) => mergedAtOf(c) >= start && mergedAtOf(c) < end)
    .sort((a, b) => mergedAtOf(a) - mergedAtOf(b))
    .map((c) => item(c));
  const stopped = list
    .filter((c) => c.status !== 'done' && !mergedAtOf(c) && stopReason(c))
    .map((c) => item(c, { reason: stopReason(c) }));
  const review = list.filter((c) => c.status === 'review' && !mergedAtOf(c) && !stopReason(c)).map((c) => item(c));
  const usd = costLog.filter((e) => e && inScope(e.repo) && e.at >= start && e.at < end).reduce((sum, e) => sum + (Number(e.usd) || 0), 0);
  const repos = sc === 'all' ? [...new Set(list.map((c) => c.repoPath))] : [repoPath];
  return { period: per, scope: sc, start, end, target: sc === 'all' ? tr('すべてのプロジェクト') : folderName(repoPath), multiRepo: repos.length > 1, merged, review, stopped, usd };
}

function digestTitle(d) {
  const name = d.period === 'week' ? tr('週のまとめ') : tr('日のまとめ');
  return tr('{name}（{start}〜{end}）', { name, start: fmtAt(d.start), end: fmtAt(d.end) });
}

const usdText = (usd) => `$${(Math.round(usd * 100) / 100).toFixed(2)}`;

// 項目ごとの見出しと行（Slack・コピー・Notion で同じ並びにする）
function digestSections(d) {
  const line = (x) => `${d.multiRepo ? `[${x.repo}] ` : ''}${x.title}${x.reason ? tr('（{reason}）', { reason: x.reason }) : ''}`;
  const sec = (heading, items) => ({
    heading: tr('{heading}（{n}件）', { heading, n: items.length }),
    items: items.slice(0, MAX_ITEMS).map((x) => ({ text: line(x), url: x.url })),
    more: Math.max(0, items.length - MAX_ITEMS),
  });
  return [sec(tr('マージしたもの'), d.merged), sec(tr('レビュー待ち'), d.review), sec(tr('止まっているもの'), d.stopped)];
}

/** コピーや Slack に使う文章 */
function digestText(d) {
  const out = [digestTitle(d), tr('対象: {target}', { target: d.target }), ''];
  for (const s of digestSections(d)) {
    out.push(`■ ${s.heading}`);
    if (!s.items.length) out.push(`- ${tr('なし')}`);
    for (const x of s.items) out.push(`- ${x.text}${x.url ? ` ${x.url}` : ''}`);
    if (s.more) out.push(`- ${tr('ほか {n} 件', { n: s.more })}`);
    out.push('');
  }
  out.push(`■ ${tr('使った金額: {usd}', { usd: usdText(d.usd) })}`);
  return out.join('\n');
}

/**
 * まとめを作って投稿する（画面の「日・週のまとめ」と、タスクスケジューラの両方から使う）
 * deps.slack: SlackBridge（post と config を使う）/ deps.notion: { post(digest) } / deps.store: Store
 */
class DigestRunner {
  constructor({ store, slack, notion, now = Date.now }) {
    this.store = store;
    this.slack = slack;
    this.notion = notion;
    this.now = now;
  }

  enabled() {
    return this.store.settings.digestEnabled === true;
  }

  mustEnabled() {
    if (!this.enabled()) throw new Error(tr('日・週のまとめは設定でオフになっています。設定の「全般」でオンにしてください'));
  }

  build({ period, scope, repoPath } = {}) {
    this.mustEnabled();
    return buildDigest({ cards: this.store.cards, costLog: this.store.data.costLog || [], period, scope, repoPath: repoPath || this.store.settings.repoPath, now: this.now() });
  }

  /** 画面に出す文章 */
  preview(opts) {
    const d = this.build(opts);
    return { title: digestTitle(d), text: digestText(d) };
  }

  /**
   * まとめを作って投稿する
   * @param {{ period, scope, repoPath, targets: string[] }} opts
   * @returns {Promise<{ posted: string[], errors: string[] }>} 投稿できた先と、失敗の文
   */
  async post({ targets = [], ...opts } = {}) {
    const d = this.build(opts);
    const want = TARGETS.filter((t) => targets.includes(t));
    if (!want.length) throw new Error(tr('投稿先を選んでください'));
    const posted = [];
    const errors = [];
    for (const t of want) {
      try {
        if (t === 'slack') await this.postSlack(d);
        else await this.notion.post({ title: digestTitle(d), sections: digestSections(d), summary: tr('対象: {target}', { target: d.target }), footer: tr('使った金額: {usd}', { usd: usdText(d.usd) }) });
        posted.push(t);
      } catch (e) {
        errors.push(`${t === 'slack' ? 'Slack' : 'Notion'}: ${e.message}`);
      }
    }
    return { posted, errors };
  }

  async postSlack(d) {
    const config = (this.slack && this.slack.config()) || {};
    if (!config.notifyChannel) throw new Error(tr('Slack の「通知を投稿するチャンネル ID」を設定の「連携」で入れてください'));
    const { escapeText } = require('./slack');
    await this.slack.post(config.notifyChannel, escapeText(digestText(d)));
  }
}

module.exports = { buildDigest, digestText, digestTitle, digestSections, stopReason, DigestRunner, PERIODS, SCOPES, TARGETS, cleanPeriod, cleanScope };
